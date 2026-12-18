/* Utilitários sem dependências. Código mantido em ES2017 sem ?. / ?? / spread de objeto
   para rodar nos engines de TV mais comuns sem transpilar. */
(function (P2P) {
  'use strict';

  function Emitter() { this._h = {}; }
  Emitter.prototype.on = function (ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; };
  Emitter.prototype.off = function (ev, fn) {
    var l = this._h[ev]; if (!l) return;
    var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
  };
  Emitter.prototype.emit = function (ev) {
    var l = this._h[ev]; if (!l) return;
    var args = Array.prototype.slice.call(arguments, 1);
    l.slice().forEach(function (fn) {
      try { fn.apply(null, args); } catch (e) { console.error(e); }
    });
  };

  function randomId() {
    var a = new Uint8Array(8);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    var s = '';
    for (var j = 0; j < a.length; j++) s += (a[j] < 16 ? '0' : '') + a[j].toString(16);
    return s;
  }

  function fmtBytes(n) {
    if (!n) return '0 B';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? (n < 10 ? 2 : 1) : 0) + ' ' + u[i];
  }

  function fmtTime(s) {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    var mm = (h && m < 10 ? '0' : '') + m, ss = (sec < 10 ? '0' : '') + sec;
    return (h ? h + ':' : '') + mm + ':' + ss;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* Bitfield: 1 bit por peça. */
  function Bitfield(n, bytes) {
    this.n = n;
    this.bits = bytes || new Uint8Array(Math.ceil(n / 8));
    this.count = 0;
    if (bytes) for (var i = 0; i < n; i++) if (this.get(i)) this.count++;
  }
  Bitfield.prototype.get = function (i) { return (this.bits[i >> 3] & (128 >> (i & 7))) !== 0; };
  Bitfield.prototype.set = function (i) {
    if (i < 0 || i >= this.n || this.get(i)) return false;
    this.bits[i >> 3] |= (128 >> (i & 7)); this.count++; return true;
  };
  Bitfield.prototype.clear = function (i) {
    if (!this.get(i)) return false;
    this.bits[i >> 3] &= ~(128 >> (i & 7)); this.count--; return true;
  };
  Bitfield.prototype.complete = function () { return this.count >= this.n; };
  Bitfield.prototype.toBase64 = function () { return bytesToB64(this.bits); };
  Bitfield.fromBase64 = function (n, s) {
    var b = b64ToBytes(s), bits = new Uint8Array(Math.ceil(n / 8));
    bits.set(b.subarray(0, bits.length));
    return new Bitfield(n, bits);
  };

  function bytesToB64(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64ToBytes(s) {
    var bin = atob(s || ''), u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  /* Log em memória para a tela de diagnóstico. */
  var logLines = [];
  var logBus = new Emitter();
  function log(msg, level) {
    var d = new Date();
    var line = { t: d.toTimeString().slice(0, 8), msg: String(msg), level: level || 'info' };
    logLines.unshift(line);
    if (logLines.length > 200) logLines.length = 200;
    if (P2P.config && P2P.config.debug) console.log('[p2p]', line.t, line.msg);
    logBus.emit('line', line);
  }

  /* Erros de JavaScript e console.error/warn também vão para o log (na TV não há console). */
  window.addEventListener('error', function (e) {
    log('Erro JS: ' + (e.message || e) + (e.filename ? ' (' + String(e.filename).split('/').pop() + ':' + e.lineno + ')' : ''), 'error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    log('Promise rejeitada: ' + (r && r.message ? r.message : r), 'error');
  });
  ['error', 'warn'].forEach(function (lv) {
    var orig = console[lv];
    if (!orig) return;
    console[lv] = function () {
      try {
        var msg = Array.prototype.map.call(arguments, function (a) { return a && a.message ? a.message : (typeof a === 'object' ? JSON.stringify(a) : String(a)); }).join(' ');
        log('console.' + lv + ': ' + msg.slice(0, 400), lv === 'error' ? 'error' : 'warn');
      } catch (err) { /* ignore */ }
      return orig.apply(console, arguments);
    };
  });

  P2P.util = {
    Emitter: Emitter, randomId: randomId, fmtBytes: fmtBytes, fmtTime: fmtTime, esc: esc,
    Bitfield: Bitfield, bytesToB64: bytesToB64, b64ToBytes: b64ToBytes, sleep: sleep, now: now,
    log: log, logLines: logLines, logBus: logBus
  };
})(window.P2P);
