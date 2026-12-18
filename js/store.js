/* Cache de peças: memória (LRU) + IndexedDB (persistente, LRU por conteúdo).
   Sem IndexedDB, funciona só em memória. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;

  function PieceStore() {
    U.Emitter.call(this);
    this.db = null;
    this.states = {};       // cid -> {id,name,size,pieceSize,n,have:Bitfield,lastUsed}
    this.mem = new Map();   // "cid:i" -> ArrayBuffer (ordem de inserção = LRU)
    this.memBytes = 0;
    this.pinned = {};
    this._saveTimers = {};
  }
  PieceStore.prototype = Object.create(U.Emitter.prototype);

  PieceStore.prototype.open = function () {
    var self = this;
    return new Promise(function (resolve) {
      if (!window.indexedDB) { U.log('IndexedDB indisponível: cache só em memória', 'warn'); return resolve(); }
      var req;
      try { req = indexedDB.open('p2p-cdn-tv', 1); } catch (e) { return resolve(); }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('pieces')) db.createObjectStore('pieces');
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      };
      req.onerror = function () { U.log('Falha ao abrir IndexedDB: cache só em memória', 'warn'); resolve(); };
      req.onsuccess = function () {
        self.db = req.result;
        var tx = self.db.transaction('meta'), q = tx.objectStore('meta').getAll();
        q.onsuccess = function () {
          (q.result || []).forEach(function (m) {
            if (m.pieceSize !== cfg.pieceSize) return; // tamanho de peça mudou: ignora (será sobrescrito)
            var n = Math.ceil(m.size / m.pieceSize);
            self.states[m.id] = { id: m.id, name: m.name, size: m.size, pieceSize: m.pieceSize, n: n,
              have: U.Bitfield.fromBase64(n, m.bits), lastUsed: m.lastUsed || 0 };
          });
          resolve();
        };
        q.onerror = function () { resolve(); };
      };
    });
  };

  /* Estado do conteúdo (cria se não existir). */
  PieceStore.prototype.state = function (content) {
    var s = this.states[content.id];
    if (s && s.size !== content.size) { this.remove(content.id); s = null; }
    if (!s) {
      var n = Math.max(1, Math.ceil(content.size / cfg.pieceSize));
      s = this.states[content.id] = { id: content.id, name: content.name, size: content.size,
        pieceSize: cfg.pieceSize, n: n, have: new U.Bitfield(n), lastUsed: Date.now() };
    }
    if (content.name) s.name = content.name;
    return s;
  };

  PieceStore.prototype.peek = function (cid) { return this.states[cid] || null; };

  PieceStore.prototype.pieceLength = function (s, i) {
    return Math.min(s.pieceSize, s.size - i * s.pieceSize);
  };

  PieceStore.prototype.has = function (cid, i) {
    var s = this.states[cid];
    return !!(s && s.have.get(i));
  };

  PieceStore.prototype.get = function (cid, i) {
    var self = this, key = cid + ':' + i;
    var ab = this.mem.get(key);
    if (ab) { this.mem.delete(key); this.mem.set(key, ab); return Promise.resolve(ab); }
    if (!this.has(cid, i) || !this.db) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var q;
      try { q = self.db.transaction('pieces').objectStore('pieces').get(key); } catch (e) { return resolve(null); }
      q.onsuccess = function () {
        var r = q.result || null;
        if (!r) { // bit marcado mas peça sumiu (ex.: TV desligada antes de gravar)
          var s = self.states[cid];
          if (s && s.have.clear(i)) self._scheduleSave(cid);
        } else self._memPut(key, r);
        resolve(r);
      };
      q.onerror = function () { resolve(null); };
    });
  };

  PieceStore.prototype.put = function (cid, i, ab) {
    var s = this.states[cid];
    if (!s || s.have.get(i)) return;
    if (ab.byteLength !== this.pieceLength(s, i)) { U.log('Peça ' + i + ' com tamanho inválido descartada', 'warn'); return; }
    var key = cid + ':' + i, self = this, firstPiece = s.have.count === 0;
    this._memPut(key, ab);
    s.have.set(i);
    s.lastUsed = Date.now();
    this.emit('piece', cid, i);
    if (firstPiece) this.emit('inventory');
    if (this.db) {
      try {
        var tx = this.db.transaction('pieces', 'readwrite');
        tx.objectStore('pieces').put(ab, key);
        tx.onerror = function () {
          // quota estourada (a LG webOS recusa tudo): passa a ser cache só em memória
          if (!self._idbWarned) { self._idbWarned = true; U.log('IndexedDB recusou gravar peça (' + (tx.error && tx.error.name) + '): cache só em memória, até ' + cfg.memOnlyCacheMB + ' MB', 'warn'); }
          if (tx.error && tx.error.name === 'QuotaExceededError') self.db = null;
          else self._evict(cfg.pieceSize * 8);
        };
      } catch (e) { /* ignore */ }
    }
    this._scheduleSave(cid);
    this._evictIfNeeded();
  };

  PieceStore.prototype._memPut = function (key, ab) {
    if (this.mem.has(key)) return;
    this.mem.set(key, ab);
    this.memBytes += ab.byteLength;
    var limit = cfg.memCacheMB * 1024 * 1024;
    // sem IndexedDB, a memória é o único cache: segura o conteúdo atual inteiro até o limite do cache
    if (!this.db) limit = Math.max(limit, cfg.memOnlyCacheMB * 1024 * 1024);
    var it = this.mem.keys();
    while (this.memBytes > limit) {
      var k = it.next().value;
      if (k === undefined) break;
      var v = this.mem.get(k);
      this.mem.delete(k);
      this.memBytes -= v.byteLength;
      if (!this.db) { // sem disco, a peça deixa de existir
        var parts = k.split(':'), st = this.states[parts[0]];
        if (st && st.have.clear(Number(parts[1]))) this.emit('evicted', parts[0], Number(parts[1]));
      }
    }
  };

  PieceStore.prototype._scheduleSave = function (cid) {
    var self = this;
    if (!this.db || this._saveTimers[cid]) return;
    this._saveTimers[cid] = setTimeout(function () {
      delete self._saveTimers[cid];
      var s = self.states[cid];
      if (!s) return;
      try {
        self.db.transaction('meta', 'readwrite').objectStore('meta').put({
          id: s.id, name: s.name, size: s.size, pieceSize: s.pieceSize, bits: s.have.toBase64(), lastUsed: s.lastUsed
        });
      } catch (e) { /* ignore */ }
    }, 1500);
  };

  PieceStore.prototype.pin = function (cid, on) {
    if (on) { this.pinned[cid] = true; var s = this.states[cid]; if (s) s.lastUsed = Date.now(); }
    else delete this.pinned[cid];
  };

  PieceStore.prototype.totalBytes = function () {
    var t = 0;
    for (var k in this.states) t += this.states[k].have.count * this.states[k].pieceSize;
    return t;
  };

  PieceStore.prototype._evictIfNeeded = function () {
    var max = cfg.maxCacheMB * 1024 * 1024;
    if (this.totalBytes() > max) this._evict(this.totalBytes() - max);
  };

  PieceStore.prototype._evict = function (bytes) {
    var self = this;
    var list = Object.keys(this.states).map(function (k) { return self.states[k]; })
      .filter(function (s) { return !self.pinned[s.id] && s.have.count > 0; })
      .sort(function (a, b) { return a.lastUsed - b.lastUsed; });
    var freed = 0;
    for (var i = 0; i < list.length && freed < bytes; i++) {
      freed += list[i].have.count * list[i].pieceSize;
      U.log('Cache cheio: removendo ' + list[i].name);
      this.remove(list[i].id);
    }
  };

  PieceStore.prototype.remove = function (cid) {
    var self = this;
    delete this.states[cid];
    Array.from(this.mem.keys()).forEach(function (k) {
      if (k.indexOf(cid + ':') === 0) { self.memBytes -= self.mem.get(k).byteLength; self.mem.delete(k); }
    });
    if (this.db) {
      try {
        var tx = this.db.transaction(['pieces', 'meta'], 'readwrite');
        tx.objectStore('pieces').delete(IDBKeyRange.bound(cid + ':', cid + ':\uffff'));
        tx.objectStore('meta').delete(cid);
      } catch (e) { /* ignore */ }
    }
    this.emit('inventory');
  };

  PieceStore.prototype.clearAll = function () {
    var self = this;
    Object.keys(this.states).forEach(function (cid) { if (!self.pinned[cid]) self.remove(cid); });
  };

  /* Conteúdos com ao menos uma peça: é o que anunciamos ao Coordinator. */
  PieceStore.prototype.inventory = function () {
    var out = [];
    for (var k in this.states) if (this.states[k].have.count > 0) out.push(k);
    return out;
  };

  P2P.PieceStore = PieceStore;
})(window.P2P);
