/* Service Worker mínimo, só para o teste de capacidades verificar se a TV aceita registrar um. */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('fetch', function () { /* não intercepta nada */ });
