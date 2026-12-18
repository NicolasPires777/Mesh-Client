/* Configuração do client. Ordem: padrões abaixo → window.P2P_ENV (js/env.js, gerado pelo container)
   → query string, ex.: index.html?coordinator=ws://10.0.0.5:8080/ws&pieceKB=512&debug=1 */
var P2P = window.P2P || {};
window.P2P = P2P;

P2P.config = (function () {
  var cfg = {
    // Signaling WebSocket do Coordinator. A origem HTTP é derivada daqui (ws→http, /ws removido).
    coordinator: (location.protocol === 'https:' ? 'wss://' : 'ws://') + (location.hostname || 'localhost') + ':8080/ws',
    // Pode apontar para outra origem/CDN HTTP. Vazio = derivado do coordinator.
    originBase: '',

    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],

    pieceKB: 256,          // tamanho da peça (unidade de troca P2P/HTTP e de cache)
    chunkKB: 16,           // tamanho de cada mensagem no DataChannel (16 KiB é o seguro entre engines)

    maxPeers: 8,           // conexões WebRTC simultâneas
    maxP2PPerPeer: 2,      // peças em voo por peer
    maxHttpInflight: 2,    // peças em voo via HTTP

    // Decisão P2P × HTTP (segundos de mídia até a peça ser necessária)
    lookaheadSec: 60,      // até onde o scheduler pede peças (P2P) à frente do ponto de reprodução
    httpHorizonSec: 14,    // peça sem nenhum peer que a tenha: vai para HTTP quando faltar menos que isso
    safetySec: 2.5,        // margem: P2P só é tentado se houver tempo para fallback HTTP depois
    p2pMinTimeoutMs: 900,  // P2P nunca tem menos que isso para entregar uma peça
    p2pMaxTimeoutMs: 5000, // nem mais que isso
    startupGraceSec: 2.0,  // na partida, folga assumida para calcular quando cada peça será necessária
    startupP2PTimeoutMs: 1500, // na partida, prazo de um peer para entregar uma peça antes do HTTP
    connectGraceMs: 1500,  // na partida, espera a conexão com peers que o Coordinator diz terem o vídeo
    stallHttpBiasSec: 20,  // após um travamento, peças urgentes vão direto para HTTP por esse tempo
    maxBufferSec: 45,      // não alimenta o player além disso à frente (memória da TV)
    maxBufferMB: 60,       // ...nem além disso em bytes: 4K/HDR estoura a cota do SourceBuffer bem antes de 45s
    backBufferSec: 30,     // mantém isso de buffer para trás (voltar 10s não rebaixa)
    backBufferMB: 15,      // ...limitado também em bytes
    assumedBitrateKbps: 4000, // estimativa até o player conhecer a duração real

    maxCacheMB: 1024,      // cache em IndexedDB (LRU por conteúdo)
    memCacheMB: 48,        // peças recentes em memória (servir peers e reprodução)

    transparent: false,    // fundo transparente (vê o vídeo da emissora atrás do app); também tecla vermelha
    playback: '',          // '' = automático; 'mse' | 'sw' | 'file' força um modo de reprodução
    memOnlyCacheMB: 128,   // limite do cache quando o IndexedDB não grava (ex.: LG webOS: QuotaExceeded)

    osdTimeoutMs: 5000,
    seekStepSec: 10,
    debug: false
  };

  var env = window.P2P_ENV || {};
  for (var ek in env) if (ek in cfg && env[ek] !== '' && env[ek] != null) cfg[ek] = env[ek];

  try {
    var q = location.search.replace(/^\?/, '').split('&');
    for (var i = 0; i < q.length; i++) {
      if (!q[i]) continue;
      var kv = q[i].split('=');
      var k = decodeURIComponent(kv[0]);
      var v = decodeURIComponent(kv.slice(1).join('=') || '');
      if (!(k in cfg)) continue;
      if (typeof cfg[k] === 'number') cfg[k] = Number(v);
      else if (typeof cfg[k] === 'boolean') cfg[k] = v === '1' || v === 'true';
      else if (k === 'iceServers') cfg[k] = JSON.parse(v);
      else cfg[k] = v;
    }
  } catch (e) { /* query inválida: segue com padrão */ }

  cfg.pieceSize = cfg.pieceKB * 1024;
  cfg.chunkSize = cfg.chunkKB * 1024;
  if (!cfg.originBase) cfg.originBase = cfg.coordinator.replace(/^ws/, 'http').replace(/\/ws\/?$/, '');
  return cfg;
})();
