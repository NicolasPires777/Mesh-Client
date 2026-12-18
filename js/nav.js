/* Navegação por controle remoto: só setas, OK e voltar (+ teclas de mídia/cores se existirem).
   Foco espacial: o próximo elemento é o mais próximo na direção pressionada. */
(function (P2P) {
  'use strict';

  var KEYS = {
    left: [37, 'ArrowLeft', 'Left'],
    up: [38, 'ArrowUp', 'Up'],
    right: [39, 'ArrowRight', 'Right'],
    down: [40, 'ArrowDown', 'Down'],
    ok: [13, 'Enter', 'Accept', 'Select'],
    // 8 Backspace (PC), 27 Esc, 461 OIPF/HbbTV/webOS VK_BACK, 10009 Tizen, 166 BrowserBack
    back: [8, 27, 461, 10009, 166, 'Backspace', 'Escape', 'GoBack', 'BrowserBack', 'XF86Back'],
    play: [415, 'MediaPlay'],
    pause: [19, 'MediaPause', 'Pause'],
    playpause: [463, 179, 'MediaPlayPause'],
    stop: [413, 178, 'MediaStop'],
    ff: [417, 228, 'MediaFastForward'],
    rw: [412, 227, 'MediaRewind'],
    red: [403, 'ColorF0Red'],
    green: [404, 'ColorF1Green'],
    yellow: [405, 'ColorF2Yellow'],
    blue: [406, 'ColorF3Blue']
  };

  function actionOf(e) {
    for (var a in KEYS) {
      var l = KEYS[a];
      if (l.indexOf(e.keyCode) >= 0 || (e.key && l.indexOf(e.key) >= 0)) return a;
    }
    return null;
  }

  function Nav() {
    this.root = null;
    this.focused = null;
    this.handler = null; // function(action, focusedEl) -> true se tratou
    this.lastKeys = [];  // últimas teclas recebidas (diagnóstico do controle remoto)
  }

  Nav.prototype.setRoot = function (root, handler, initial) {
    this.root = root;
    this.handler = handler;
    this.focus(initial || this.first());
  };

  Nav.prototype.focusables = function () {
    if (!this.root) return [];
    var list = this.root.querySelectorAll('[data-focus]');
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.disabled || el.offsetParent === null || el.getAttribute('aria-hidden') === 'true') continue;
      out.push(el);
    }
    return out;
  };

  Nav.prototype.first = function () { return this.focusables()[0] || null; };

  Nav.prototype.focus = function (el) {
    if (this.focused) this.focused.classList.remove('focused');
    this.focused = el || null;
    if (el) {
      el.classList.add('focused');
      if (el.onfocusnav) el.onfocusnav();
    }
  };

  Nav.prototype.move = function (dir) {
    var cur = this.focused;
    if (!cur || cur.offsetParent === null) { this.focus(this.first()); return true; }
    var explicit = cur.getAttribute('data-nav-' + dir);
    if (explicit) {
      var t = this.root.querySelector(explicit);
      if (t && t.offsetParent !== null) { this.focus(t); return true; }
    }
    var a = cur.getBoundingClientRect();
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestScore = Infinity;
    this.focusables().forEach(function (el) {
      if (el === cur) return;
      var b = el.getBoundingClientRect();
      var bx = b.left + b.width / 2, by = b.top + b.height / 2;
      var primary, ortho, overlap;
      if (dir === 'left' || dir === 'right') {
        primary = dir === 'right' ? b.left - a.right : a.left - b.right;
        if ((dir === 'right' && bx <= ax + 1) || (dir === 'left' && bx >= ax - 1)) return;
        overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        ortho = overlap > 0 ? 0 : Math.abs(by - ay);
      } else {
        primary = dir === 'down' ? b.top - a.bottom : a.top - b.bottom;
        if ((dir === 'down' && by <= ay + 1) || (dir === 'up' && by >= ay - 1)) return;
        overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        ortho = overlap > 0 ? 0 : Math.abs(bx - ax);
      }
      var score = Math.max(0, primary) + ortho * 3;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    if (best) { this.focus(best); return true; }
    return false;
  };

  Nav.prototype.onKey = function (e) {
    var action = actionOf(e);
    this.lastKeys.unshift({ t: new Date().toTimeString().slice(0, 8), keyCode: e.keyCode, key: e.key || '', code: e.code || '', action: action || '(sem ação)' });
    if (this.lastKeys.length > 12) this.lastKeys.length = 12;
    if (this.onKeyLogged) this.onKeyLogged();
    if (!action) return;
    // não deixa Backspace/setas navegarem o histórico nem rolarem a página
    e.preventDefault();
    if (this.handler && this.handler(action, this.focused, e)) return;
    if (action === 'left' || action === 'right' || action === 'up' || action === 'down') this.move(action);
    else if (action === 'ok' && this.focused && this.focused.onok) this.focused.onok();
  };

  /* Em middlewares OIPF/HbbTV as teclas de mídia/cores/voltar precisam ser registradas. */
  function registerKeys() {
    try {
      if (window.oipfObjectFactory && oipfObjectFactory.isObjectSupported('application/oipfApplicationManager')) {
        var mgr = oipfObjectFactory.createApplicationManagerObject();
        var app = mgr.getOwnerApplication(document);
        var ks = app.privateData.keyset;
        ks.setValue(0x1 | 0x2 | 0x4 | 0x8 | 0x10 | 0x20 | 0x40 | 0x80 | 0x100);
        app.show();
      }
    } catch (e) { /* não é OIPF */ }
  }

  P2P.Nav = Nav;
  P2P.registerKeys = registerKeys;
  P2P.keyAction = actionOf;
})(window.P2P);
