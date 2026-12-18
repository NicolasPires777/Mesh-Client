/* Lado da página do streaming via Service Worker (ver sw.js).
   Cada pedido de bytes do player nativo vira um "job": a página entrega os bytes peça por peça,
   esperando o scheduler baixar (P2P/HTTP) as que ainda não estão no cache. */
(function (P2P) {
  'use strict';
  var U = P2P.util;

  var S = { ready: false, supported: !!navigator.serviceWorker, jobs: {}, nextId: 1, bus: new U.Emitter(), store: null, served: 0,
    owners: {},   // cid -> nº de schedulers cuidando do conteúdo (eles buscam as peças por P2P/HTTP)
    direct: {} }; // "cid:i" -> busca HTTP direta em andamento (quando não há scheduler, ex.: teste de capacidades)

  S.own = function (cid, on) { S.owners[cid] = Math.max(0, (S.owners[cid] || 0) + (on ? 1 : -1)); };

  function contentOf(cid) {
    var list = (P2P.app && P2P.app.contents) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === cid) return list[i];
    return null;
  }

  /* Sem scheduler para este conteúdo: busca a peça direto na origem. */
  function fetchDirect(cid, i) {
    var key = cid + ':' + i, c = contentOf(cid), st = S.store.peek(cid);
    if (S.direct[key] || !c || !st) return;
    var start = i * st.pieceSize, len = S.store.pieceLength(st, i);
    var url = P2P.config.originBase + c.url + (c.url.indexOf('?') >= 0 ? '&' : '?') + 'peer=' + encodeURIComponent((P2P.app && P2P.app.peerId) || '');
    S.direct[key] = fetch(url, { headers: { Range: 'bytes=' + start + '-' + (start + len - 1) } }).then(function (r) {
      if (r.status !== 206) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }).then(function (ab) { S.store.put(cid, i, ab); }).catch(function (e) {
      U.log('Stream: peça ' + i + ' direto da origem falhou: ' + e.message, 'warn');
    }).then(function () { delete S.direct[key]; });
  }

  S.init = function (store) {
    S.store = store;
    if (!navigator.serviceWorker) { U.log('Service Worker indisponível: streaming nativo desligado', 'warn'); return Promise.resolve(false); }
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'mesh-range' && e.ports && e.ports[0]) S._job(e.data, e.ports[0]);
    });
    if (navigator.serviceWorker.startMessages) navigator.serviceWorker.startMessages();
    return navigator.serviceWorker.register('sw.js', { scope: './' }).then(function () {
      if (navigator.serviceWorker.controller) return true;
      // primeira visita: o SW assume a página via clients.claim()
      return new Promise(function (res) {
        var t = setTimeout(function () { res(false); }, 5000);
        navigator.serviceWorker.addEventListener('controllerchange', function () { clearTimeout(t); res(true); });
      });
    }).then(function (ok) {
      S.ready = !!ok && !!navigator.serviceWorker.controller;
      U.log(S.ready ? 'Service Worker de streaming ativo' : 'Service Worker registrado, mas ainda não controla a página (recarregue)', S.ready ? 'info' : 'warn');
      return S.ready;
    }).catch(function (e) {
      U.log('Service Worker não registrou: ' + (e && e.message ? e.message : e), 'warn');
      return false;
    });
  };

  /* URL que o player nativo vai pedir; o SW intercepta. `o` = origem HTTP, usada só se não houver página. */
  S.url = function (content, peerId) {
    var origin = P2P.config.originBase + content.url + (content.url.indexOf('?') >= 0 ? '&' : '?') + 'peer=' + encodeURIComponent(peerId || '');
    return 'stream/' + encodeURIComponent(content.id) + '/' + encodeURIComponent(content.name) +
      '?size=' + content.size + '&ct=' + encodeURIComponent(typeOf(content.name)) + '&o=' + encodeURIComponent(origin);
  };

  function typeOf(name) {
    var ext = (String(name).split('.').pop() || '').toLowerCase();
    return { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', ts: 'video/mp2t', mp3: 'audio/mpeg', m4a: 'audio/mp4' }[ext] || 'video/mp4';
  }

  S._job = function (d, port) {
    var job = { id: S.nextId++, cid: d.cid, start: d.start, end: d.end, pos: d.start, port: port, waiting: -1, closed: false, busy: false };
    S.jobs[job.id] = job;
    S.bus.emit('job', job);
    port.onmessage = function (m) {
      if (!m.data) return;
      if (m.data.cancel) S._close(job);
      else if (m.data.pull) S._next(job);
    };
  };

  S._close = function (job) {
    if (job.closed) return;
    job.closed = true;
    delete S.jobs[job.id];
    try { job.port.close(); } catch (e) { /* ignore */ }
  };

  function waitPiece(cid, i, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var fin = function () { if (done) return; done = true; S.store.off('piece', on); clearTimeout(t); resolve(); };
      var on = function (c, k) { if (c === cid && k === i) fin(); };
      var t = setTimeout(fin, ms);
      S.store.on('piece', on);
    });
  }

  /* Próximo pedaço de um job (um por "pull" do SW). */
  S._next = async function (job) {
    if (job.closed || job.busy) return;
    job.busy = true;
    try {
      if (job.pos > job.end) { job.port.postMessage({ done: true }); S._close(job); return; }
      var st = S.store.peek(job.cid);
      if (!st) {
        var c = contentOf(job.cid);
        if (!c) { job.port.postMessage({ error: 'conteúdo desconhecido' }); S._close(job); return; }
        st = S.store.state(c);
      }
      var P = st.pieceSize, i = Math.floor(job.pos / P), ab = null;
      while (!job.closed) {
        if (S.store.has(job.cid, i)) { ab = await S.store.get(job.cid, i); if (ab) break; }
        job.waiting = i;
        S.bus.emit('waiting', job.cid, i);
        if (!S.owners[job.cid]) fetchDirect(job.cid, i);
        await waitPiece(job.cid, i, 500);
      }
      if (job.closed || !ab) return;
      job.waiting = -1;
      var off = job.pos - i * P, stop = Math.min(ab.byteLength, job.end + 1 - i * P);
      var chunk = ab.slice(off, stop);
      job.pos += chunk.byteLength;
      S.served += chunk.byteLength;
      job.port.postMessage({ chunk: chunk }, [chunk]);
    } catch (e) {
      try { job.port.postMessage({ error: String(e && e.message ? e.message : e) }); } catch (err) { /* ignore */ }
      S._close(job);
    } finally { job.busy = false; }
  };

  /* Para o scheduler: peça que o player nativo está esperando agora (ou a próxima que vai pedir). */
  S.need = function (cid) {
    var waiting = -1, frontier = -1, P = 0, st = S.store && S.store.peek(cid);
    if (st) P = st.pieceSize;
    for (var k in S.jobs) {
      var j = S.jobs[k];
      if (j.cid !== cid) continue;
      if (j.waiting >= 0 && (waiting < 0 || j.waiting < waiting)) waiting = j.waiting;
      if (P && j.pos <= j.end) { var f = Math.floor(j.pos / P); if (f > frontier) frontier = f; }
    }
    return { waiting: waiting, frontier: frontier };
  };

  S.activeJobs = function (cid) {
    var n = 0;
    for (var k in S.jobs) if (!cid || S.jobs[k].cid === cid) n++;
    return n;
  };

  P2P.swStream = S;
})(window.P2P);
