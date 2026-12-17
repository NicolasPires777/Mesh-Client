/* Malha WebRTC: conexões com outros peers, troca de mapas de peças (bitfield/have),
   pedidos de peça e envio das peças que temos em cache.

   Protocolo no DataChannel:
     texto (JSON):  {t:'interest',c} {t:'uninterest',c} {t:'bitfield',c,b} {t:'have',c,i}
                    {t:'req',c,i,r} {t:'cancel',r} {t:'rej',r,why}
     binário:       [u32 reqId][u32 offset][payload]  (pedaços de uma peça) */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;
  var HDR = 8;

  function RemotePeer(id, initiator) {
    this.id = id;
    this.initiator = initiator;
    this.pc = null;
    this.dc = null;
    this.open = false;
    this.have = {};          // cid -> Bitfield
    this.interestedIn = {};  // cid -> true (o remoto quer saber das nossas peças)
    this.inflight = 0;
    this.serveQueue = [];
    this.serving = false;
    this.cancelled = {};
    this.pendingCandidates = [];
    this.created = U.now();
    this.lastActive = U.now();
    this.stats = { down: 0, up: 0, pieces: 0, fails: 0, msTotal: 0, rate: 0 };
    this.badUntil = 0;
    this.localTypes = {};    // tipos de candidato ICE (host, mdns, srflx, relay) — diagnóstico
    this.remoteTypes = {};
  }

  /* "host" com endereço .local = IP local escondido pelo navegador (mDNS). */
  function candType(c) {
    var str = c.candidate || '', m = / typ (\w+)/.exec(str), t = c.type || (m ? m[1] : '?');
    if (t === 'host' && /\.local /.test(str)) t = 'mdns';
    return t;
  }

  function PeerManager(myId, store, sig) {
    U.Emitter.call(this);
    this.myId = myId;
    this.store = store;
    this.sig = sig;
    this.peers = new Map();
    this.wanted = {};        // cid -> true
    this.reqs = new Map();   // reqId -> request
    this.nextReq = 1;
    this.cooldown = {};      // peerId -> até quando não tentar de novo
    this.supported = typeof window.RTCPeerConnection === 'function';
    this.totalUp = 0;
    this.rtcFails = 0;       // conexões que não abriram (NAT/firewall) — vai para o painel
    var self = this;
    if (!this.supported) U.log('WebRTC indisponível neste navegador: somente HTTP', 'warn');
    sig.on('signal', function (from, s) { self._onSignal(from, s); });
    store.on('piece', function (cid, i) { self._broadcastHave(cid, i); });
    setInterval(function () { self._housekeeping(); }, 5000);
  }
  PeerManager.prototype = Object.create(U.Emitter.prototype);

  PeerManager.prototype.openPeers = function () {
    var out = [];
    this.peers.forEach(function (p) { if (p.open) out.push(p); });
    return out;
  };

  /* ---------- interesse em conteúdo ---------- */

  PeerManager.prototype.setWanted = function (cid, on) {
    var self = this;
    if (on) this.wanted[cid] = true; else delete this.wanted[cid];
    this.peers.forEach(function (p) {
      if (p.open) self._send(p, { t: on ? 'interest' : 'uninterest', c: cid });
    });
    if (on) this.ensurePeers(cid);
  };

  /* Conecta a peers que o Coordinator diz terem o conteúdo. */
  PeerManager.prototype.ensurePeers = function (cid) {
    if (!this.supported || !this.sig.connected) return;
    var self = this, t = Date.now();
    var holders = this.sig.holders(cid).filter(function (id) {
      return !self.peers.has(id) && !(self.cooldown[id] > t);
    });
    for (var i = holders.length - 1; i > 0; i--) { // embaralha para espalhar carga
      var j = Math.floor(Math.random() * (i + 1)), tmp = holders[i]; holders[i] = holders[j]; holders[j] = tmp;
    }
    while (holders.length && (this.peers.size < cfg.maxPeers || this._dropIdle())) this._connect(holders.shift());
  };

  /* Peers abertos que têm a peça e têm vaga, melhores primeiro. */
  PeerManager.prototype.holdersOf = function (cid, i) {
    var t = U.now(), out = [];
    this.peers.forEach(function (p) {
      var bf = p.have[cid];
      if (p.open && bf && bf.get(i) && p.inflight < cfg.maxP2PPerPeer && p.badUntil < t) out.push(p);
    });
    out.sort(function (a, b) { return (b.stats.rate - b.stats.fails * 1e6) - (a.stats.rate - a.stats.fails * 1e6); });
    return out;
  };

  /* Algum peer aberto e não penalizado (mesmo sem vaga agora) tem a peça? */
  PeerManager.prototype.anyHolder = function (cid, i) {
    var found = false, t = U.now();
    this.peers.forEach(function (p) { var bf = p.have[cid]; if (p.open && bf && bf.get(i) && p.badUntil < t) found = true; });
    return found;
  };

  /* ---------- conexão ---------- */

  PeerManager.prototype._makePC = function (p) {
    var self = this;
    var pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
    p.pc = pc;
    pc.onicecandidate = function (e) {
      if (e.candidate) p.localTypes[candType(e.candidate)] = true;
      if (e.candidate) self.sig.signal(p.id, { candidate: { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex } });
    };
    var onState = function () {
      var st = pc.connectionState || pc.iceConnectionState;
      if (st === 'failed' && !p.open) { self._rtcFail(p, 'ICE failed'); return; }
      if (st === 'failed' || st === 'closed') self._close(p, 'conexão ' + st);
    };
    pc.onconnectionstatechange = onState;
    pc.oniceconnectionstatechange = onState;
    pc.ondatachannel = function (e) { self._setupDC(p, e.channel); };
    // não abriu em 10s: provável NAT simétrico/CGNAT sem TURN
    p.openTimer = setTimeout(function () { if (!p.open) self._rtcFail(p, 'timeout de 10s'); }, 10000);
    return pc;
  };

  /* Conexão direta não abriu: registra o motivo e os candidatos de cada lado, e usa HTTP para esse peer por 60s. */
  PeerManager.prototype._rtcFail = function (p, why) {
    if (p.closed) return;
    this.rtcFails++;
    this.cooldown[p.id] = Date.now() + 60000;
    var lt = Object.keys(p.localTypes).join(',') || 'nenhum', rt = Object.keys(p.remoteTypes).join(',') || 'nenhum';
    var ice = p.pc ? (p.pc.iceConnectionState || '?') : '?';
    U.log('Sem conexão direta com ' + p.id.slice(0, 6) + ' (' + why + ', ICE ' + ice + '). Candidatos daqui: ' + lt +
      ' · de lá: ' + rt + '. Usando HTTP.', 'warn');
    this._close(p, null, true);
  };

  PeerManager.prototype._connect = function (id) {
    var self = this, p = new RemotePeer(id, true);
    this.peers.set(id, p);
    var pc = this._makePC(p);
    this._setupDC(p, pc.createDataChannel('p2p-cdn', { ordered: true }));
    pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); }).then(function () {
      self.sig.signal(id, { description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
    }).catch(function (e) { self._close(p, 'offer: ' + e.message); });
  };

  PeerManager.prototype._onSignal = function (from, s) {
    if (!from || !s || !this.supported) return;
    var self = this, p = this.peers.get(from);
    if (s.description) {
      var d = s.description;
      if (d.type === 'offer') {
        if (p && p.pc && p.pc.signalingState !== 'stable') {
          // glare: os dois ofereceram ao mesmo tempo. O de id menor mantém a própria oferta.
          if (this.myId < from) return;
          this._close(p, null, true); p = null;
        }
        if (p) this._close(p, null, true);
        if (this.peers.size >= cfg.maxPeers && !this._dropIdle()) return;
        p = new RemotePeer(from, false);
        this.peers.set(from, p);
        var pc = this._makePC(p);
        pc.setRemoteDescription(d).then(function () {
          self._flushCandidates(p);
          return pc.createAnswer();
        }).then(function (ans) { return pc.setLocalDescription(ans); }).then(function () {
          self.sig.signal(from, { description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
        }).catch(function (e) { self._close(p, 'answer: ' + e.message); });
      } else if (d.type === 'answer' && p && p.pc && p.pc.signalingState === 'have-local-offer') {
        p.pc.setRemoteDescription(d).then(function () { self._flushCandidates(p); })
          .catch(function (e) { self._close(p, 'remote answer: ' + e.message); });
      }
    } else if (s.candidate && p && p.pc) {
      p.remoteTypes[candType(s.candidate)] = true;
      if (!p.pc.remoteDescription) p.pendingCandidates.push(s.candidate);
      else p.pc.addIceCandidate(s.candidate).catch(function () {});
    }
  };

  PeerManager.prototype._flushCandidates = function (p) {
    var list = p.pendingCandidates; p.pendingCandidates = [];
    list.forEach(function (c) { p.pc.addIceCandidate(c).catch(function () {}); });
  };

  PeerManager.prototype._setupDC = function (p, dc) {
    var self = this;
    p.dc = dc;
    dc.binaryType = 'arraybuffer';
    try { dc.bufferedAmountLowThreshold = 256 * 1024; } catch (e) { /* ignore */ }
    dc.onopen = function () {
      p.open = true;
      p.lastActive = U.now();
      clearTimeout(p.openTimer);
      U.log('Peer conectado: ' + p.id.slice(0, 6) + (p.initiator ? ' (saída)' : ' (entrada)'));
      Object.keys(self.wanted).forEach(function (cid) { self._send(p, { t: 'interest', c: cid }); });
      self.emit('change');
    };
    dc.onclose = function () { self._close(p, 'canal fechado'); };
    dc.onerror = function () { /* onclose cuida */ };
    dc.onmessage = function (e) {
      p.lastActive = U.now();
      if (typeof e.data === 'string') {
        var m; try { m = JSON.parse(e.data); } catch (err) { return; }
        self._onMessage(p, m);
      } else self._onChunk(p, e.data);
    };
  };

  PeerManager.prototype._close = function (p, why, silent) {
    if (p.closed) return;
    p.closed = true;
    clearTimeout(p.openTimer);
    if (this.peers.get(p.id) === p) this.peers.delete(p.id);
    try { if (p.dc) p.dc.close(); } catch (e) { /* ignore */ }
    try { if (p.pc) p.pc.close(); } catch (e) { /* ignore */ }
    var self = this;
    this.reqs.forEach(function (r, id) {
      if (r.peer === p) { self.reqs.delete(id); r.reject(new Error('peer desconectou')); }
    });
    if (!silent && why && p.open) U.log('Peer ' + p.id.slice(0, 6) + ' saiu (' + why + ')');
    this.emit('change');
  };

  PeerManager.prototype._dropIdle = function () {
    var victim = null, t = U.now(), self = this;
    this.peers.forEach(function (p) {
      if (p.inflight || p.serving) return;
      var useful = Object.keys(self.wanted).some(function (c) { return p.have[c] && p.have[c].count > 0; });
      if (useful) return;
      if (!victim || p.lastActive < victim.lastActive) victim = p;
    });
    if (victim && t - victim.lastActive > 5000) { this._close(victim, 'liberando vaga', true); return true; }
    return false;
  };

  PeerManager.prototype._housekeeping = function () {
    var self = this, t = U.now();
    this.peers.forEach(function (p) {
      var useful = Object.keys(self.wanted).some(function (c) { return p.have[c] && p.have[c].count > 0; });
      var interested = Object.keys(p.interestedIn).length > 0;
      if (p.open && !useful && !interested && !p.inflight && !p.serving && t - p.lastActive > 60000) self._close(p, 'ocioso', true);
    });
    Object.keys(this.wanted).forEach(function (cid) { self.ensurePeers(cid); });
  };

  PeerManager.prototype._send = function (p, o) {
    if (!p.dc || p.dc.readyState !== 'open') return false;
    try { p.dc.send(JSON.stringify(o)); return true; } catch (e) { return false; }
  };

  /* ---------- mensagens ---------- */

  PeerManager.prototype._bitfieldFor = function (p, cid) {
    if (p.have[cid]) return p.have[cid];
    var st = this.store.peek(cid);
    if (!st) return null;
    p.have[cid] = new U.Bitfield(st.n);
    return p.have[cid];
  };

  PeerManager.prototype._onMessage = function (p, m) {
    var st, bf;
    switch (m.t) {
      case 'interest':
        p.interestedIn[m.c] = true;
        st = this.store.peek(m.c);
        this._send(p, { t: 'bitfield', c: m.c, b: st ? st.have.toBase64() : '' });
        break;
      case 'uninterest':
        delete p.interestedIn[m.c];
        break;
      case 'bitfield':
        st = this.store.peek(m.c);
        if (!st) return;
        p.have[m.c] = U.Bitfield.fromBase64(st.n, m.b);
        this.emit('availability', m.c);
        this.emit('change');
        break;
      case 'have':
        bf = this._bitfieldFor(p, m.c);
        if (bf && bf.set(m.i)) this.emit('availability', m.c);
        break;
      case 'req':
        this._enqueueServe(p, m);
        break;
      case 'cancel':
        p.cancelled[m.r] = true;
        break;
      case 'rej':
        var r = this.reqs.get(m.r);
        if (r) {
          this.reqs.delete(m.r);
          if (p.have[r.cid]) p.have[r.cid].clear(r.i);
          r.reject(new Error('recusado: ' + (m.why || '?')));
        }
        break;
    }
  };

  PeerManager.prototype._broadcastHave = function (cid, i) {
    var self = this;
    this.peers.forEach(function (p) { if (p.open && p.interestedIn[cid]) self._send(p, { t: 'have', c: cid, i: i }); });
  };

  /* ---------- download ---------- */

  /* Pede a peça i a um peer. Retorna {promise, cancel}. */
  PeerManager.prototype.request = function (p, cid, i, len) {
    var self = this, id = this.nextReq++;
    var handle = {};
    handle.promise = new Promise(function (resolve, reject) {
      var r = { id: id, peer: p, cid: cid, i: i, len: len, buf: new Uint8Array(len), got: 0, started: U.now(), resolve: resolve, reject: reject };
      self.reqs.set(id, r);
    });
    p.inflight++;
    var settle = function () { p.inflight = Math.max(0, p.inflight - 1); };
    handle.promise.then(settle, function (e) { settle(); if (!e.quiet) p.stats.fails++; });
    /* quiet = cancelamento nosso (ex.: seek), não conta como falha do peer */
    handle.cancel = function (quiet) {
      var r = self.reqs.get(id);
      if (!r) return;
      self.reqs.delete(id);
      self._send(p, { t: 'cancel', r: id });
      var err = new Error('cancelado'); err.quiet = !!quiet;
      r.reject(err);
    };
    handle.progress = function () { var r = self.reqs.get(id); return r ? r.got / r.len : 1; };
    if (!this._send(p, { t: 'req', c: cid, i: i, r: id })) handle.cancel();
    return handle;
  };

  PeerManager.prototype._onChunk = function (p, ab) {
    if (ab.byteLength < HDR) return;
    var dv = new DataView(ab), id = dv.getUint32(0), off = dv.getUint32(4);
    var r = this.reqs.get(id);
    if (!r || r.peer !== p) return;
    var n = ab.byteLength - HDR;
    if (off + n > r.len) { this.reqs.delete(id); r.reject(new Error('peça excede tamanho')); return; }
    r.buf.set(new Uint8Array(ab, HDR), off);
    r.got += n;
    if (r.got >= r.len) {
      this.reqs.delete(id);
      var ms = Math.max(1, U.now() - r.started);
      p.stats.down += r.len; p.stats.pieces++; p.stats.msTotal += ms;
      var rate = r.len / (ms / 1000);
      p.stats.rate = p.stats.rate ? p.stats.rate * 0.7 + rate * 0.3 : rate;
      p.stats.fails = Math.max(0, p.stats.fails - 1);
      r.resolve(r.buf.buffer);
    }
  };

  PeerManager.prototype.penalize = function (p, ms) {
    p.badUntil = U.now() + ms;
  };

  /* ---------- upload ---------- */

  PeerManager.prototype._enqueueServe = function (p, m) {
    p.serveQueue.push(m);
    if (!p.serving) this._serveLoop(p);
  };

  PeerManager.prototype._serveLoop = async function (p) {
    p.serving = true;
    try {
      while (p.serveQueue.length && !p.closed) {
        var m = p.serveQueue.shift();
        if (p.cancelled[m.r]) { delete p.cancelled[m.r]; continue; }
        var ab = await this.store.get(m.c, m.i);
        if (!ab) { this._send(p, { t: 'rej', r: m.r, why: 'sem peça' }); continue; }
        var ok = await this._sendPiece(p, m.r, ab);
        delete p.cancelled[m.r];
        if (ok) {
          p.stats.up += ab.byteLength;
          this.totalUp += ab.byteLength;
          this.sig.reportServed(m.c, ab.byteLength, p.id);
          this.emit('served', m.c, ab.byteLength);
        }
      }
    } catch (e) {
      U.log('Erro servindo peer ' + p.id.slice(0, 6) + ': ' + e.message, 'warn');
    }
    p.serving = false;
  };

  PeerManager.prototype._sendPiece = async function (p, reqId, ab) {
    var dc = p.dc, size = ab.byteLength, off = 0, cs = cfg.chunkSize;
    var src = new Uint8Array(ab);
    while (off < size) {
      if (p.closed || !dc || dc.readyState !== 'open') return false;
      if (p.cancelled[reqId]) return false;
      if (dc.bufferedAmount > 1024 * 1024) { await waitLow(dc); continue; }
      var n = Math.min(cs, size - off);
      var out = new Uint8Array(HDR + n);
      var dv = new DataView(out.buffer);
      dv.setUint32(0, reqId); dv.setUint32(4, off);
      out.set(src.subarray(off, off + n), HDR);
      try { dc.send(out.buffer); } catch (e) { await U.sleep(30); continue; }
      off += n;
      p.lastActive = U.now();
    }
    return true;
  };

  function waitLow(dc) {
    return new Promise(function (resolve) {
      var done = false;
      var fin = function () { if (done) return; done = true; dc.onbufferedamountlow = null; resolve(); };
      dc.onbufferedamountlow = fin;
      setTimeout(fin, 50); // alguns engines não disparam o evento
    });
  }

  P2P.PeerManager = PeerManager;
})(window.P2P);
