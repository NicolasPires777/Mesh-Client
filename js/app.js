/* Inicialização e troca de telas. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;

  var app = {
    peerId: U.randomId(),
    current: null,
    contents: []
  };
  P2P.app = app;

  /* Escala o palco 1280x720 para a resolução real da TV. */
  function fit() {
    var s = Math.min(window.innerWidth / 1280, window.innerHeight / 720) || 1;
    var stage = document.getElementById('stage');
    stage.style.transform = 'scale(' + s + ')';
    stage.style.left = Math.round((window.innerWidth - 1280 * s) / 2) + 'px';
    stage.style.top = Math.round((window.innerHeight - 720 * s) / 2) + 'px';
  }

  app.show = function (name, arg) {
    var prev = app.current;
    if (prev === name) return;
    if (prev === 'player') app.playerScreen.close();
    if (prev === 'diag') app.diag.close();
    ['home', 'player', 'diag'].forEach(function (n) {
      document.getElementById(n).classList.toggle('hidden', n !== name);
    });
    app.current = name;
    if (name === 'home') {
      app.nav.setRoot(app.home.el, withGlobalKeys(function (a, f) { return app.home.onKey(a, f); }));
      var target = app.home.focusCid && app.home.rail.querySelector('[data-cid="' + app.home.focusCid + '"]');
      app.nav.focus(target || app.home.rail.querySelector('.card') || document.getElementById('btn-diag'));
      app.home.refresh();
      loadContents();
    } else if (name === 'player') {
      app.nav.setRoot(app.playerScreen.el, withGlobalKeys(function (a, f) { return app.playerScreen.onKey(a, f); }), document.getElementById('p-play'));
      app.playerScreen.open(arg);
    } else if (name === 'diag') {
      app.nav.setRoot(app.diag.el, withGlobalKeys(function (a, f) { return app.diag.onKey(a, f); }));
      app.diag.open();
    }
  };

  app.play = function (content) { app.show('player', content); };

  /* Fundo transparente: deixa ver o plano de vídeo da emissora atrás do app (lembrado no aparelho). */
  app.setTransparent = function (on) {
    app.transparent = !!on;
    document.documentElement.classList.toggle('transparent', app.transparent);
    try { localStorage.setItem('mesh-transparent', app.transparent ? '1' : '0'); } catch (e) { /* ignore */ }
    var b = document.getElementById('d-transp');
    if (b) b.textContent = 'Fundo: ' + (app.transparent ? 'transparente' : 'opaco');
  };
  app.toggleTransparent = function () {
    app.setTransparent(!app.transparent);
    U.log('Fundo ' + (app.transparent ? 'transparente (vídeo da emissora visível atrás do app)' : 'opaco'));
  };
  function withGlobalKeys(fn) {
    return function (a, f, e) { if (a === 'red') { app.toggleTransparent(); return true; } return fn(a, f, e); };
  }

  var loading = false;
  function loadContents() {
    if (loading) return;
    loading = true;
    P2P.fetchContents().then(function (list) {
      loading = false;
      var changed = JSON.stringify(list.map(function (c) { return c.id + c.size; })) !==
        JSON.stringify(app.contents.map(function (c) { return c.id + c.size; }));
      app.contents = list;
      if (changed) app.home.render(list);
    }).catch(function (e) {
      loading = false;
      U.log('Falha ao listar conteúdos: ' + e.message, 'warn');
    });
  }

  /* Estado enviado ao Coordinator para o painel em tempo real. */
  function reportStatus() {
    if (!app.sig || !app.sig.connected) return;
    var ps = app.playerScreen, st = { screen: app.current, peers: app.peers.openPeers().map(function (p) { return p.id; }),
      up: app.peers.totalUp, cache: app.store.totalBytes(), webrtc: app.peers.supported, mse: !!window.MediaSource,
      rtcFails: app.peers.rtcFails };
    if (ps && ps.player && ps.sched && ps.content) {
      var pl = ps.player, sc = ps.sched, s = sc.stats, v = ps.video;
      st.watching = { id: ps.content.id, name: ps.content.name, t: Math.round(v.currentTime || 0), dur: Math.round(pl.duration() || 0),
        ahead: Math.round(pl.bufferAheadSec() * 10) / 10, state: pl.state, mode: sc.mode(), p2p: s.p2p, http: s.http,
        stalls: s.stalls, have: sc.st.have.count, n: sc.n };
    }
    app.sig.reportStatus(st);
  }

  function updateStatus() {
    var dot = document.getElementById('h-dot');
    dot.className = 'dot ' + (app.sig.connected ? 'ok' : 'err');
    document.getElementById('h-status').textContent = app.sig.connected ? 'Conectado' : 'Reconectando ao Coordinator…';
    var n = Object.keys(app.sig.peers).length;
    document.getElementById('h-peers').textContent = n + (n === 1 ? ' outro aparelho' : ' outros aparelhos') + ' na rede';
  }

  async function boot() {
    fit();
    window.addEventListener('resize', fit);
    P2P.registerKeys();

    var tLs = null;
    try { tLs = localStorage.getItem('mesh-transparent'); } catch (e) { /* ignore */ }
    app.setTransparent(/[?&]transparent=/.test(location.search) ? cfg.transparent : tLs === '1');
    app.nav = new P2P.Nav();
    document.addEventListener('keydown', function (e) { app.nav.onKey(e); }, true);

    app.store = new P2P.PieceStore();
    await app.store.open();

    P2P.swStream.init(app.store); // Service Worker de streaming (modo de reprodução para TVs sem MSE)
    app.sig = new P2P.Signaling(app.peerId);
    app.peers = new P2P.PeerManager(app.peerId, app.store, app.sig);

    var announce = function () { app.sig.announce(app.store.inventory()); };
    var annT = null;
    app.store.on('inventory', function () { clearTimeout(annT); annT = setTimeout(announce, 300); });
    app.sig.on('open', function () {
      announce(); loadContents(); updateStatus();
      if (P2P.caps.last) app.sig.reportCaps(P2P.caps.last);
    });
    // capacidades: teste rápido na inicialização; completo sob demanda (tela ou painel)
    P2P.caps.bus.on('report', function (r) { app.sig.reportCaps(r); });
    app.sig.on('cmd', function (cmd) {
      U.log('Comando do painel: ' + cmd);
      if (cmd === 'caps-full') P2P.caps.full();
      if (cmd === 'caps-quick') P2P.caps.quick();
      if (cmd === 'reload') location.reload();
    });
    setTimeout(function () { P2P.caps.quick(); }, 1500);
    U.log('Navegador: ' + navigator.userAgent);
    app.sig.on('close', updateStatus);
    app.sig.on('peers', function () {
      updateStatus();
      Object.keys(app.peers.wanted).forEach(function (cid) { app.peers.ensurePeers(cid); });
    });

    app.home = new P2P.Home(app);
    app.playerScreen = new P2P.PlayerScreen(app);
    app.diag = new P2P.Diag(app);

    app.show('home');
    app.sig.connect();
    updateStatus();

    setInterval(function () { if (app.current === 'home') { loadContents(); } }, 15000);
    setInterval(reportStatus, 2000);
    setInterval(function () { if (app.current === 'home') app.home.refresh(); }, 2000);

    U.log('Client iniciado · peer ' + app.peerId.slice(0, 8) + ' · peça ' + cfg.pieceKB + ' KB');
    window.addEventListener('beforeunload', function () { if (app.current === 'player') app.playerScreen.close(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.P2P);
