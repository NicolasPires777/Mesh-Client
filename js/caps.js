/* Teste de capacidades da TV: o que o navegador/middleware tem e não tem.
   quick(): só consultas (roda na inicialização, não atrapalha a programação).
   full():  inclui testes que usam decoder, GPU, áudio e rede (tocar um vídeo minúsculo
            com a programação no ar, decodificar por WebCodecs, enviar texturas YUV ao WebGL...).
   O relatório vai para a tela de Diagnóstico e para o painel do Coordinator. */
(function (P2P) {
  'use strict';
  var U = P2P.util, cfg = P2P.config;

  function item(k, v, ok, note) { return { k: k, v: v == null ? '—' : String(v), ok: ok, note: note || '' }; }
  function has(x) { return typeof x !== 'undefined' && x !== null; }
  function b64(s) { return U.b64ToBytes(s); }
  function timeout(p, ms, label) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error(label || 'tempo esgotado')); }, ms); })]);
  }
  function safe(fn) { try { return fn(); } catch (e) { return undefined; } }

  /* ---------- seções rápidas ---------- */

  async function device() {
    var n = navigator, items = [
      item('Navegador (user agent)', n.userAgent, null),
      item('Plataforma', n.platform || '—', null),
      item('Tela', screen.width + '×' + screen.height + ' · janela ' + window.innerWidth + '×' + window.innerHeight + ' · dpr ' + (window.devicePixelRatio || 1), null),
      item('Núcleos de CPU', n.hardwareConcurrency || 'não informado', null),
      item('Memória', n.deviceMemory ? n.deviceMemory + ' GB (aprox.)' : 'não informado', null),
      item('Idioma', n.language || '—', null),
      item('Contexto seguro (HTTPS)', window.isSecureContext ? 'sim' : 'não', !!window.isSecureContext, 'sem HTTPS: sem WebCodecs, sem crypto.subtle')
    ];
    if (n.storage && n.storage.estimate) {
      try {
        var e = await timeout(n.storage.estimate(), 2000);
        items.push(item('Armazenamento disponível', U.fmtBytes(e.quota || 0) + ' (usado ' + U.fmtBytes(e.usage || 0) + ')', (e.quota || 0) > 300 * 1024 * 1024));
      } catch (err) { items.push(item('Armazenamento disponível', 'não informado', null)); }
    }
    return { id: 'device', title: 'Aparelho e navegador', items: items };
  }

  function jsApis() {
    var es2020 = !!safe(function () { return new Function('var a={b:{c:1}};return a?.b?.c ?? 0')() === 1; });
    var es2017 = !!safe(function () { new Function('return async function(){ await 1; }'); return true; });
    var stream = !!safe(function () { return has(window.ReadableStream) && has(new Response('x').body); });
    return { id: 'js', title: 'JavaScript e APIs', items: [
      item('ES2017 (async/await)', es2017 ? 'sim' : 'não', es2017),
      item('ES2020 (?. e ??)', es2020 ? 'sim' : 'não', es2020 ? true : null, 'só informativo: o client não usa'),
      item('fetch', has(window.fetch) ? 'sim' : 'não', has(window.fetch)),
      item('AbortController', has(window.AbortController) ? 'sim' : 'não', has(window.AbortController)),
      item('Streams (Response.body)', stream ? 'sim' : 'não', stream),
      item('IndexedDB', has(window.indexedDB) ? 'sim' : 'não', has(window.indexedDB), 'sem: cache só em memória'),
      item('localStorage', safe(function () { return has(window.localStorage); }) ? 'sim' : 'não', null),
      item('Web Worker', has(window.Worker) ? 'sim' : 'não', has(window.Worker), 'necessário para decodificar sem travar a UI'),
      item('SharedArrayBuffer', has(window.SharedArrayBuffer) ? 'sim' : 'não', null),
      item('crossOriginIsolated', window.crossOriginIsolated ? 'sim' : 'não', null, 'necessário para WASM com threads'),
      item('OffscreenCanvas', has(window.OffscreenCanvas) ? 'sim' : 'não', null),
      item('WebSocket', has(window.WebSocket) ? 'sim' : 'não', has(window.WebSocket)),
      item('Service Worker', navigator.serviceWorker ? 'sim' : 'não', navigator.serviceWorker ? true : null, 'permite P2P com o player nativo, sem MSE')
    ] };
  }

  var CODECS = [
    ['H.264 Baseline 3.0', 'video/mp4; codecs="avc1.42E01E"'],
    ['H.264 Main 3.1', 'video/mp4; codecs="avc1.4D401F"'],
    ['H.264 High 4.0', 'video/mp4; codecs="avc1.640028"'],
    ['HEVC Main', 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
    ['VP9', 'video/mp4; codecs="vp09.00.10.08"'],
    ['AV1', 'video/mp4; codecs="av01.0.04M.08"'],
    ['AAC-LC', 'audio/mp4; codecs="mp4a.40.2"'],
    ['HE-AAC', 'audio/mp4; codecs="mp4a.40.5"'],
    ['Opus', 'audio/mp4; codecs="opus"'],
    ['AC-3 / E-AC-3', 'audio/mp4; codecs="ec-3"']
  ];

  function video() {
    var MS = window.MediaSource || window.ManagedMediaSource || window.WebKitMediaSource;
    var v = document.createElement('video');
    var items = [
      item('Media Source Extensions (tocar baixando)', window.MediaSource ? 'sim' : (window.ManagedMediaSource ? 'só ManagedMediaSource' : 'não'), !!window.MediaSource)
    ];
    CODECS.forEach(function (c) {
      var mse = !!(MS && safe(function () { return MS.isTypeSupported(c[1]); }));
      var native = safe(function () { return v.canPlayType(c[1]); }) || '';
      items.push(item(c[0], 'MSE ' + (mse ? 'sim' : 'não') + ' · <video> ' + (native || 'não'), mse || !!native ? true : (c[0].indexOf('H.264') === 0 || c[0] === 'AAC-LC' ? false : null)));
    });
    return { id: 'video', title: 'Vídeo: MSE e codecs (decoder do aparelho)', items: items };
  }

  async function webcodecs() {
    var items = [
      item('VideoDecoder', has(window.VideoDecoder) ? 'sim' : 'não', has(window.VideoDecoder), 'decodificar quadro a quadro pelo navegador'),
      item('AudioDecoder', has(window.AudioDecoder) ? 'sim' : 'não', has(window.AudioDecoder) ? true : null)
    ];
    if (has(window.VideoDecoder) && VideoDecoder.isConfigSupported) {
      var tests = [['H.264 Baseline por software', 'avc1.42E01E', 'prefer-software'],
        ['H.264 Baseline por hardware', 'avc1.42E01E', 'prefer-hardware'],
        ['H.264 High por software', 'avc1.640028', 'prefer-software']];
      for (var i = 0; i < tests.length; i++) {
        try {
          var r = await timeout(VideoDecoder.isConfigSupported({ codec: tests[i][1], codedWidth: 640, codedHeight: 360, hardwareAcceleration: tests[i][2] }), 3000);
          items.push(item(tests[i][0], r.supported ? 'sim' : 'não', !!r.supported));
        } catch (e) { items.push(item(tests[i][0], 'erro: ' + e.message, false)); }
      }
    }
    return { id: 'webcodecs', title: 'WebCodecs', items: items };
  }

  function wasm() {
    var W = window.WebAssembly, items = [item('WebAssembly', has(W) ? 'sim' : 'não', has(W), 'necessário para um decoder H.264 em software')];
    if (has(W)) {
      var base = [0, 97, 115, 109, 1, 0, 0, 0];
      // módulo mínimo com uma instrução SIMD (v128) — mesma técnica do wasm-feature-detect
      var simd = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
      var okBase = !!safe(function () { return W.validate(new Uint8Array(base)); });
      var okSimd = !!safe(function () { return W.validate(new Uint8Array(simd)); });
      items.push(item('Módulo válido', okBase ? 'sim' : 'não', okBase));
      items.push(item('SIMD (128 bits)', okSimd ? 'sim' : 'não', okSimd ? true : null, 'acelera decoders 2–3×'));
      var thr = has(window.SharedArrayBuffer) && !!window.crossOriginIsolated;
      items.push(item('Threads', thr ? 'sim' : 'não', thr ? true : null, 'exige cabeçalhos COOP/COEP no servidor'));
    }
    return { id: 'wasm', title: 'WebAssembly', items: items };
  }

  function webgl() {
    var c = document.createElement('canvas'), gl = null, gl2 = null;
    try { gl2 = c.getContext('webgl2'); } catch (e) { /* ignore */ }
    var c1 = document.createElement('canvas');
    try { gl = c1.getContext('webgl') || c1.getContext('experimental-webgl'); } catch (e) { /* ignore */ }
    var items = [item('WebGL 1', gl ? 'sim' : 'não', !!gl), item('WebGL 2', gl2 ? 'sim' : 'não', gl2 ? true : null)];
    if (gl) {
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      items.push(item('GPU', dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), null));
      items.push(item('Fabricante', dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), null));
      items.push(item('Versão', gl.getParameter(gl.VERSION) + ' · ' + gl.getParameter(gl.SHADING_LANGUAGE_VERSION), null));
      items.push(item('Textura máxima', gl.getParameter(gl.MAX_TEXTURE_SIZE) + ' px', gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 2048));
      var ex = gl.getSupportedExtensions() || [];
      items.push(item('Extensões', ex.length + ' (' + ['OES_texture_float', 'OES_texture_half_float', 'OES_element_index_uint', 'OES_vertex_array_object']
        .filter(function (x) { return ex.indexOf(x) >= 0; }).join(', ') + ')', null));
      var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    }
    if (gl2) { var l2 = gl2.getExtension('WEBGL_lose_context'); if (l2) l2.loseContext(); }
    return { id: 'webgl', title: 'WebGL', items: items };
  }

  function audio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    var items = [item('Web Audio', AC ? 'sim' : 'não', !!AC, 'necessário para tocar o áudio sem o <video>')];
    if (AC) {
      try {
        var ctx = new AC();
        items.push(item('Taxa de amostragem', ctx.sampleRate + ' Hz · estado ' + ctx.state, null));
        if (ctx.close) ctx.close();
      } catch (e) { items.push(item('Criar AudioContext', 'erro: ' + e.message, false)); }
    }
    return { id: 'audio', title: 'Áudio', items: items };
  }

  function network() {
    var dc = !!safe(function () { var pc = new RTCPeerConnection(); var ch = pc.createDataChannel('t'); pc.close(); return !!ch; });
    return { id: 'net', title: 'Rede e WebRTC', items: [
      item('RTCPeerConnection', has(window.RTCPeerConnection) ? 'sim' : 'não', has(window.RTCPeerConnection), 'sem: só HTTP'),
      item('DataChannel', dc ? 'sim' : 'não', dc)
    ] };
  }

  /* ---------- testes completos ---------- */

  function parseTiny() {
    return new Promise(function (resolve, reject) {
      if (!window.MP4Box) return reject(new Error('mp4box ausente'));
      var f = MP4Box.createFile(), samples = [], info = null;
      f.onError = function (e) { reject(new Error(String(e))); };
      f.onReady = function (i) {
        info = i;
        f.setExtractionOptions(i.videoTracks[0].id, null, { nbSamples: 1000 });
        f.start();
      };
      f.onSamples = function (id, u, s) { samples = samples.concat(s); };
      var ab = b64(P2P.capsMedia.tinyMp4).buffer;
      ab.fileStart = 0;
      f.appendBuffer(ab);
      f.flush();
      if (!info) return reject(new Error('MP4 de teste não lido'));
      var trak = f.getTrackById(info.videoTracks[0].id), entry = trak.mdia.minf.stbl.stsd.entries[0];
      var desc = null;
      if (entry.avcC) {
        var ds = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
        entry.avcC.write(ds);
        desc = new Uint8Array(ds.buffer, 8); // sem o cabeçalho da caixa
      }
      resolve({ codec: info.videoTracks[0].codec, desc: desc, samples: samples, w: info.videoTracks[0].video.width, h: info.videoTracks[0].video.height });
    });
  }

  /* Toca um MP4 minúsculo num <video> escondido: diz se o decoder está livre com a programação no ar. */
  var VISIBLE_CSS = 'position:fixed;right:24px;bottom:24px;width:320px;height:180px;z-index:9999;background:#000;border:2px solid #2fd08f';
  function playTest(useMse, codec, visible) {
    return new Promise(function (resolve) {
      var v = document.createElement('video'), url = null, done = false, t0 = U.now();
      v.muted = true; v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
      v.style.cssText = visible ? VISIBLE_CSS : 'position:absolute;left:0;top:0;width:16px;height:10px;opacity:0.01;pointer-events:none';
      document.body.appendChild(v);
      var finish = function (ok, msg) {
        if (done) return; done = true;
        try { v.pause(); } catch (e) { /* ignore */ }
        v.removeAttribute('src'); try { v.load(); } catch (e) { /* ignore */ }
        if (v.parentNode) v.parentNode.removeChild(v);
        if (url) URL.revokeObjectURL(url);
        resolve({ ok: ok, msg: msg });
      };
      v.addEventListener('error', function () { finish(false, 'erro do player (código ' + (v.error ? v.error.code : '?') + ')'); });
      v.addEventListener('timeupdate', function () { if (v.currentTime > 0.4) finish(true, 'tocou (' + v.currentTime.toFixed(1) + 's em ' + ((U.now() - t0) / 1000).toFixed(1) + 's)'); });
      setTimeout(function () {
        finish(false, v.readyState >= 2 ? 'carregou mas não avançou (decoder ocupado?)' : 'não carregou (readyState ' + v.readyState + ', networkState ' + v.networkState + ')');
      }, 5000);
      try {
        if (!useMse) {
          url = URL.createObjectURL(new Blob([b64(P2P.capsMedia.tinyMp4)], { type: 'video/mp4' }));
          v.src = url;
        } else {
          if (!window.MediaSource) return finish(false, 'sem MSE');
          var ms = new MediaSource();
          url = URL.createObjectURL(ms);
          v.src = url;
          ms.addEventListener('sourceopen', function () {
            try {
              var sb = ms.addSourceBuffer('video/mp4; codecs="' + (codec || 'avc1.42C01E') + '"');
              sb.addEventListener('updateend', function () { try { ms.endOfStream(); } catch (e) { /* ignore */ } });
              sb.appendBuffer(b64(P2P.capsMedia.tinyFragMp4));
            } catch (e) { finish(false, 'MSE: ' + e.message); }
          });
        }
        var p = v.play();
        if (p && p.catch) p.catch(function (e) { if (!done && e.name !== 'AbortError') finish(false, 'play() recusado: ' + e.name); });
      } catch (e) { finish(false, e.message); }
    });
  }

  /* Toca uma URL/Blob num <video> visível (320×180) e mede se avança. */
  function playUrlVisible(label, src, note, cleanup) {
    return new Promise(function (resolve) {
      var v = document.createElement('video'), done = false, t0 = null;
      v.muted = true; v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.preload = 'auto';
      v.style.cssText = VISIBLE_CSS;
      document.body.appendChild(v);
      var finish = function (ok, msg) {
        if (done) return; done = true;
        try { v.pause(); } catch (e) { /* ignore */ }
        v.removeAttribute('src'); try { v.load(); } catch (e) { /* ignore */ }
        if (v.parentNode) v.parentNode.removeChild(v);
        if (cleanup) cleanup();
        resolve(item(label, msg, ok, note));
      };
      v.addEventListener('error', function () { finish(false, 'erro do player (código ' + (v.error ? v.error.code : '?') + (v.error && v.error.message ? ': ' + v.error.message : '') + ')'); });
      v.addEventListener('playing', function () { if (t0 === null) t0 = v.currentTime; });
      setTimeout(function () {
        var adv = t0 === null ? 0 : v.currentTime - t0;
        if (adv >= 2) finish(true, 'tocou ' + (v.videoWidth ? v.videoWidth + '×' + v.videoHeight + ' · ' : '') + 'avançou ' + adv.toFixed(1) + 's');
        else finish(false, 'não tocou (readyState ' + v.readyState + ', networkState ' + v.networkState + ', ' + v.currentTime.toFixed(1) + 's)');
      }, 8000);
      v.src = src;
      var p = v.play();
      if (p && p.catch) p.catch(function (e) { if (!done && e.name !== 'AbortError') finish(false, 'play() recusado: ' + e.name); });
    });
  }

  /* Player nativo pela URL do Service Worker (é o modo "sw" do player). */
  function swUrlTest(content) {
    if (!P2P.swStream || !P2P.swStream.ready) return Promise.resolve(item('Player nativo via Service Worker', 'Service Worker inativo', null));
    var jobs0 = P2P.swStream.nextId;
    return playUrlVisible('Player nativo via Service Worker', P2P.swStream.url(content, (P2P.app && P2P.app.peerId) || 'probe'),
      'se falhar: o player do aparelho busca a URL por fora do navegador').then(function (it) {
      var asked = P2P.swStream.nextId - jobs0;
      it.v += ' · o player ' + (asked ? 'pediu ' + asked + ' faixa(s) ao Service Worker' : 'NÃO pediu bytes ao Service Worker');
      return it;
    });
  }

  /* Começo (6 MB) de um vídeo real num Blob: se tocar, dá para tocar em blocos montados das peças P2P. */
  async function blobRealTest(content) {
    var label = 'Blob com começo de vídeo real (6 MB)';
    try {
      var n = Math.min(content.size, 6 * 1024 * 1024);
      var url = cfg.originBase + content.url + (content.url.indexOf('?') >= 0 ? '&' : '?') + 'peer=' + encodeURIComponent((P2P.app && P2P.app.peerId) || 'probe');
      var r = await timeout(fetch(url, { headers: { Range: 'bytes=0-' + (n - 1) } }), 20000, 'download demorou');
      var ab = await r.arrayBuffer();
      // moov no fim: o começo do arquivo sozinho não toca (o teste não se aplica)
      var dv = new DataView(ab), off = 0, order = [];
      while (off + 8 <= ab.byteLength && order.length < 8) {
        var sz = dv.getUint32(off), ty = String.fromCharCode(dv.getUint8(off + 4), dv.getUint8(off + 5), dv.getUint8(off + 6), dv.getUint8(off + 7));
        order.push(ty);
        if (sz === 1 && off + 16 <= ab.byteLength) sz = dv.getUint32(off + 8) * 4294967296 + dv.getUint32(off + 12);
        if (sz < 8) break;
        off += sz;
      }
      if (order.indexOf('moov') < 0) return item(label, 'não se aplica: moov fora dos primeiros 6 MB (' + order.join(',') + ')', null);
      var bu = URL.createObjectURL(new Blob([ab], { type: 'video/mp4' }));
      return await playUrlVisible(label, bu, 'blocos em Blob = alternativa ao MSE com P2P', function () { URL.revokeObjectURL(bu); });
    } catch (e) { return item(label, 'erro: ' + e.message, false); }
  }

  /* Vídeo de verdade da biblioteca, pela URL da origem, no player nativo (sem MSE):
     diz se o decoder aguenta a resolução real com a programação no ar e se decodifica a tempo. */
  function realUrlTest(content) {
    return new Promise(function (resolve) {
      var label = 'Vídeo real por URL (' + trunc(content.name, 28) + ')';
      var v = document.createElement('video'), done = false, t0 = U.now(), q0 = null;
      v.muted = true; v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.preload = 'auto';
      v.style.cssText = VISIBLE_CSS;
      document.body.appendChild(v);
      var quality = function () {
        if (v.getVideoPlaybackQuality) { var q = v.getVideoPlaybackQuality(); return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames }; }
        if (has(v.webkitDecodedFrameCount)) return { total: v.webkitDecodedFrameCount, dropped: v.webkitDroppedFrameCount || 0 };
        return null;
      };
      var finish = function (ok, msg) {
        if (done) return; done = true;
        try { v.pause(); } catch (e) { /* ignore */ }
        v.removeAttribute('src'); try { v.load(); } catch (e) { /* ignore */ }
        if (v.parentNode) v.parentNode.removeChild(v);
        resolve(item(label, msg, ok, 'player nativo com Range, sem MSE e sem P2P'));
      };
      v.addEventListener('error', function () { finish(false, 'erro do player (código ' + (v.error ? v.error.code : '?') + ')'); });
      v.addEventListener('playing', function () { if (!q0) { q0 = { t: U.now(), ct: v.currentTime, q: quality() }; } });
      setTimeout(function () {
        if (!q0 || v.currentTime - q0.ct < 1) {
          return finish(false, 'não tocou (readyState ' + v.readyState + ', networkState ' + v.networkState + ', ' + v.currentTime.toFixed(1) + 's)');
        }
        var secs = (U.now() - q0.t) / 1000, q1 = quality(), adv = v.currentTime - q0.ct, msg = v.videoWidth + '×' + v.videoHeight + ' · avançou ' + adv.toFixed(1) + 's em ' + secs.toFixed(1) + 's';
        if (q1 && q0.q && q1.total > q0.q.total) msg += ' · ' + Math.round((q1.total - q0.q.total) / secs) + ' quadros/s decodificados, ' + (q1.dropped - q0.q.dropped) + ' perdidos';
        else msg += ' · contador de quadros indisponível (vídeo desenhado pelo hardware)';
        finish(adv >= 3 && adv / secs > 0.6, msg);
      }, 9000);
      v.src = cfg.originBase + content.url + (content.url.indexOf('?') >= 0 ? '&' : '?') + 'peer=' + encodeURIComponent((P2P.app && P2P.app.peerId) || 'probe');
      var p = v.play();
      if (p && p.catch) p.catch(function (e) { if (!done && e.name !== 'AbortError') finish(false, 'play() recusado: ' + e.name); });
    });
  }
  function trunc(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  /* Grava e lê 2 MB num IndexedDB de teste (a LG informa quota 0 B). */
  function idbTest() {
    if (!window.indexedDB) return Promise.resolve(item('Gravar no IndexedDB', 'sem IndexedDB', false));
    var name = 'p2p-probe-' + Date.now();
    var cleanup = function () { try { indexedDB.deleteDatabase(name); } catch (e) { /* ignore */ } };
    return timeout(new Promise(function (resolve) {
      var req = indexedDB.open(name, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('s'); };
      req.onerror = function () { resolve(item('Gravar no IndexedDB', 'não abriu: ' + (req.error && req.error.name), false)); };
      req.onsuccess = function () {
        var db = req.result, data = new Uint8Array(2 * 1024 * 1024);
        for (var i = 0; i < data.length; i += 4096) data[i] = i & 255;
        try {
          var tx = db.transaction('s', 'readwrite');
          tx.objectStore('s').put(data.buffer, 'k');
          tx.oncomplete = function () {
            var g = db.transaction('s').objectStore('s').get('k');
            g.onsuccess = function () {
              var ok = g.result && g.result.byteLength === data.length;
              db.close(); cleanup();
              resolve(item('Gravar no IndexedDB', ok ? 'ok (2 MB gravados e lidos)' : 'leitura diferente do gravado', !!ok, 'sem isso o cache fica só em memória'));
            };
            g.onerror = function () { db.close(); cleanup(); resolve(item('Gravar no IndexedDB', 'erro na leitura', false)); };
          };
          tx.onerror = tx.onabort = function () { var n = tx.error && tx.error.name; db.close(); cleanup(); resolve(item('Gravar no IndexedDB', 'gravação recusada: ' + n, false, 'sem isso o cache fica só em memória')); };
        } catch (e) { db.close(); cleanup(); resolve(item('Gravar no IndexedDB', 'erro: ' + e.message, false)); }
      };
    }), 6000, 'tempo esgotado').catch(function (e) { cleanup(); return item('Gravar no IndexedDB', e.message, false); });
  }

  /* Registra (e remove) um Service Worker de teste. */
  function swTest() {
    if (!navigator.serviceWorker) return Promise.resolve(item('Registrar Service Worker', 'não existe', null));
    return timeout(navigator.serviceWorker.register('sw-probe.js', { scope: './sw-probe-scope/' }).then(function (reg) {
      return reg.unregister().then(function () { return item('Registrar Service Worker', 'ok', true, 'caminho para P2P sem MSE: o player nativo pede bytes e o SW entrega as peças'); });
    }), 6000, 'tempo esgotado').catch(function (e) { return item('Registrar Service Worker', 'falhou: ' + (e && e.message ? e.message : e), false); });
  }

  async function webcodecsDecode(tiny) {
    if (!window.VideoDecoder) return item('Decodificar por WebCodecs', 'sem VideoDecoder', null);
    return timeout(new Promise(function (resolve) {
      var frames = 0, t0 = U.now(), n = tiny.samples.length;
      var dec = new VideoDecoder({
        output: function (f) { frames++; f.close(); if (frames === n) { var ms = U.now() - t0; resolve(item('Decodificar por WebCodecs (software)', frames + ' quadros em ' + Math.round(ms) + ' ms', true)); } },
        error: function (e) { resolve(item('Decodificar por WebCodecs (software)', 'erro: ' + e.message, false)); }
      });
      try {
        dec.configure({ codec: tiny.codec, description: tiny.desc, codedWidth: tiny.w, codedHeight: tiny.h, hardwareAcceleration: 'prefer-software' });
        tiny.samples.forEach(function (s) {
          dec.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: Math.round(1e6 * s.cts / s.timescale), duration: Math.round(1e6 * s.duration / s.timescale), data: s.data }));
        });
        dec.flush().catch(function () { /* erro reportado no callback */ });
      } catch (e) { resolve(item('Decodificar por WebCodecs (software)', 'erro: ' + e.message, false)); }
    }), 6000, 'tempo esgotado').catch(function (e) { return item('Decodificar por WebCodecs (software)', e.message, false); });
  }

  async function audioDecode() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return item('Decodificar AAC (Web Audio)', 'sem Web Audio', false);
    var ctx = new AC();
    try {
      var buf = await timeout(new Promise(function (res, rej) {
        var p = ctx.decodeAudioData(b64(P2P.capsMedia.tinyAac).buffer, res, rej);
        if (p && p.then) p.then(res, rej);
      }), 4000);
      return item('Decodificar AAC (Web Audio)', 'ok, ' + buf.duration.toFixed(2) + 's · ' + buf.numberOfChannels + ' canal(is)', true);
    } catch (e) {
      return item('Decodificar AAC (Web Audio)', 'falhou: ' + (e && e.message ? e.message : e), false);
    } finally { if (ctx.close) ctx.close(); }
  }

  /* Upload de planos Y/U/V como texturas LUMINANCE + shader de conversão: o caminho de exibição
     de um player por software. Mede quadros por segundo. */
  function webglYuvBench(w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return item('WebGL: enviar quadro YUV ' + h + 'p', 'sem WebGL', false);
    var vs = 'attribute vec2 p; varying vec2 t; void main(){ t = vec2((p.x+1.0)*0.5, (1.0-p.y)*0.5); gl_Position = vec4(p,0.0,1.0); }';
    var fs = 'precision mediump float; varying vec2 t; uniform sampler2D y,u,v; void main(){ float Y=texture2D(y,t).r-0.0625, U=texture2D(u,t).r-0.5, V=texture2D(v,t).r-0.5;' +
      ' gl_FragColor=vec4(1.164*Y+1.596*V, 1.164*Y-0.392*U-0.813*V, 1.164*Y+2.017*U, 1.0); }';
    function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
    var pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return item('WebGL: enviar quadro YUV ' + h + 'p', 'shader não compilou', false);
    gl.useProgram(pr);
    var bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    var planes = [[w, h], [w / 2, h / 2], [w / 2, h / 2]].map(function (d, i) {
      var tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      var data = new Uint8Array(d[0] * d[1]); for (var k = 0; k < data.length; k++) data[k] = (k * 7 + i * 50) & 255;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, d[0], d[1], 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, data);
      gl.uniform1i(gl.getUniformLocation(pr, ['y', 'u', 'v'][i]), i);
      return { d: d, data: data };
    });
    var px = new Uint8Array(4), frames = 0, t0 = U.now();
    while (U.now() - t0 < 700) {
      for (var i = 0; i < 3; i++) {
        gl.activeTexture(gl.TEXTURE0 + i);
        planes[i].data[frames % planes[i].data.length] ^= 255;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, planes[i].d[0], planes[i].d[1], gl.LUMINANCE, gl.UNSIGNED_BYTE, planes[i].data);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // espera a GPU terminar
      frames++;
    }
    var fps = frames / ((U.now() - t0) / 1000);
    var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    return item('WebGL: enviar quadro YUV ' + h + 'p', Math.round(fps) + ' quadros/s', fps >= 30 ? true : (fps >= 20 ? null : false), '≥ 30 quadros/s para vídeo fluido');
  }

  /* Conversão YUV→RGB em JS puro num quadro 640×360: noção da CPU para trabalho de vídeo. */
  function cpuBench() {
    var w = 640, h = 360, Y = new Uint8Array(w * h), Uc = new Uint8Array(w * h / 4), Vc = new Uint8Array(w * h / 4), out = new Uint8Array(w * h * 4);
    for (var i = 0; i < Y.length; i++) Y[i] = i & 255;
    for (i = 0; i < Uc.length; i++) { Uc[i] = (i * 3) & 255; Vc[i] = (i * 5) & 255; }
    var frames = 0, t0 = U.now();
    while (U.now() - t0 < 700) {
      for (var yy = 0; yy < h; yy++) {
        for (var xx = 0; xx < w; xx++) {
          var yv = Y[yy * w + xx] - 16, ci = (yy >> 1) * (w >> 1) + (xx >> 1), u = Uc[ci] - 128, v = Vc[ci] - 128, o = (yy * w + xx) * 4;
          var r = (298 * yv + 409 * v + 128) >> 8, g = (298 * yv - 100 * u - 208 * v + 128) >> 8, b = (298 * yv + 516 * u + 128) >> 8;
          out[o] = r < 0 ? 0 : r > 255 ? 255 : r; out[o + 1] = g < 0 ? 0 : g > 255 ? 255 : g; out[o + 2] = b < 0 ? 0 : b > 255 ? 255 : b; out[o + 3] = 255;
        }
      }
      frames++;
    }
    var fps = frames / ((U.now() - t0) / 1000);
    return item('CPU: converter quadro 360p em JS', fps.toFixed(0) + ' quadros/s', null, 'PC de teste: ~700/s. Decodificar H.264 custa bem mais que isso');
  }

  function iceTest() {
    if (!window.RTCPeerConnection) return Promise.resolve(item('Candidatos ICE', 'sem WebRTC', false));
    return new Promise(function (resolve) {
      var types = {}, pc;
      try { pc = new RTCPeerConnection({ iceServers: cfg.iceServers }); } catch (e) { return resolve(item('Candidatos ICE', 'erro: ' + e.message, false)); }
      pc.createDataChannel('probe');
      var fin = function () {
        try { pc.close(); } catch (e) { /* ignore */ }
        var t = Object.keys(types);
        resolve(item('Candidatos ICE (como a TV é vista na rede)', t.join(', ') || 'nenhum',
          types.srflx || types.host ? true : false, 'host = IP local · mdns = IP local escondido · srflx = IP público via STUN · relay = TURN'));
      };
      pc.onicecandidate = function (e) {
        if (!e.candidate) return fin();
        var s = e.candidate.candidate || '', m = / typ (\w+)/.exec(s), ty = e.candidate.type || (m ? m[1] : '?');
        if (ty === 'host' && /\.local /.test(s)) ty = 'mdns';
        types[ty] = (types[ty] || 0) + 1;
      };
      pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).catch(fin);
      setTimeout(fin, 4000);
    });
  }

  /* ---------- relatório ---------- */

  function summarize(rep, full) {
    var get = function (id, k) {
      var s = rep.sections.filter(function (x) { return x.id === id; })[0];
      var it = s && s.items.filter(function (x) { return x.k.indexOf(k) === 0; })[0];
      return it || null;
    };
    var items = [];
    var mse = get('video', 'Media Source'), h264 = get('video', 'H.264 Baseline');
    items.push(item('Tocar enquanto baixa (MSE + H.264)', mse && mse.ok && h264 && h264.ok ? 'suportado' : 'não suportado', !!(mse && mse.ok && h264 && h264.ok)));
    if (full) {
      var pf = get('play', '<video> com arquivo'), pm = get('play', '<video> com MSE');
      var free = (pf && pf.ok) || (pm && pm.ok);
      items.push(item('Decoder de vídeo livre com a programação no ar', free ? 'sim' : 'não', !!free));
      var wcs = get('play', 'Decodificar por WebCodecs'), ws = get('wasm', 'SIMD'), wb = get('wasm', 'WebAssembly'), gl = get('perf', 'WebGL: enviar quadro YUV 360p');
      var path, real = rep.sections.filter(function (x) { return x.id === 'play'; })[0];
      var realOk = real && real.items.some(function (it) { return it.k.indexOf('Vídeo real por URL') === 0 && it.ok; });
      var sw = get('play', 'Registrar Service Worker'), pmv = get('play', '<video> com MSE (visível');
      var swPlay = get('play', 'Player nativo via Service Worker'), blob = get('play', 'Blob com começo');
      if ((pm && pm.ok) || (pmv && pmv.ok)) path = 'player atual (MSE): já deve funcionar' + (pm && pm.ok ? '' : ' (só com vídeo visível)');
      else if (swPlay && swPlay.ok) path = 'player nativo + Service Worker (modo "sw": o player cai nele sozinho quando o MSE não exibe quadros)';
      else if (blob && blob.ok) path = 'blocos em Blob montados das peças P2P (o player nativo toca Blob, mas não passa pelo Service Worker)';
      else if (realOk) path = 'player nativo pela URL da origem (só HTTP: o aparelho não toca Blob nem passa pelo Service Worker)';
      else if (pf && pf.ok) path = '<video> com arquivo funciona, MSE não: tocar só depois de baixar';
      else if (wcs && wcs.ok) path = 'WebCodecs por software + WebGL';
      else if (wb && wb.ok && gl && gl.ok !== false) path = 'decoder WASM (H.264 Baseline) + WebGL' + (ws && ws.ok ? ' com SIMD' : ' sem SIMD (mais lento)');
      else path = 'sem caminho de reprodução encontrado';
      items.push(item('Caminho recomendado', path, null));
    } else items.push(item('Teste completo', 'ainda não rodou: Diagnóstico → Capacidades → "Testar reprodução"', null));
    rep.sections.unshift({ id: 'summary', title: 'Resumo', items: items });
    return rep;
  }

  var caps = { last: null, running: false, bus: new U.Emitter() };

  caps.quick = async function () {
    var rep = { at: new Date().toISOString(), full: false, sections: [] };
    var parts = [device, jsApis, video, webcodecs, wasm, webgl, audio, network];
    for (var i = 0; i < parts.length; i++) {
      try { rep.sections.push(await parts[i]()); } catch (e) { rep.sections.push({ id: 'err' + i, title: 'Erro no teste', items: [item(String(parts[i].name), e.message, false)] }); }
    }
    caps.last = summarize(rep, false);
    caps.bus.emit('report', caps.last);
    return caps.last;
  };

  caps.full = async function (onProgress) {
    if (caps.running) return caps.last;
    caps.running = true;
    var step = function (s) { if (onProgress) onProgress(s); };
    try {
      step('consultas básicas…');
      var rep = await caps.quick();
      rep = { at: new Date().toISOString(), full: true, sections: rep.sections.slice(1) };
      var play = [], perf = [], tiny = null;
      try { tiny = await parseTiny(); } catch (e) { U.log('MP4 de teste: ' + e.message, 'warn'); }
      step('tocando vídeo de teste (arquivo)…');
      var r1 = await playTest(false);
      play.push(item('<video> com arquivo', r1.msg, r1.ok));
      step('tocando vídeo de teste (MSE)…');
      var r2 = await playTest(true, tiny && tiny.codec);
      play.push(item('<video> com MSE', r2.msg, r2.ok));
      step('tocando vídeo de teste (MSE, vídeo visível 320×180)…');
      var r3 = await playTest(true, tiny && tiny.codec, true);
      play.push(item('<video> com MSE (visível 320×180)', r3.msg, r3.ok, 'descarta a hipótese de o MSE só falhar com vídeo minúsculo/invisível'));
      // vídeos reais da biblioteca: o menor e o maior (normalmente resoluções diferentes)
      var lib = ((P2P.app && P2P.app.contents) || []).filter(function (c) { return /\.(mp4|m4v|mov)$/i.test(c.name); })
        .sort(function (a, b) { return a.size - b.size; });
      var picks = lib.length ? [lib[0]] : [];
      if (lib.length > 1) picks.push(lib[lib.length - 1]);
      if (picks.length) {
        step('tocando pelo player nativo via Service Worker…');
        play.push(await swUrlTest(picks[0]));
        step('tocando Blob com começo de vídeo real…');
        play.push(await blobRealTest(picks[0]));
      }
      for (var pi = 0; pi < picks.length; pi++) {
        step('tocando vídeo real por URL (' + (pi + 1) + '/' + picks.length + ')…');
        play.push(await realUrlTest(picks[pi]));
      }
      if (!picks.length) play.push(item('Vídeo real por URL', 'biblioteca vazia: envie um MP4 pelo painel', null));
      step('testando Service Worker…');
      play.push(await swTest());
      step('gravando no IndexedDB…');
      play.push(await idbTest());
      step('decodificando por WebCodecs…');
      try { play.push(tiny ? await webcodecsDecode(tiny) : item('Decodificar por WebCodecs (software)', 'MP4 de teste não lido', false)); } catch (e) { play.push(item('Decodificar por WebCodecs (software)', 'erro: ' + e.message, false)); }
      step('decodificando AAC…');
      play.push(await audioDecode());
      rep.sections.splice(1, 0, { id: 'play', title: 'Reprodução agora (com a programação no ar)', items: play });
      step('medindo GPU…');
      perf.push(webglYuvBench(640, 360));
      perf.push(webglYuvBench(1280, 720));
      step('medindo CPU…');
      perf.push(cpuBench());
      rep.sections.push({ id: 'perf', title: 'Desempenho', items: perf });
      step('testando rede (ICE)…');
      var net = rep.sections.filter(function (s) { return s.id === 'net'; })[0];
      if (net) net.items.push(await iceTest());
      caps.last = summarize(rep, true);
      caps.bus.emit('report', caps.last);
      U.log('Teste completo de capacidades concluído');
      return caps.last;
    } finally { caps.running = false; }
  };

  P2P.caps = caps;
})(window.P2P);
