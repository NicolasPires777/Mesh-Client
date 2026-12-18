/* Reprodução progressiva: as peças (vindas de P2P, HTTP ou cache) são entregues em ordem
   ao mp4box.js, que reempacota o MP4 em fragmentos para Media Source Extensions.
   Assim o vídeo toca enquanto baixa, inclusive MP4 comum (não fragmentado).

   Depois que o moov é lido, a alimentação segue o índice de amostras de cada faixa (não a ordem
   dos bytes): MP4 com áudio e vídeo em blocos separados (comum em downloads do YouTube) não trava
   esperando uma peça que só seria necessária muito depois.

   Sem MSE, ou se o arquivo não for MP4, cai no modo "arquivo": baixa tudo (P2P/HTTP)
   e toca a partir de um Blob. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;
  var MP4_EXT = /\.(mp4|m4v|mov|m4a|3gp)$/i;

  function Player(video, content, store) {
    U.Emitter.call(this);
    this.video = video;
    this.content = content;
    this.store = store;
    this.st = store.state(content);
    this.P = this.st.pieceSize;
    this.size = content.size;
    this.mode = chooseMode(content);
    this.wantPos = 0;
    this.ready = false;
    this.started = false;
    this.flushed = false;
    this.destroyed = false;
    this.sbs = [];
    this.durationSec = 0;
    this.state = 'loading';
    this.objectUrl = null;
    this.progressive = false;  // MP4 não fragmentado: alimentação guiada pelas amostras
    this.fed = {};             // peças já entregues ao mp4box desde o último seek
    this.seekGen = 0;
    this.blockedPiece = -1;    // peça que o player está esperando agora
    this.recoveries = 0;
    var self = this;

    this._onPiece = function (cid) { if (cid === content.id) self.pump(); };
    store.on('piece', this._onPiece);

    this._ev = {
      playing: function () {
        if (!self.started) { self.started = true; self.emit('started'); }
        self._setState('playing');
      },
      pause: function () { if (!self.video.ended) self._setState('paused'); },
      waiting: function () {
        if (!self.started || self.video.seeking || self.state === 'buffering') return;
        self._setState('buffering');
        self.emit('stall');
      },
      seeking: function () { if (self.mode === 'sw') self.emit('seek'); else self._onSeeking(); },
      ended: function () { self._setState('ended'); },
      timeupdate: function () { self.pump(); },
      error: function () {
        var e = self.video.error;
        if (self.destroyed) return;
        if (self.mode === 'mse') self._fallback('erro no decoder (' + (e ? e.code : '?') + ')');
        else if (self.mode === 'sw') self._fallbackFromSw('erro no player nativo (código ' + (e ? e.code : '?') + ')');
        else if (self.objectUrl) self._setState('error', 'Não foi possível reproduzir este arquivo neste aparelho.');
      }
    };
    Object.keys(this._ev).forEach(function (k) { video.addEventListener(k, self._ev[k]); });
    this._watch = setInterval(function () { self._watchdog(); }, 500);

    if (this.mode === 'mse') this._initMse();
    else if (this.mode === 'sw') this._initSw();
    else this._initFile();
  }

  /* Modo de reprodução:
     mse  — MSE + mp4box (padrão; PCs e TVs com MSE funcionando)
     sw   — player nativo em tela cheia + Service Worker entregando as peças (TVs em que o MSE não toca)
     file — baixa tudo e toca do Blob (último recurso)
     O modo que funcionou numa TV fica lembrado (localStorage) para não esperar o fallback de novo.
     ?playback=mse|sw|file força um modo. */
  var LS_KEY = 'mesh-playback';
  function lsGet() { try { return localStorage.getItem(LS_KEY) || ''; } catch (e) { return ''; } }
  function lsSet(v) { try { if (v) localStorage.setItem(LS_KEY, v); else localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ } }
  function chooseMode(content) {
    var forced = String(cfg.playback || '').toLowerCase();
    if (forced === 'mse' || forced === 'auto') lsSet('');
    var pref = forced || lsGet() || 'auto';
    var swOk = !!(P2P.swStream && P2P.swStream.ready);
    var mseOk = !!(window.MediaSource && window.MP4Box && MP4_EXT.test(content.name));
    if (pref === 'file') return 'file';
    if (pref === 'sw' && swOk) return 'sw';
    if (mseOk && pref !== 'sw') return 'mse';
    if (swOk) return 'sw';
    return 'file';
  }
  Player.rememberedMode = function () { return lsGet() || 'automático'; };
  Player.prototype = Object.create(U.Emitter.prototype);

  Player.prototype._setState = function (s, msg) {
    if (this.state === s && !msg) return;
    this.state = s;
    this.emit('state', s, msg);
  };

  /* ---------- interface usada pelo Scheduler ---------- */

  Player.prototype.needIdx = function () {
    if (this.mode === 'file') return -1;
    if (this.mode === 'sw') {
      var nd = P2P.swStream.need(this.content.id);
      if (nd.waiting >= 0) return nd.waiting;
      if (nd.frontier >= 0) return nd.frontier;
      return this.duration() > 0 ? Math.floor(this.playheadByte() / this.P) : -1;
    }
    if (this.ready && this.progressive && this.mp4) {
      var ns = this._nextSample();
      if (!ns) return this.st.n;
      return this.blockedPiece >= 0 ? this.blockedPiece : Math.floor(ns.offset / this.P);
    }
    if (this.wantPos >= this.size) return this.st.n;
    return Math.floor(this.wantPos / this.P);
  };

  /* Próxima amostra a reempacotar: a de menor tempo entre as faixas (áudio e vídeo andam juntos). */
  Player.prototype._nextSample = function () {
    var best = null;
    for (var i = 0; i < this.sbs.length; i++) {
      var tr = this.sbs[i].trak;
      if (!tr || tr.nextSample >= tr.samples.length) continue;
      var s = tr.samples[tr.nextSample], t = s.dts / s.timescale;
      if (!best || t < best.time) best = { time: t, offset: s.offset, size: s.size, key: tr.tkhd.track_id + ':' + tr.nextSample };
    }
    return best;
  };

  /* Para o scheduler: peça -> segundos até ser necessária, a partir do índice de amostras.
     null enquanto o moov não foi lido ou para MP4 fragmentado (aí vale a estimativa por bytes). */
  Player.prototype.pieceDeadlines = function (windowSec) {
    if (this.mode !== 'mse' || !this.ready || !this.progressive || !this.mp4) return null;
    var t0 = U.now();
    if (this._dl && t0 - this._dlAt < 300 && this._dlGen === this.seekGen) return this._dl;
    var now = this.video.currentTime || 0, base = this.started ? 0 : cfg.startupGraceSec;
    var out = {}, P = this.P;
    for (var i = 0; i < this.sbs.length; i++) {
      var tr = this.sbs[i].trak;
      if (!tr) continue;
      var lastPiece = -1;
      for (var j = tr.nextSample; j < tr.samples.length; j++) {
        var s = tr.samples[j], secs = s.dts / s.timescale - now;
        if (secs > windowSec) break;
        secs = Math.max(0, secs) + base;
        var a = Math.floor(s.offset / P), b = Math.floor((s.offset + s.size - 1) / P);
        if (a === lastPiece && b === a) continue; // amostras seguidas na mesma peça: já contada
        for (var k = a; k <= b; k++) if (!(k in out) || out[k] > secs) out[k] = secs;
        lastPiece = b;
      }
    }
    this._dl = out; this._dlAt = t0; this._dlGen = this.seekGen;
    return out;
  };

  /* Segundos de buffer à frente por faixa (diagnóstico). */
  Player.prototype.trackAhead = function () {
    var t = this.video.currentTime, out = [];
    this.sbs.forEach(function (s) {
      var b = s.sb.buffered, a = 0;
      try { for (var i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) >= t) a = b.end(i) - t; } catch (e) { /* SB removido */ }
      out.push({ kind: s.kind, ahead: a });
    });
    return out;
  };

  Player.prototype.bufferAheadSec = function () {
    var v = this.video, b = v.buffered, t = v.currentTime;
    for (var i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) >= t) return b.end(i) - t;
    return 0;
  };

  Player.prototype.bytesPerSec = function () {
    if (this.durationSec > 0) return this.size / this.durationSec;
    var e = this._estimate();
    return e.bps || cfg.assumedBitrateKbps * 1000 / 8;
  };

  Player.prototype.hasStarted = function () { return this.started; };

  /* Posição (em bytes do arquivo) do que está sendo exibido agora. Em MP4 progressivo áudio e vídeo
     são intercalados ao longo do arquivo, então tempo → byte é aproximadamente linear. */
  Player.prototype.playheadByte = function () {
    var t = this.video.currentTime || 0, d = this.duration();
    if (d > 0) return Math.min(this.size, (t / d) * this.size);
    return Math.max(0, this.wantPos - this.bufferAheadSec() * this.bytesPerSec());
  };

  /* ---------- controles ---------- */

  Player.prototype.duration = function () {
    var d = this.video.duration;
    if (isFinite(d) && d > 0) return d;
    if (this.durationSec) return this.durationSec;
    return this._estimate().duration;
  };

  /* MP4 fragmentado sem duração no moov: estima pela proporção bytes entregues / tempo com buffer. */
  Player.prototype._estimate = function () {
    var b = this.video.buffered, end = b.length ? b.end(b.length - 1) : 0;
    if (end < 2 || this.wantPos <= 0) return { duration: 0, bps: 0 };
    var bps = Math.min(this.wantPos, this.size) / end;
    return { duration: this.size / bps, bps: bps };
  };

  Player.prototype.togglePlay = function () {
    var v = this.video;
    if (v.paused || v.ended) { if (v.ended) v.currentTime = 0; this._play(); } else v.pause();
  };

  Player.prototype._play = function () {
    var p = this.video.play();
    if (p && p.catch) p.catch(function () { /* autoplay bloqueado: o usuário aperta OK */ });
  };

  Player.prototype.seekBy = function (delta) {
    var d = this.duration();
    if (!d) return;
    var t = Math.max(0, Math.min(d - 0.5, this.video.currentTime + delta));
    this.video.currentTime = t;
  };

  Player.prototype.destroy = function () {
    var self = this;
    this.destroyed = true;
    clearInterval(this._watch);
    this.store.off('piece', this._onPiece);
    Object.keys(this._ev).forEach(function (k) { self.video.removeEventListener(k, self._ev[k]); });
    try { this.video.pause(); } catch (e) { /* ignore */ }
    this.video.removeAttribute('src');
    try { this.video.load(); } catch (e) { /* ignore */ }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    if (this.mp4) try { this.mp4.stop(); } catch (e) { /* ignore */ }
    this.mp4 = null;
    this.sbs = [];
    if (this._onJob) P2P.swStream.bus.off('job', this._onJob);
    clearTimeout(this._swCheck);
  };

  /* ---------- modo player nativo + Service Worker ---------- */

  Player.prototype._initSw = function () {
    var self = this, v = this.video, at = this.resumeAt;
    U.log('Reprodução pelo player nativo + Service Worker (tela cheia, P2P)');
    this._swJobs = 0;
    this._onJob = function (job) { if (job.cid === self.content.id) self._swJobs++; };
    P2P.swStream.bus.on('job', this._onJob);
    if (at) v.addEventListener('loadedmetadata', function once() { v.removeEventListener('loadedmetadata', once); v.currentTime = at; });
    v.src = P2P.swStream.url(this.content, P2P.app && P2P.app.peerId);
    this._play();
    // se o player nativo não buscar os bytes pelo SW (ex.: o middleware baixa por fora), não há como entregar as peças
    this._swCheck = setTimeout(function () {
      if (!self.destroyed && self.mode === 'sw' && !self._swJobs) self._fallbackFromSw('o player nativo não pediu os bytes ao Service Worker');
    }, 7000);
  };

  Player.prototype._fallbackFromSw = function (why) {
    if (this.mode !== 'sw' || this.destroyed) return;
    U.log('Player nativo + Service Worker falhou (' + why + '): modo arquivo', 'warn');
    lsSet('');
    var self = this, at = this.video.currentTime || 0;
    if (this._onJob) P2P.swStream.bus.off('job', this._onJob);
    clearTimeout(this._swCheck);
    this.mode = 'file';
    this.started = false;
    this.resumeAt = at;
    this.video.removeAttribute('src');
    try { this.video.load(); } catch (e) { /* ignore */ }
    setTimeout(function () { self._initFile(true); self.emit('fallback'); }, 0);
  };

  /* ---------- modo MSE ---------- */

  Player.prototype._initMse = function () {
    var self = this;
    var ms = this.ms = new MediaSource();
    this.objectUrl = URL.createObjectURL(ms);
    this.video.src = this.objectUrl;
    ms.addEventListener('sourceopen', function () {
      if (self.destroyed || self.mp4) return;
      if (MP4Box.Log && MP4Box.Log.setLogLevel) MP4Box.Log.setLogLevel(MP4Box.Log.error);
      var mp4 = self.mp4 = MP4Box.createFile();
      mp4.onError = function (e) { self._fallback('mp4box: ' + e); };
      mp4.onReady = function (info) { self._onReady(info); };
      mp4.onSegment = function (id, sbi, buf, sampleNum, isLast) { self._enqueue(sbi, buf, sampleNum, isLast); };
      self.pump();
    });
  };

  Player.prototype._onReady = function (info) {
    var self = this, ms = this.ms, mp4 = this.mp4;
    this.ready = true;
    this.readyAt = U.now();
    this.justReady = true;
    this.progressive = !info.isFragmented;
    if (info.duration && info.timescale) this.durationSec = info.duration / info.timescale;
    else if (info.fragment_duration && info.timescale) this.durationSec = info.fragment_duration / info.timescale;
    var tracks = (info.videoTracks || []).concat(info.audioTracks || []);
    var hasVideo = false;
    tracks.forEach(function (t) {
      var isVideo = (info.videoTracks || []).indexOf(t) >= 0;
      var mime = (isVideo ? 'video/mp4' : 'audio/mp4') + '; codecs="' + t.codec + '"';
      if (!MediaSource.isTypeSupported(mime)) { U.log('Codec não suportado, faixa ignorada: ' + mime, 'warn'); return; }
      var sb;
      try { sb = ms.addSourceBuffer(mime); } catch (e) { U.log('addSourceBuffer falhou: ' + e.message, 'warn'); return; }
      if (isVideo) hasVideo = true;
      var secs = t.duration && t.timescale ? t.duration / t.timescale : 0;
      var perSec = secs ? t.nb_samples / secs : 30;
      var sbi = { sb: sb, id: t.id, trak: mp4.getTrackById(t.id), queue: [], ended: false, last: null, kind: isVideo ? 'video' : 'audio' };
      sb.addEventListener('updateend', function () { self._onUpdateEnd(sbi); });
      self.sbs.push(sbi);
      mp4.setSegmentOptions(t.id, sbi, { nbSamples: Math.max(10, Math.round(perSec)) }); // ~1s por segmento
    });
    if (!this.sbs.length || (!hasVideo && info.videoTracks && info.videoTracks.length)) {
      return this._fallback('nenhuma faixa suportada via MSE');
    }
    if (this.durationSec) try { ms.duration = this.durationSec; } catch (e) { /* ignore */ }
    mp4.initializeSegmentation().forEach(function (seg) { self._enqueue(seg.user, seg.buffer, null, false); });
    mp4.start();
    U.log('MP4 pronto: ' + (this.durationSec ? U.fmtTime(this.durationSec) : 'duração desconhecida') + ', ' + this.sbs.map(function (s) { return s.kind; }).join('+') +
      (info.isFragmented ? ' (fragmentado)' : ''));
    this.emit('ready', this.durationSec);
  };

  Player.prototype._enqueue = function (sbi, buf, sampleNum, isLast) {
    sbi.queue.push({ buf: buf, sampleNum: sampleNum, isLast: isLast });
    this._appendNext(sbi);
  };

  Player.prototype._appendNext = function (sbi) {
    if (this.destroyed || sbi.sb.updating || !sbi.queue.length) return;
    var ms = this.ms;
    if (ms.readyState === 'closed') return;
    var item = sbi.queue[0];
    try {
      sbi.sb.appendBuffer(item.buf);
      sbi.queue.shift();
      sbi.last = item;
      sbi.blocked = false;
    } catch (e) {
      if (e.name === 'QuotaExceededError') {
        // buffer do decoder cheio: aprende a cota deste aparelho, libera o que já tocou
        // e o watchdog tenta de novo quando a reprodução avançar
        var ahead = this.bufferAheadSec();
        var learned = Math.max(4, ahead * 0.8);
        if (!this.quotaAheadSec || learned < this.quotaAheadSec) {
          this.quotaAheadSec = learned;
          U.log('Buffer do decoder cheio com ' + ahead.toFixed(0) + 's à frente: limitando a ' + learned.toFixed(0) + 's', 'warn');
        }
        sbi.blocked = true;
        this._trim(true);
      } else {
        U.log('appendBuffer: ' + e.message, 'warn');
        sbi.queue.shift(); // segmento rejeitado: descarta para não travar a fila
      }
    }
  };

  Player.prototype._onUpdateEnd = function (sbi) {
    if (this.destroyed) return;
    var it = sbi.last;
    sbi.last = null;
    if (it) {
      if (it.sampleNum && this.mp4) try { this.mp4.releaseUsedSamples(sbi.id, it.sampleNum); } catch (e) { /* ignore */ }
      if (it.isLast) sbi.ended = true;
    }
    if (sbi.queue.length) return this._appendNext(sbi);
    this._maybeEnd();
    this.pump();
  };

  Player.prototype._maybeEnd = function () {
    if (!this.flushed || this.ms.readyState !== 'open') return;
    for (var i = 0; i < this.sbs.length; i++) {
      var s = this.sbs[i];
      if (!s.ended || s.queue.length || s.sb.updating) return;
    }
    try { this.ms.endOfStream(); } catch (e) { /* ignore */ }
  };

  /* Quanto alimentar à frente: o menor entre tempo, bytes e a cota que o aparelho já mostrou ter. */
  Player.prototype._maxAheadSec = function () {
    var bps = this.bytesPerSec();
    var lim = Math.min(cfg.maxBufferSec, Math.max(4, cfg.maxBufferMB * 1048576 / bps));
    if (this.quotaAheadSec) lim = Math.min(lim, this.quotaAheadSec);
    return lim;
  };

  Player.prototype._blocked = function () {
    for (var i = 0; i < this.sbs.length; i++) if (this.sbs[i].blocked) return true;
    return false;
  };

  Player.prototype._queued = function () {
    var n = 0;
    for (var i = 0; i < this.sbs.length; i++) n += this.sbs[i].queue.length + (this.sbs[i].sb.updating ? 1 : 0);
    return n;
  };

  Player.prototype.pump = async function () {
    if (this.mode !== 'mse' || !this.mp4 || this.pumping || this.destroyed) return;
    this.pumping = true;
    try {
      if (!this.ready || !this.progressive) await this._pumpBytes();
      if (this.ready && this.progressive && this.mp4 && !this.destroyed) await this._pumpSamples();
    } catch (e) {
      U.log('Erro alimentando o player: ' + (e && e.message ? e.message : e), 'error');
      this._fallback('erro no parser');
    }
    this.pumping = false;
  };

  /* Até achar o moov (e sempre para MP4 fragmentado): peças em ordem de bytes a partir de wantPos. */
  Player.prototype._pumpBytes = async function () {
      while (!this.destroyed && this.mp4) {
        if (this.wantPos >= this.size) {
          if (!this.flushed) { this.flushed = true; this.mp4.flush(); this._maybeEnd(); }
          break;
        }
        if (this.ready && this.bufferAheadSec() > this._maxAheadSec()) break;
        if (this._blocked()) break;
        if (this._queued() > 6) break;
        var i = Math.floor(this.wantPos / this.P);
        if (!this.store.has(this.content.id, i)) break;
        var ab = await this.store.get(this.content.id, i);
        if (!ab || this.destroyed || !this.mp4) break;
        if (Math.floor(this.wantPos / this.P) !== i) continue; // houve seek enquanto lia
        ab.fileStart = i * this.P;
        var wasReady = this.ready;
        var next = this.mp4.appendBuffer(ab);
        if (this.justReady) {
          // moov lido: daqui para frente o que importa é onde começam as amostras
          // (com moov no fim, isso volta para o começo do arquivo)
          this.justReady = false;
          if (this.progressive) { this.fed[i] = true; return; } // segue em _pumpSamples
          try { next = this.mp4.seek(0, true).offset; } catch (e) { next = 0; }
          this.wantPos = Math.max(0, Math.min(isFinite(next) ? next : 0, this.size));
          continue;
        } else if (wasReady) {
          // com o moov já lido, alimenta em sequência (o retorno do mp4box aponta para o fim do arquivo
          // quando o moov está no final)
          next = (i + 1) * this.P;
        }
        if (typeof next !== 'number' || !isFinite(next) || next <= this.wantPos) next = (i + 1) * this.P;
        this.fed[i] = true;
        this.wantPos = Math.min(next, this.size);
      }
  };

  /* MP4 progressivo com moov lido: entrega a peça onde está a próxima amostra (de qualquer faixa). */
  Player.prototype._pumpSamples = async function () {
    var lastKey = '', retried = false;
    while (!this.destroyed && this.mp4) {
      if (this._blocked() || this._queued() > 6) break;
      var ns = this._nextSample();
      if (!ns) {
        this.blockedPiece = -1;
        if (!this.flushed) { this.flushed = true; this.mp4.flush(); this._maybeEnd(); }
        break;
      }
      if (ns.time - (this.video.currentTime || 0) > this._maxAheadSec()) { this.blockedPiece = -1; break; }
      var a = Math.floor(ns.offset / this.P), b = Math.floor((ns.offset + ns.size - 1) / this.P), pick = -1;
      for (var k = a; k <= b; k++) if (!this.fed[k]) { pick = k; break; }
      if (pick < 0) {
        // todas as peças da amostra já foram entregues e ela não saiu: o mp4box descartou o buffer.
        // Reentrega uma vez; se continuar, o watchdog cuida.
        if (ns.key === lastKey && retried) break;
        retried = true;
        for (k = a; k <= b; k++) delete this.fed[k];
        pick = a;
      }
      lastKey = ns.key;
      this.blockedPiece = pick;
      if (!this.store.has(this.content.id, pick)) break;
      var gen = this.seekGen;
      var ab = await this.store.get(this.content.id, pick);
      if (!ab || this.destroyed || !this.mp4) break;
      if (gen !== this.seekGen) continue; // houve seek enquanto lia
      ab.fileStart = pick * this.P;
      this.mp4.appendBuffer(ab);
      this.fed[pick] = true;
      this.wantPos = (pick + 1) * this.P;
    }
  };

  Player.prototype._isBuffered = function (t) {
    var b = this.video.buffered;
    for (var i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.5) return true;
    return false;
  };

  Player.prototype._onSeeking = function () {
    if (this.mode !== 'mse' || !this.ready || !this.mp4) return;
    var t = this.video.currentTime;
    if (this._isBuffered(t)) return;
    this.sbs.forEach(function (s) { s.queue = []; s.ended = false; });
    this._resync(t);
    this._setState('buffering');
    this.emit('seek');
  };

  /* Reposiciona o mp4box em t e volta a alimentar dali (seek e recuperação de travamento). */
  Player.prototype._resync = function (t) {
    var info;
    try { info = this.mp4.seek(t, true); } catch (e) { return; }
    this.sbs.forEach(function (s) { s.queue = []; s.ended = false; });
    this.wantPos = Math.max(0, Math.min(this.size, info.offset));
    this.fed = {};
    this.seekGen++;
    this.blockedPiece = -1;
    this.flushed = false;
    this.pump();
  };

  /* Remove buffer antigo (memória da TV) e pula pequenos buracos entre segmentos. */
  Player.prototype._trim = function (aggressive) {
    var t = this.video.currentTime;
    var keep = aggressive ? 2 : Math.min(cfg.backBufferSec, Math.max(4, cfg.backBufferMB * 1048576 / this.bytesPerSec()));
    this.sbs.forEach(function (s) {
      if (s.sb.updating) return;
      var b = s.sb.buffered;
      if (b.length && t - keep > b.start(0) + 1) {
        try { s.sb.remove(0, t - keep); } catch (e) { /* ignore */ }
      }
    });
  };

  Player.prototype._watchdog = function () {
    if (this.destroyed) return;
    var v = this.video;
    if (this.mode === 'mse' && this.ready) {
      this._wd = (this._wd || 0) + 1;
      if (this._wd % 4 === 0) this._trim(false);
      var self = this;
      this.sbs.forEach(function (s) { if (s.queue.length && !s.sb.updating) self._appendNext(s); });
      // gap jumping: se o próximo trecho com buffer começa logo adiante, pula para ele
      if (!v.paused && !v.seeking && this.bufferAheadSec() < 0.1) {
        var b = v.buffered, t = v.currentTime;
        for (var i = 0; i < b.length; i++) {
          if (b.start(i) > t && b.start(i) - t < 1.5) { v.currentTime = b.start(i) + 0.05; break; }
        }
      }
      this._checkStuck(v);
      this._checkMseNeverStarts(v);
      if (!this.started && v.paused && this.bufferAheadSec() > 0.5 && !this._autoplayTried) {
        this._autoplayTried = true;
        this._play();
      }
      this.pump();
    }
  };

  /* Parado há mais de 4s sem estar esperando peça nenhuma = algo travou dentro do player.
     1º e 2º: ressincroniza no ponto atual. 3º: se o arquivo inteiro já está no cache, toca do cache. */
  Player.prototype._checkStuck = function (v) {
    var t = U.now();
    var stalled = this.started && !v.paused && !v.seeking && !v.ended && v.readyState < 3;
    if (!stalled) { this._stallSince = 0; return; }
    if (!this._stallSince) { this._stallSince = t; return; }
    if (t - this._stallSince < 4000) return;
    var bp = this.blockedPiece;
    if (bp >= 0 && !this.store.has(this.content.id, bp)) return; // esperando download: não é travamento interno
    this._stallSince = t;
    this.recoveries++;
    var at = v.currentTime;
    if (this.recoveries >= 3 && this.st.have.complete()) {
      this._fallback('player parado em ' + U.fmtTime(at) + ' com o vídeo todo no cache', at);
      return;
    }
    U.log('Player parado em ' + U.fmtTime(at) + ' com os dados disponíveis: ressincronizando (' + this.recoveries + ')', 'warn');
    // pula buracos maiores logo à frente antes de ressincronizar
    var b = v.buffered;
    for (var i = 0; i < b.length; i++) if (b.start(i) > at && b.start(i) - at < 5) { v.currentTime = b.start(i) + 0.05; return; }
    this._resync(at);
  };

  /* MSE recebeu dados mas nenhum quadro sai em 8s: típico de TV em que o decoder usado pelo MSE
     está com a programação da emissora (visto numa LG webOS com Ginga). O <video> com arquivo
     funciona nesses aparelhos, então cai para o modo arquivo (P2P/HTTP continuam iguais). */
  Player.prototype._checkMseNeverStarts = function (v) {
    if (this.mode !== 'mse' || this.started || !this.readyAt || U.now() - this.readyAt < 8000 || v.readyState >= 3) return;
    var hasData = this.sbs.some(function (s) { try { return s.sb.buffered.length > 0; } catch (e) { return false; } });
    if (!hasData) return;
    this._fallback('MSE recebeu dados mas não exibiu nenhum quadro em 8s (readyState ' + v.readyState + ')');
  };

  /* ---------- modo arquivo (sem MSE / não-MP4) ---------- */

  Player.prototype._initFile = function (viaFallback) {
    var self = this;
    U.log(viaFallback ? 'Modo arquivo: baixando (P2P/HTTP) e tocando ao terminar' :
      window.MediaSource ? 'Formato sem reprodução progressiva: baixando antes de tocar' : 'MSE indisponível: baixando antes de tocar', 'warn');
    var check = function () {
      if (self.destroyed) return;
      if (self.st.have.complete()) { self.store.off('piece', check); self._playFile(); }
    };
    this.store.on('piece', check);
    check();
  };

  Player.prototype._playFile = async function () {
    var parts = [];
    for (var i = 0; i < this.st.n; i++) {
      var ab = await this.store.get(this.content.id, i);
      if (!ab) { this._setState('error', 'Peça ' + i + ' sumiu do cache.'); return; }
      parts.push(ab);
    }
    if (this.destroyed) return;
    var blob = new Blob(parts, { type: guessType(this.content.name) });
    this.objectUrl = URL.createObjectURL(blob);
    var v = this.video, at = this.resumeAt;
    if (at) v.addEventListener('loadedmetadata', function once() { v.removeEventListener('loadedmetadata', once); v.currentTime = at; });
    v.src = this.objectUrl;
    this._play();
  };

  Player.prototype._fallback = function (why, resumeAt) {
    if (this.mode !== 'mse' || this.destroyed) return;
    this.resumeAt = resumeAt || 0;
    var toSw = !!(P2P.swStream && P2P.swStream.ready);
    U.log('MSE indisponível (' + why + '): ' + (toSw ? 'passando para o player nativo + Service Worker' : 'modo arquivo'), 'warn');
    var self = this;
    if (this.mp4) try { this.mp4.stop(); } catch (e) { /* ignore */ }
    this.mp4 = null;
    this.sbs = [];
    this.mode = toSw ? 'sw' : 'file';
    this.ready = false;
    this.started = false;
    this.readyAt = 0;
    if (this.objectUrl) { URL.revokeObjectURL(this.objectUrl); this.objectUrl = null; }
    this.video.removeAttribute('src');
    try { this.video.load(); } catch (e) { /* ignore */ }
    if (toSw) lsSet('sw'); // nesta TV o MSE não toca: lembra para os próximos vídeos
    setTimeout(function () { if (toSw) self._initSw(); else self._initFile(true); self.emit('fallback'); }, 0);
  };

  function guessType(name) {
    var ext = (name.split('.').pop() || '').toLowerCase();
    return { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/webm',
      ts: 'video/mp2t', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg' }[ext] || '';
  }

  P2P.Player = Player;
})(window.P2P);
