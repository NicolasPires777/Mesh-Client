/* Service Worker de streaming do Mesh Client.
   O player nativo (<video src="stream/<id>/<nome>?size=...">) pede bytes com Range; este SW responde
   206 com um ReadableStream cujos pedaços vêm da página (peças baixadas por P2P, cache ou HTTP).
   Assim TVs em que o MSE não funciona (ex.: LG webOS com a programação no ar) tocam enquanto baixam,
   em tela cheia, sem perder o P2P. Qualquer outro pedido passa direto para a rede. */
'use strict';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  var m = /\/stream\/([^/]+)\/[^/]*$/.exec(url.pathname);
  if (!m || url.origin !== self.location.origin) return; // não é nosso: rede
  e.respondWith(serve(e, m[1], url));
});

function parseRange(h, size) {
  var m = /bytes=(\d*)-(\d*)/.exec(h || '');
  if (!m) return null;
  var start, end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; } // sufixo: últimos N bytes
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2])); }
  if (start >= size || start > end) return 'invalid';
  return { start: start, end: end };
}

async function findClient(e) {
  var c = e.clientId ? await self.clients.get(e.clientId) : null;
  if (c) return c;
  var list = await self.clients.matchAll({ type: 'window' });
  return list[0] || null;
}

async function serve(e, cid, url) {
  var size = Number(url.searchParams.get('size') || 0);
  var ct = url.searchParams.get('ct') || 'video/mp4';
  var origin = url.searchParams.get('o');
  var hdr = e.request.headers.get('range');
  var r = parseRange(hdr, size);
  if (r === 'invalid') return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  var start = r ? r.start : 0, end = r ? r.end : size - 1;

  var client = await findClient(e);
  if (!client) {
    // sem página para entregar as peças (não deveria acontecer): vai direto à origem
    if (!origin) return new Response('sem página', { status: 503 });
    var h = new Headers();
    if (hdr) h.set('Range', hdr);
    return fetch(origin, { headers: h });
  }

  var ch = new MessageChannel(), port = ch.port1, waiting = null, closed = false;
  port.onmessage = function (m) { if (waiting) { var w = waiting; waiting = null; w(m.data); } };
  client.postMessage({ type: 'mesh-range', cid: cid, start: start, end: end, size: size }, [ch.port2]);

  var body = new ReadableStream({
    // um pedaço por vez: a página só manda o próximo quando o player consome (backpressure)
    pull: function (controller) {
      return new Promise(function (resolve) {
        waiting = function (d) {
          if (d.chunk) controller.enqueue(new Uint8Array(d.chunk));
          else if (d.done) { closed = true; controller.close(); port.close(); }
          else if (d.error) { closed = true; controller.error(new Error(d.error)); port.close(); }
          resolve();
        };
        port.postMessage({ pull: true });
      });
    },
    cancel: function () {
      if (closed) return;
      closed = true;
      try { port.postMessage({ cancel: true }); port.close(); } catch (err) { /* ignore */ }
    }
  });

  var headers = { 'Content-Type': ct, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Cache-Control': 'no-store' };
  if (r) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  return new Response(body, { status: r ? 206 : 200, headers: headers });
}
