/* Conexão com o Coordinator: signaling WebSocket com reconexão + API HTTP do catálogo. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;

  function Signaling(peerId) {
    U.Emitter.call(this);
    this.peerId = peerId;
    this.ws = null;
    this.connected = false;
    this.peers = {};     // id -> {id, contents:{cid:true}}
    this._retry = 0;
    this._closedByUser = false;
    this._transfer = {}; // "contentId|destino" -> bytes servidos ainda não reportados
    // log remoto: linhas acumulam (inclusive desconectado) e vão ao Coordinator a cada 2s
    this._logQueue = U.logLines.slice().reverse();
    var self = this;
    U.logBus.on('line', function (l) {
      self._logQueue.push(l);
      if (self._logQueue.length > 300) self._logQueue.splice(0, self._logQueue.length - 300);
    });
    setInterval(function () {
      if (!self.connected || !self._logQueue.length) return;
      var lines = self._logQueue.splice(0, 100);
      if (!self.send({ type: 'log', lines: lines })) self._logQueue = lines.concat(self._logQueue);
    }, 2000);
  }
  Signaling.prototype = Object.create(U.Emitter.prototype);

  Signaling.prototype.connect = function () {
    var self = this;
    this._closedByUser = false;
    var ws;
    try { ws = new WebSocket(cfg.coordinator); } catch (e) { return this._scheduleReconnect(); }
    this.ws = ws;
    ws.onopen = function () {
      self._retry = 0;
      ws.send(JSON.stringify({ role: 'client', peerId: self.peerId }));
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.type === 'welcome') {
        self.connected = true;
        U.log('Conectado ao Coordinator');
        self.emit('open');
      } else if (m.type === 'peers') {
        var map = {};
        (m.peers || []).forEach(function (p) {
          if (p.id === self.peerId) return;
          var c = {}; (p.contents || []).forEach(function (x) { c[x] = true; });
          map[p.id] = { id: p.id, contents: c };
        });
        self.peers = map;
        self.emit('peers', map);
      } else if (m.type === 'signal') {
        self.emit('signal', m.from, m.signal);
      } else if (m.type === 'cmd') {
        self.emit('cmd', m.cmd);
      }
    };
    ws.onclose = function () {
      var was = self.connected;
      self.connected = false;
      if (self.ws === ws) self.ws = null;
      if (was) { U.log('Coordinator desconectado', 'warn'); self.emit('close'); }
      if (!self._closedByUser) self._scheduleReconnect();
    };
    ws.onerror = function () { /* onclose cuida */ };
  };

  Signaling.prototype._scheduleReconnect = function () {
    var self = this;
    var delay = Math.min(15000, 1000 * Math.pow(2, this._retry++)) + Math.random() * 500;
    setTimeout(function () { if (!self.ws) self.connect(); }, delay);
  };

  Signaling.prototype.send = function (o) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; }
    return false;
  };

  Signaling.prototype.signal = function (to, signal) {
    return this.send({ type: 'signal', to: to, from: this.peerId, signal: signal });
  };

  Signaling.prototype.announce = function (ids) {
    this.send({ type: 'inventory', contents: ids });
  };

  /* Bytes servidos a outros peers, por conteúdo e destino: reportados a cada 1s
     (o painel do Coordinator desenha a linha peer → peer em tempo real). */
  Signaling.prototype.reportServed = function (cid, bytes, to) {
    var self = this, key = cid + '|' + (to || '');
    this._transfer[key] = (this._transfer[key] || 0) + bytes;
    if (this._transferTimer) return;
    this._transferTimer = setTimeout(function () {
      self._transferTimer = null;
      var t = self._transfer; self._transfer = {};
      Object.keys(t).forEach(function (k) {
        var parts = k.split('|');
        self.send({ type: 'transfer', transport: 'P2P', direction: 'client_to_peer', contentId: parts[0], to: parts[1], bytes: t[k] });
      });
    }, 1000);
  };

  /* Relatório de capacidades da TV para o painel. */
  Signaling.prototype.reportCaps = function (report) {
    this.send({ type: 'caps', report: report });
  };

  /* Estado do aparelho para o painel (o que assiste, buffer, origem dos dados, peers abertos). */
  Signaling.prototype.reportStatus = function (status) {
    this.send({ type: 'status', status: status });
  };

  Signaling.prototype.holders = function (cid) {
    var out = [];
    for (var k in this.peers) if (this.peers[k].contents[cid]) out.push(k);
    return out;
  };

  function fetchContents() {
    return fetch(cfg.originBase + '/api/contents', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (list) {
      list = list || [];
      list.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
      return list;
    });
  }

  P2P.Signaling = Signaling;
  P2P.fetchContents = fetchContents;
})(window.P2P);
