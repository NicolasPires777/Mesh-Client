/* Telas: Início (biblioteca), Player e Diagnóstico. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;
  var $ = function (id) { return document.getElementById(id); };

  function hashHue(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h) % 360;
  }
  function artBg(name) {
    var h = hashHue(name);
    return 'linear-gradient(135deg, hsl(' + h + ',62%,42%) 0%, hsl(' + ((h + 50) % 360) + ',70%,20%) 100%)';
  }
  function baseName(name) { return String(name || '').replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').trim() || name; }
  function initials(name) {
    var w = baseName(name).split(/\s+/).filter(Boolean);
    return ((w[0] || '?').charAt(0) + (w[1] ? w[1].charAt(0) : '')).toUpperCase();
  }

  /* ================= Início ================= */

  function Home(app) {
    this.app = app;
    this.el = $('home');
    this.rail = $('rail');
    this.contents = [];
    this.focusCid = null;
    var self = this;
    $('btn-diag').onok = function () { app.show('diag'); };
    $('btn-diag').onfocusnav = function () { self._hero(null); };
  }

  Home.prototype.render = function (contents) {
    var self = this, app = this.app;
    var hadCards = this.contents.length > 0;
    this.contents = contents;
    var had = this.app.nav.focused;
    var keepCid = had && had.getAttribute('data-cid');
    this.rail.innerHTML = '';
    if (!contents.length) {
      this.rail.innerHTML = '<div class="empty">Nenhum conteúdo publicado ainda.<br>Envie um vídeo MP4 pelo painel <b>/admin</b> do Coordinator.</div>';
      this._hero(null);
      if (app.current === 'home') app.nav.focus($('btn-diag'));
      return;
    }
    contents.forEach(function (c) {
      var card = document.createElement('div');
      card.className = 'card';
      card.setAttribute('data-focus', '');
      card.setAttribute('data-cid', c.id);
      card.innerHTML = '<div class="art" style="background:' + artBg(c.name) + '"><span>' + U.esc(baseName(c.name)) + '</span></div>' +
        '<div class="bar"><i></i></div><div class="meta"></div>';
      card.onok = function () { app.play(c); };
      card.onfocusnav = function () { self.focusCid = c.id; self._hero(c); self._scrollTo(card); };
      self.rail.appendChild(card);
    });
    this.refresh();
    if (app.current === 'home') {
      var target = this.rail.querySelector('[data-cid="' + (keepCid || this.focusCid) + '"]');
      if (had && had.id === 'btn-diag' && hadCards) target = had; // só mantém se o usuário foi até lá
      app.nav.focus(target || this.rail.firstChild);
    }
  };

  Home.prototype._scrollTo = function (card) {
    var viewW = 1280 - 96, cardW = card.offsetWidth;
    var max = Math.max(0, this.rail.scrollWidth - viewW);
    var x = Math.max(0, Math.min(max, card.offsetLeft - (viewW - cardW) / 2));
    this.rail.style.transform = 'translateX(' + (-x) + 'px)';
  };

  Home.prototype._info = function (c) {
    var st = this.app.store.peek(c.id);
    var pct = st ? Math.round(100 * st.have.count / st.n) : 0;
    var holders = this.app.sig.holders(c.id).length;
    return { pct: pct, holders: holders };
  };

  Home.prototype._hero = function (c) {
    var art = $('hero-art');
    if (!c) {
      art.style.background = '#162238';
      $('hero-initials').textContent = '';
      $('hero-title').textContent = this.contents.length ? 'Escolha um conteúdo' : 'Aguardando conteúdos';
      $('hero-meta').textContent = this.contents.length ? this.contents.length + ' itens na biblioteca' : '';
      $('hero-badges').innerHTML = '';
      $('hero-hint').textContent = '';
      return;
    }
    var inf = this._info(c);
    art.style.background = artBg(c.name);
    $('hero-initials').textContent = initials(c.name);
    $('hero-title').textContent = baseName(c.name);
    $('hero-meta').textContent = U.fmtBytes(c.size) + '  ·  ' + c.name;
    var b = [];
    if (inf.holders) b.push('<span class="badge p2p">' + inf.holders + (inf.holders > 1 ? ' peers têm' : ' peer tem') + ' este vídeo</span>');
    else b.push('<span class="badge http">Nenhum peer ainda · origem HTTP</span>');
    if (inf.pct === 100) b.push('<span class="badge cache">No cache deste aparelho</span>');
    else if (inf.pct > 0) b.push('<span class="badge cache">' + inf.pct + '% no cache</span>');
    $('hero-badges').innerHTML = b.join('');
    $('hero-hint').textContent = 'OK para assistir';
  };

  /* Atualiza só os textos/barras (sem recriar os cards nem perder o foco). */
  Home.prototype.refresh = function () {
    var self = this;
    var cards = this.rail.querySelectorAll('.card');
    for (var i = 0; i < cards.length; i++) {
      var cid = cards[i].getAttribute('data-cid');
      var c = this.contents.filter(function (x) { return x.id === cid; })[0];
      if (!c) continue;
      var inf = this._info(c);
      cards[i].querySelector('.bar i').style.width = inf.pct + '%';
      cards[i].querySelector('.meta').textContent = U.fmtBytes(c.size) + (inf.holders ? '  ·  ' + inf.holders + ' peer' + (inf.holders > 1 ? 's' : '') : '');
    }
    var f = this.app.nav.focused;
    if (f && f.getAttribute('data-cid')) {
      var fc = this.contents.filter(function (x) { return x.id === f.getAttribute('data-cid'); })[0];
      if (fc) self._hero(fc);
    }
  };

  Home.prototype.onKey = function (action) {
    if (action === 'back') return true; // início é a raiz: nada a fazer
    if (action === 'blue' || action === 'yellow') { this.app.show('diag'); return true; }
    return false;
  };

  /* ================= Player ================= */

  function PlayerScreen(app) {
    this.app = app;
    this.el = $('player');
    this.video = $('video');
    this.canvas = $('p-pieces');
    this.ctx = this.canvas.getContext('2d');
    this.player = null;
    this.sched = null;
    this.content = null;
    this.osdTimer = null;
    this.seekStreak = { t: 0, n: 0 };
    var self = this;
    $('p-play').onok = function () { if (self.player) self.player.togglePlay(); self.poke(); };
    $('p-rw').onok = function () { self.seek(-1); };
    $('p-ff').onok = function () { self.seek(1); };
    $('p-stats').onok = function () { self.toggleStats(); };
    $('p-timeline').onok = function () { if (self.player) self.player.togglePlay(); self.poke(); };
  }

  PlayerScreen.prototype.open = function (content) {
    var app = this.app, self = this;
    this.content = content;
    $('p-title').textContent = baseName(content.name);
    $('p-statspanel').classList.add('hidden');
    $('p-toast').classList.add('hidden');
    this.error = null;
    app.store.pin(content.id, true);
    this.player = new P2P.Player(this.video, content, app.store);
    this.sched = new P2P.Scheduler(content, app.store, app.peers, this.player);
    app.peers.setWanted(content.id, true);
    this.player.on('stall', function () { if (self.sched) self.sched.onStall(); });
    this.player.on('seek', function () { if (self.sched) self.sched.onSeek(); });
    this.player.on('state', function (s, msg) {
      if (s === 'error') { self.error = msg; self.toast(msg, 8000); }
      if (s === 'paused' || s === 'ended') self.showOsd(true);
      if (s === 'playing') self.poke();
      self.render();
    });
    this.player.on('started', function () {
      var c = U.now() - self.openedAt;
      U.log('Primeiro quadro em ' + (c / 1000).toFixed(1) + 's');
    });
    this.sched.on('complete', function () { U.log('Download completo: ' + content.name); });
    this.openedAt = U.now();
    U.log('Assistindo: ' + content.name);
    this.showOsd(true);
    this.app.nav.focus($('p-play'));
    this._loop = setInterval(function () { self.render(); }, 250);
    this.render();
  };

  PlayerScreen.prototype.close = function () {
    clearInterval(this._loop);
    clearTimeout(this.osdTimer);
    if (this.sched) {
      var s = this.sched.stats;
      U.log('Sessão encerrada: P2P ' + U.fmtBytes(s.p2p) + ', HTTP ' + U.fmtBytes(s.http) + ', ' + s.stalls + ' travamento(s)');
      this.sched.stop();
    }
    if (this.player) this.player.destroy();
    if (this.content) {
      this.app.peers.setWanted(this.content.id, false);
      this.app.store.pin(this.content.id, false);
    }
    this.player = this.sched = this.content = null;
  };

  PlayerScreen.prototype.seek = function (dir) {
    if (!this.player) return;
    var t = U.now();
    // segurar/repetir a seta acelera: 10s → 30s → 60s
    this.seekStreak.n = (t - this.seekStreak.t < 700) ? this.seekStreak.n + 1 : 0;
    this.seekStreak.t = t;
    var step = cfg.seekStepSec * (this.seekStreak.n > 8 ? 6 : this.seekStreak.n > 3 ? 3 : 1);
    this.player.seekBy(dir * step);
    this.toast((dir > 0 ? '+' : '−') + step + 's', 900);
    this.poke();
  };

  PlayerScreen.prototype.toggleStats = function () {
    $('p-statspanel').classList.toggle('hidden');
    this.render();
    this.poke();
  };

  PlayerScreen.prototype.showOsd = function (sticky) {
    this.el.classList.remove('osd-hidden');
    this.osdVisible = true;
    this.poke(sticky);
  };

  PlayerScreen.prototype.poke = function (sticky) {
    var self = this;
    clearTimeout(this.osdTimer);
    this.el.classList.remove('osd-hidden');
    this.osdVisible = true;
    if (sticky) return;
    this.osdTimer = setTimeout(function () {
      var v = self.video;
      if (v.paused || !self.player || !self.player.started) return; // pausado: OSD fica
      self.el.classList.add('osd-hidden');
      self.osdVisible = false;
    }, cfg.osdTimeoutMs);
  };

  PlayerScreen.prototype.toast = function (msg, ms) {
    var t = $('p-toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(function () { t.classList.add('hidden'); }, ms || 2000);
  };

  PlayerScreen.prototype.onKey = function (action, focused) {
    var app = this.app;
    if (action === 'back') {
      if (!$('p-statspanel').classList.contains('hidden')) { this.toggleStats(); return true; }
      app.show('home');
      return true;
    }
    if (action === 'blue' || action === 'yellow') { this.toggleStats(); return true; }
    if (action === 'playpause') { if (this.player) this.player.togglePlay(); this.poke(); return true; }
    if (action === 'play') { if (this.player && this.video.paused) this.player.togglePlay(); this.poke(); return true; }
    if (action === 'pause' || action === 'stop') { if (this.video && !this.video.paused) this.video.pause(); this.poke(); return true; }
    if (action === 'ff') { this.seek(1); return true; }
    if (action === 'rw') { this.seek(-1); return true; }

    if (!this.osdVisible) {
      // OSD escondido: ◀ ▶ já fazem seek; qualquer outra tecla só mostra o OSD
      if (action === 'left' || action === 'right') {
        app.nav.focus($('p-timeline'));
        this.seek(action === 'right' ? 1 : -1);
      } else {
        this.poke();
        if (action === 'ok' && focused === $('p-timeline') && this.player) this.player.togglePlay();
      }
      return true;
    }
    if (focused === $('p-timeline') && (action === 'left' || action === 'right')) {
      this.seek(action === 'right' ? 1 : -1);
      return true;
    }
    this.poke();
    return false;
  };

  PlayerScreen.prototype.render = function () {
    var pl = this.player, sc = this.sched;
    if (!pl || !sc) return;
    var v = this.video, app = this.app;
    var dur = pl.duration(), cur = v.currentTime || 0;

    // play/pause
    $('p-play-icon').innerHTML = v.paused ? '<path d="M7 4v16l13-8z"/>' : '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>';

    // linha do tempo
    if (dur > 0) {
      var pct = Math.min(100, 100 * cur / dur);
      $('p-played').style.width = pct + '%';
      $('p-knob').style.left = pct + '%';
      var b = v.buffered, bEnd = 0;
      for (var i = 0; i < b.length; i++) if (b.start(i) <= cur + 0.5 && b.end(i) > bEnd) bEnd = b.end(i);
      $('p-buffered').style.width = Math.min(100, 100 * bEnd / dur) + '%';
    }
    $('p-cur').textContent = U.fmtTime(cur);
    $('p-dur').textContent = dur ? U.fmtTime(dur) : '--:--';
    this.drawPieces();

    // chip de origem
    var s = sc.stats, tot = s.p2p + s.http;
    var share = tot ? Math.round(100 * s.p2p / tot) : 0;
    var mode = sc.mode();
    var chip = $('p-chip');
    chip.className = 'source-chip ' + (mode === 'P2P' ? 'p2p' : mode === 'HTTP' ? 'http' : mode === 'Misto' ? 'mixed' : '');
    $('p-chip-text').textContent = tot ? (mode + ' · ' + share + '% P2P') : (mode === 'Cache' ? 'Do cache' : 'Iniciando');

    // carregando / buffering
    var st = app.store.peek(this.content.id);
    var holders = app.peers.openPeers().filter(function (p) { var bf = p.have[sc.content.id]; return bf && bf.count > 0; }).length;
    var showLoading = !this.error && (!pl.started || pl.state === 'buffering' || (v.seeking));
    $('p-loading').classList.toggle('hidden', !showLoading);
    if (showLoading) {
      if (pl.mode === 'file') {
        $('p-loading-text').textContent = 'Baixando antes de tocar… ' + Math.round(100 * st.have.count / st.n) + '%';
      } else $('p-loading-text').textContent = pl.started ? 'Carregando…' : 'Preparando o vídeo…';
      $('p-loading-sub').textContent = holders ? 'Recebendo de ' + holders + ' peer' + (holders > 1 ? 's' : '') + ' próximo' + (holders > 1 ? 's' : '') :
        (app.sig.holders(sc.content.id).length ? 'Conectando aos peers…' : 'Nenhum peer com este vídeo · usando a origem');
    }

    // painel de estatísticas
    if (!$('p-statspanel').classList.contains('hidden')) {
      $('s-split-p2p').style.width = (tot ? 100 * s.p2p / tot : 0) + '%';
      $('s-split-http').style.width = (tot ? 100 * s.http / tot : 0) + '%';
      var rows = [
        ['Modo agora', mode],
        ['Recebido via P2P', U.fmtBytes(s.p2p) + (tot ? ' (' + share + '%)' : '')],
        ['Recebido via HTTP', U.fmtBytes(s.http)],
        ['Já estava no cache', U.fmtBytes(s.cache)],
        ['Enviado a outros peers', U.fmtBytes(app.peers.totalUp)],
        ['Peers com o vídeo', holders + ' de ' + app.peers.openPeers().length + ' conectados'],
        ['Buffer à frente', pl.bufferAheadSec().toFixed(1) + ' s'],
        ['Buffer vídeo / áudio', pl.trackAhead ? pl.trackAhead().map(function (x) { return x.ahead.toFixed(0) + 's'; }).join(' / ') : '—'],
        ['Peças', st.have.count + ' / ' + st.n + ' (' + Math.round(cfg.pieceSize / 1024) + ' KB)'],
        ['Travamentos', String(s.stalls)],
        ['Peer atrasou → HTTP', String(s.p2pTimeouts)],
        ['Motor', pl.mode === 'mse' ? 'MSE progressivo' : pl.mode === 'sw' ? 'Player nativo + Service Worker' : 'Arquivo inteiro']
      ];
      $('s-list').innerHTML = rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + U.esc(r[1]) + '</dd>'; }).join('');
    }
  };

  var COLORS = ['#253248', '#a78bfa', '#2fd08f', '#4d8dff'];
  PlayerScreen.prototype.drawPieces = function () {
    var sc = this.sched, ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    var n = sc.n, st = sc.st, infl = sc.inflightSet();
    ctx.fillStyle = COLORS[0];
    ctx.fillRect(0, 0, W, H);
    var w = W / n;
    for (var i = 0; i < n; i++) {
      var c = null;
      if (st.have.get(i)) c = COLORS[sc.source[i] || 1];
      else if (infl[i]) c = '#f5b84a';
      if (!c) continue;
      ctx.fillStyle = c;
      ctx.fillRect(Math.floor(i * w), 0, Math.max(1, Math.ceil(w) - (w > 4 ? 1 : 0)), H);
    }
  };

  /* ================= Diagnóstico ================= */

  function Diag(app) {
    this.app = app;
    this.el = $('diag');
    this.tab = 'sum';
    this.logFilter = 'all';
    var self = this;
    $('d-back').onok = function () { app.show('home'); };
    $('d-clear').onok = function () {
      app.store.clearAll();
      U.log('Cache local limpo');
      self.render();
      app.home.refresh();
    };
    $('d-full').onok = function () { self.runFull(); };
    $('d-transp').onok = function () { app.toggleTransparent(); };
    $('d-filter').onok = function () {
      self.logFilter = self.logFilter === 'all' ? 'warn' : 'all';
      self.renderLogAll();
    };
    ['sum', 'caps', 'log'].forEach(function (t) {
      $('dg-tab-' + t).onfocusnav = function () { self.setTab(t); };
    });
    U.logBus.on('line', function () {
      if (app.current !== 'diag') return;
      if (self.tab === 'sum') self.renderLog();
      if (self.tab === 'log') self.renderLogAll();
    });
    P2P.caps.bus.on('report', function () { if (app.current === 'diag' && self.tab === 'caps') self.renderCaps(); });
    app.nav.onKeyLogged = function () { if (app.current === 'diag' && self.tab === 'sum') self.renderKeys(); };
  }

  Diag.prototype.open = function () {
    var self = this;
    this.setTab(this.tab);
    this.render();
    this._t = setInterval(function () { if (self.tab === 'sum') self.render(); }, 1000);
    this.app.nav.focus($('dg-tab-' + this.tab));
  };
  Diag.prototype.close = function () { clearInterval(this._t); };

  Diag.prototype.setTab = function (t) {
    this.tab = t;
    ['sum', 'caps', 'log'].forEach(function (x) {
      $('dg-pane-' + x).classList.toggle('hidden', x !== t);
      $('dg-tab-' + x).classList.toggle('active', x === t);
    });
    var acts = this.el.querySelectorAll('.diag-actions [data-for]');
    for (var i = 0; i < acts.length; i++) acts[i].classList.toggle('hidden', acts[i].getAttribute('data-for') !== t);
    $('d-note').textContent = '';
    if (t === 'caps') {
      if (!P2P.caps.last && !P2P.caps.running) P2P.caps.quick();
      this.renderCaps();
      if (P2P.caps.running) $('d-note').textContent = 'Testando…';
    }
    if (t === 'log') this.renderLogAll();
    if (t === 'sum') this.render();
  };

  /* ▲ ▼ rolam a caixa em foco; no topo/fundo, a navegação normal leva às abas/botões. */
  Diag.prototype.onKey = function (action, focused) {
    if (action === 'back') { this.app.show('home'); return true; }
    if (focused && focused.classList.contains('scrollbox') && (action === 'up' || action === 'down')) {
      var step = 120, before = focused.scrollTop;
      focused.scrollTop += action === 'down' ? step : -step;
      return focused.scrollTop !== before; // não rolou = chegou na borda: deixa a navegação agir
    }
    if (action === 'blue') { this.app.nav.focus($('dg-tab-caps')); return true; }
    return false;
  };

  Diag.prototype.runFull = function () {
    var self = this;
    if (P2P.caps.running) return;
    $('d-note').textContent = 'Testando… (alguns segundos)';
    P2P.caps.full(function (s) { if (self.tab === 'caps') $('d-note').textContent = 'Testando: ' + s; }).then(function () {
      $('d-note').textContent = 'Teste completo concluído e enviado ao Coordinator';
      self.renderCaps();
    }).catch(function (e) { $('d-note').textContent = 'Erro no teste: ' + e.message; });
  };

  Diag.prototype.render = function () {
    var app = this.app, store = app.store;
    var rows = [
      ['Peer ID', app.peerId],
      ['Coordinator', cfg.coordinator],
      ['Signaling', app.sig.connected ? 'conectado' : 'desconectado'],
      ['WebRTC', app.peers.supported ? 'sim' : 'não'],
      ['MSE (tocar baixando)', window.MediaSource ? 'sim' : 'não'],
      ['Cache', U.fmtBytes(store.totalBytes()) + ' de ' + cfg.maxCacheMB + ' MB' + (store.db ? '' : ' (memória)')],
      ['Conteúdos no cache', String(store.inventory().length)],
      ['Enviado a peers', U.fmtBytes(app.peers.totalUp)],
      ['Falhas de conexão P2P', String(app.peers.rtcFails)],
      ['Reprodução', 'modo lembrado: ' + P2P.Player.rememberedMode() + ' · Service Worker ' + (P2P.swStream.ready ? 'ativo' : 'inativo')]
    ];
    $('d-info').innerHTML = rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + U.esc(r[1]) + '</dd>'; }).join('');
    $('d-status').innerHTML = '<span class="dot ' + (app.sig.connected ? 'ok' : 'err') + '"></span> ' + Object.keys(app.sig.peers).length + ' peers na rede';
    var peers = app.peers.openPeers();
    $('d-peers').innerHTML = peers.length ? peers.slice(0, 7).map(function (p) {
      return p.id.slice(0, 8) + '  <span class="muted">↓ ' + U.fmtBytes(p.stats.down) + '  ↑ ' + U.fmtBytes(p.stats.up) +
        (p.stats.rate ? '  ' + U.fmtBytes(p.stats.rate) + '/s' : '') + '</span>';
    }).join('<br>') : '<span class="muted">Nenhuma conexão WebRTC aberta. Conexões abrem quando outro aparelho tem o vídeo que você assiste (ou vice-versa).</span>';
    this.renderKeys();
    this.renderLog();
  };

  Diag.prototype.renderKeys = function () {
    var keys = this.app.nav.lastKeys;
    $('d-keys').innerHTML = keys.length ? keys.slice(0, 8).map(function (k) {
      return '<div>' + k.t + '  keyCode ' + k.keyCode + '  key "' + U.esc(k.key) + '"  → ' + U.esc(k.action) + '</div>';
    }).join('') : '<div class="muted">Aperte teclas do controle para ver o keyCode de cada uma.</div>';
  };

  Diag.prototype.renderLog = function () {
    $('d-log').innerHTML = U.logLines.slice(0, 8).map(function (l) {
      return '<div class="' + l.level + '">' + l.t + '  ' + U.esc(l.msg) + '</div>';
    }).join('');
  };

  Diag.prototype.renderLogAll = function () {
    var f = this.logFilter;
    var lines = U.logLines.filter(function (l) { return f === 'all' || l.level === 'warn' || l.level === 'error'; });
    $('d-filter').textContent = f === 'all' ? 'Mostrando: tudo' : 'Mostrando: avisos e erros';
    $('dg-logall').innerHTML = lines.length ? lines.map(function (l) {
      return '<div class="' + l.level + '">' + l.t + '  ' + U.esc(l.msg) + '</div>';
    }).join('') : '<div class="muted">Nada por aqui.</div>';
  };

  Diag.prototype.renderCaps = function () {
    var rep = P2P.caps.last, box = $('dg-caps');
    if (!rep) { box.innerHTML = '<div class="muted">Testando…</div>'; return; }
    var top = box.scrollTop;
    box.innerHTML = '<div class="muted" style="margin-bottom:10px">' + (rep.full ? 'Teste completo' : 'Teste rápido (sem tocar vídeo)') + ' · ' +
      U.esc(new Date(rep.at).toTimeString().slice(0, 8)) + (rep.full ? '' : ' · use "Testar reprodução" para o teste com vídeo, GPU, áudio e rede') + '</div>' +
      rep.sections.map(function (sec) {
        return '<div class="caps-sec' + (sec.id === 'summary' ? ' caps-summary' : '') + '"><h4>' + U.esc(sec.title) + '</h4>' + sec.items.map(function (it) {
          var ic = it.ok === true ? '<span class="ic ok">✓</span>' : it.ok === false ? '<span class="ic no">✗</span>' : '<span class="ic inf">·</span>';
          return '<div class="caps-row">' + ic + '<span class="k">' + U.esc(it.k) + '</span><span class="v">' + U.esc(it.v) +
            (it.note ? '<small>' + U.esc(it.note) + '</small>' : '') + '</span></div>';
        }).join('') + '</div>';
      }).join('');
    box.scrollTop = top;
  };

  P2P.Home = Home;
  P2P.PlayerScreen = PlayerScreen;
  P2P.Diag = Diag;
})(window.P2P);
