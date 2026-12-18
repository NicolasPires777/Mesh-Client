/* Decide, peça a peça, de onde baixar: P2P sempre que houver tempo e um peer com a peça;
   HTTP (origem) quando a peça é urgente, ninguém a tem, o peer demorou demais ou
   houve travamento recente. O resultado é um download misto, peça a peça. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;

  var SRC_NONE = 0, SRC_CACHE = 1, SRC_P2P = 2, SRC_HTTP = 3;

  function Scheduler(content, store, peers, player) {
    U.Emitter.call(this);
    this.content = content;
    this.store = store;
    this.peers = peers;
    this.player = player;
    this.st = store.state(content);
    this.n = this.st.n;
    // ?peer= deixa o Coordinator saber qual aparelho baixou da origem (linha origem → TV no painel)
    this.url = cfg.originBase + content.url + (content.url.indexOf('?') >= 0 ? '&' : '?') + 'peer=' + encodeURIComponent(peers.myId);
    this.inflight = {};               // i -> {src, handle|ctrl, started, deadline, peer}
    this.source = new Uint8Array(this.n);
    for (var i = 0; i < this.n; i++) if (this.st.have.get(i)) this.source[i] = SRC_CACHE;
    this.stats = { p2p: 0, http: 0, cache: this.st.have.count * this.st.pieceSize, stalls: 0,
      p2pTimeouts: 0, p2pPieces: 0, httpPieces: 0 };
    this.recent = [];                 // últimas origens (2/3) para o rótulo P2P / Misto / HTTP
    this.httpBiasUntil = 0;
    this.httpBackoffUntil = 0;
    this.noRange = false;
    this.stopped = false;
    this._playByte = -1;
    this.t0 = U.now();
    // se o Coordinator conhece peers com o vídeo, dá um tempo para a conexão WebRTC abrir antes do HTTP
    this.connectGraceUntil = (peers.supported && peers.sig.holders(content.id).length) ? this.t0 + cfg.connectGraceMs : 0;
    var self = this;
    this._onAvail = function (cid) { if (cid === content.id) self.kick(); };
    this._onPiece = function (cid) { if (cid === content.id && self.st.have.complete()) self.emit('complete'); };
    peers.on('availability', this._onAvail);
    store.on('piece', this._onPiece);
    this._timer = setInterval(function () { self.tick(); }, 200);
    if (P2P.swStream) P2P.swStream.own(content.id, true);
  }
  Scheduler.prototype = Object.create(U.Emitter.prototype);

  Scheduler.SRC = { NONE: SRC_NONE, CACHE: SRC_CACHE, P2P: SRC_P2P, HTTP: SRC_HTTP };

  Scheduler.prototype.stop = function () {
    if (!this.stopped && P2P.swStream) P2P.swStream.own(this.content.id, false);
    this.stopped = true;
    clearInterval(this._timer);
    this.peers.off('availability', this._onAvail);
    this.store.off('piece', this._onPiece);
    for (var k in this.inflight) this._cancel(Number(k), true);
  };

  Scheduler.prototype.kick = function () {
    var self = this;
    if (this._kicked) return;
    this._kicked = true;
    setTimeout(function () { self._kicked = false; self.tick(); }, 0);
  };

  Scheduler.prototype.pieceLen = function (i) { return this.store.pieceLength(this.st, i); };

  /* Segundos (de mídia) até o player precisar da peça i.
     Tocando: distância em bytes entre a peça e o ponto de reprodução, convertida pelo bitrate médio.
     Antes do primeiro quadro: folga de partida + distância até a próxima peça que o player pede. */
  Scheduler.prototype.secondsUntil = function (i, need, base, rate) {
    if (this._playByte >= 0) return Math.max(0, i * this.st.pieceSize - this._playByte) / rate;
    return base + Math.max(0, (i - need) * this.st.pieceSize) / rate;
  };

  Scheduler.prototype.tick = function () {
    if (this.stopped) return;
    var pl = this.player, t = U.now();
    var need = pl.needIdx();
    if (need >= this.n) return;               // player já tem tudo o que precisa
    if (need < 0) need = this._firstMissing(0); // modo sem MSE: baixa em ordem
    if (need < 0) return;                       // tudo baixado
    var rate = Math.max(32 * 1024, pl.bytesPerSec());
    var started = pl.hasStarted();
    var base = started ? pl.bufferAheadSec() : cfg.startupGraceSec;
    var bias = t < this.httpBiasUntil;
    var connecting = !started && t < this.connectGraceUntil;
    this._playByte = (started && (pl.mode === 'mse' || pl.mode === 'sw') && pl.playheadByte) ? pl.playheadByte() : -1;
    // MP4 progressivo com moov lido: prazo exato de cada peça pelo índice de amostras
    var dl = pl.pieceDeadlines ? pl.pieceDeadlines(cfg.lookaheadSec) : null;
    var self = this;
    var secsOf = function (i) {
      if (dl) return (i in dl) ? dl[i] : Infinity;
      return self.secondsUntil(i, need, base, rate);
    };
    // candidatas em ordem de prazo
    var cands = [];
    if (dl) {
      Object.keys(dl).forEach(function (k) { cands.push(Number(k)); });
      cands.sort(function (a, b) { return (dl[a] - dl[b]) || (a - b); });
    } else {
      for (var c = need; c < this.n; c++) {
        if (this.secondsUntil(c, need, base, rate) > cfg.lookaheadSec) break;
        cands.push(c);
      }
    }

    // 1) P2P em voo que estourou o prazo (ou ficou urgente): cancela e vai para HTTP
    Object.keys(this.inflight).forEach(function (k) {
      var i = Number(k), f = self.inflight[i];
      if (f.src !== SRC_P2P) return;
      var secs = secsOf(i);
      var late = t > f.deadline;
      var urgentNow = (bias && secs < cfg.httpHorizonSec) || secs < cfg.safetySec * 0.5;
      if (late || urgentNow) {
        if (late) { self.stats.p2pTimeouts++; self.peers.penalize(f.peer, 10000); }
        U.log('Peça ' + i + ': P2P ' + (late ? 'atrasou' : 'urgente') + ' (peer ' + f.peer.id.slice(0, 6) + '), indo para HTTP');
        self._cancel(i, !late);
        self._http(i, true);
      }
    });

    // 2) Agenda peças novas na janela à frente
    var httpSlots = cfg.maxHttpInflight - this._count(SRC_HTTP);
    for (var ci = 0; ci < cands.length; ci++) {
      var i = cands[ci], secs = secsOf(i);
      if (this.st.have.get(i) || this.inflight[i]) continue;

      // antes do primeiro quadro nada é "urgente": a partida sempre tenta P2P (com prazo curto)
      var urgent = started && secs < cfg.safetySec + cfg.p2pMinTimeoutMs / 1000;
      var holders = this.peers.supported ? this.peers.holdersOf(this.content.id, i) : [];

      if (holders.length && !urgent && !(bias && secs < cfg.httpHorizonSec)) {
        var budget = started ? Math.max(cfg.p2pMinTimeoutMs, Math.min(cfg.p2pMaxTimeoutMs, (secs - cfg.safetySec) * 1000))
          : cfg.startupP2PTimeoutMs;
        this._p2p(i, holders[0], t + budget);
        continue;
      }
      // alguém tem, mas está ocupado: espera enquanto houver folga
      if (!urgent && !bias && this.peers.anyHolder(this.content.id, i) &&
          (started ? secs > cfg.safetySec * 2 : t - this.t0 < cfg.connectGraceMs + cfg.startupP2PTimeoutMs)) continue;
      // conexão com peers ainda abrindo na partida
      if (connecting) continue;

      if (urgent || bias || secs < cfg.httpHorizonSec) {
        if (httpSlots > 0 && t >= this.httpBackoffUntil) { this._http(i); httpSlots--; }
        else if (urgent && i === need && !this._count(SRC_HTTP)) this._http(i, true);
      }
    }
  };

  Scheduler.prototype._firstMissing = function (from) {
    for (var i = from; i < this.n; i++) if (!this.st.have.get(i)) return i;
    return -1;
  };

  Scheduler.prototype._count = function (src) {
    var c = 0;
    for (var k in this.inflight) if (this.inflight[k].src === src) c++;
    return c;
  };

  Scheduler.prototype._cancel = function (i, quiet) {
    var f = this.inflight[i];
    if (!f) return;
    delete this.inflight[i];
    f.cancelled = true;
    if (f.handle) f.handle.cancel(quiet);
    if (f.ctrl) try { f.ctrl.abort(); } catch (e) { /* ignore */ }
  };

  /* Após seek: cancela o que ficou fora da nova janela. */
  Scheduler.prototype.onSeek = function () {
    this._playByte = -1;
    var need = this.player.needIdx(), self = this;
    var dl = this.player.pieceDeadlines ? this.player.pieceDeadlines(cfg.lookaheadSec) : null;
    if (dl) {
      Object.keys(this.inflight).forEach(function (k) { if (!(k in dl)) self._cancel(Number(k), true); });
      this.kick();
      return;
    }
    var winPieces = Math.ceil(cfg.lookaheadSec * Math.max(32 * 1024, this.player.bytesPerSec()) / this.st.pieceSize);
    Object.keys(this.inflight).forEach(function (k) {
      var i = Number(k);
      if (i < need || i > need + winPieces) self._cancel(i, true);
    });
    this.kick();
  };

  /* Travamento: por um tempo, o que é urgente vai direto para HTTP. */
  Scheduler.prototype.onStall = function () {
    this.stats.stalls++;
    this.httpBiasUntil = U.now() + cfg.stallHttpBiasSec * 1000;
    U.log('Travamento detectado: priorizando HTTP por ' + cfg.stallHttpBiasSec + 's', 'warn');
    this.kick();
  };

  Scheduler.prototype._done = function (i, ab, src) {
    if (this.st.have.get(i)) return;
    this.source[i] = src;
    this.recent.push(src);
    if (this.recent.length > 24) this.recent.shift();
    if (src === SRC_P2P) { this.stats.p2p += ab.byteLength; this.stats.p2pPieces++; }
    else { this.stats.http += ab.byteLength; this.stats.httpPieces++; }
    this.store.put(this.content.id, i, ab);
    this.kick();
  };

  Scheduler.prototype._p2p = function (i, peer, deadline) {
    var self = this;
    var h = this.peers.request(peer, this.content.id, i, this.pieceLen(i));
    var f = this.inflight[i] = { src: SRC_P2P, handle: h, started: U.now(), deadline: deadline, peer: peer };
    h.promise.then(function (ab) {
      if (self.inflight[i] === f) delete self.inflight[i];
      if (!self.stopped) self._done(i, ab, SRC_P2P);
    }, function (e) {
      if (self.inflight[i] === f) delete self.inflight[i];
      if (!f.cancelled && !self.stopped) self.kick(); // peer caiu/recusou: reavalia na hora
    });
  };

  Scheduler.prototype._http = function (i, force) {
    if (this.noRange) return this._httpWhole();
    var self = this, len = this.pieceLen(i), start = i * this.st.pieceSize;
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var f = this.inflight[i] = { src: SRC_HTTP, ctrl: ctrl, started: U.now(), deadline: Infinity };
    var opts = { headers: { Range: 'bytes=' + start + '-' + (start + len - 1) } };
    if (ctrl) opts.signal = ctrl.signal;
    fetch(this.url, opts).then(function (r) {
      if (r.status === 200) {
        // origem sem suporte a Range: baixa inteiro uma vez (sem reprodução progressiva)
        if (!self.noRange) U.log('Origem não aceita Range: baixando arquivo inteiro', 'warn');
        self.noRange = true;
        if (ctrl) ctrl.abort();
        if (self.inflight[i] === f) delete self.inflight[i];
        self._httpWhole();
        return null;
      }
      if (r.status !== 206) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }).then(function (ab) {
      if (!ab) return;
      if (self.inflight[i] === f) delete self.inflight[i];
      if (ab.byteLength !== len) throw new Error('tamanho inesperado');
      if (!self.stopped) self._done(i, ab, SRC_HTTP);
    }).catch(function (e) {
      if (self.inflight[i] === f) delete self.inflight[i];
      if (f.cancelled || self.stopped) return;
      U.log('HTTP peça ' + i + ' falhou: ' + e.message, 'warn');
      self.httpBackoffUntil = U.now() + 1000;
    });
  };

  Scheduler.prototype._httpWhole = function () {
    if (this._wholeStarted) return;
    this._wholeStarted = true;
    var self = this;
    fetch(this.url).then(function (r) { return r.arrayBuffer(); }).then(function (ab) {
      for (var i = 0; i < self.n; i++) {
        if (self.st.have.get(i)) continue;
        var s = i * self.st.pieceSize;
        self._done(i, ab.slice(s, s + self.pieceLen(i)), SRC_HTTP);
      }
    }).catch(function (e) {
      self._wholeStarted = false;
      U.log('Download HTTP completo falhou: ' + e.message, 'error');
    });
  };

  /* Rótulo para a UI a partir das últimas peças baixadas. */
  Scheduler.prototype.mode = function () {
    if (!this.recent.length) return this.st.have.count ? 'Cache' : '—';
    var p = 0;
    this.recent.forEach(function (s) { if (s === SRC_P2P) p++; });
    if (p === this.recent.length) return 'P2P';
    if (p === 0) return 'HTTP';
    return 'Misto';
  };

  Scheduler.prototype.inflightSet = function () {
    var out = {};
    for (var k in this.inflight) out[k] = this.inflight[k].src;
    return out;
  };

  P2P.Scheduler = Scheduler;
})(window.P2P);
