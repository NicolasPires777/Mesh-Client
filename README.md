# Mesh Client

App de TV (GingaHTML / navegador de TV) de uma CDN P2P: lista os vídeos do [Mesh Coordinator](https://github.com/NicolasPires777/Mesh-Coordinator)
e **toca enquanto baixa**. Cada pedaço vem de outros aparelhos via WebRTC; a origem HTTP só entra quando a peça é urgente,
quando ninguém a tem ou quando o peer demora.

## Rodar

```bash
python3 -m http.server 5173          # sem build; abre http://localhost:5173
# ou
docker compose up --build
```

Por padrão usa `ws://<host da página>:8080/ws`. Para outro Coordinator, sem digitar nada na TV:
`index.html?coordinator=wss://nvp-dev.com.br/system/mesh-coord/ws`.

## Variáveis do container

| Variável | Exemplo | Para quê |
| --- | --- | --- |
| `COORDINATOR_URL` | `wss://nvp-dev.com.br/system/mesh-coord/ws` | signaling; a origem HTTP é derivada daqui |
| `ORIGIN_BASE` | `https://cdn.exemplo.com` | opcional: origem HTTP em outro lugar |
| `ICE_SERVERS` | `[{"urls":"stun:stun.l.google.com:19302"}]` | STUN/TURN (JSON) |

O script `docker-entrypoint.d/40-mesh-env.sh` grava essas variáveis em `js/env.js` na subida do nginx.
Qualquer chave de `js/config.js` também pode vir pela query string (`pieceKB`, `maxPeers`, `debug=1`...).

## Controle remoto

Só setas, OK e voltar. Início: ◀ ▶ escolhe, ▲ Diagnóstico, OK assiste. Player: OK pausa, ◀ ▶ ±10s (repetir acelera),
▲ ▼ entre barra de tempo e botões, VOLTAR sai. Tecla azul: estatísticas / diagnóstico.
Teclas de voltar aceitas: 8, 27, 461, 10009, 166 (ajuste em `js/nav.js` se o middleware usar outra).

## Diagnóstico (tecla azul, ou ▲ no início)

- **Resumo:** estado do aparelho, peers conectados, últimas teclas do controle (keyCode/key de cada uma) e atividade recente.
- **Capacidades da TV:** o que o navegador/middleware tem e não tem. O teste rápido roda sozinho na abertura
  (MSE e codecs, WebCodecs, WebAssembly/SIMD, WebGL, Web Audio, WebRTC...). "Testar reprodução" roda o completo:
  toca um vídeo minúsculo com a programação no ar (arquivo e MSE), decodifica por WebCodecs, decodifica AAC,
  toca de novo via MSE com o vídeo visível (320×180), toca pelo player nativo via Service Worker (diz se o player do
  aparelho pediu os bytes ao SW), toca um Blob com os primeiros 6 MB de um vídeo real, toca o menor e o maior vídeo da biblioteca direto pela URL
  da origem (resolução real, quadros/s decodificados e perdidos), registra um Service Worker de teste, grava 2 MB
  no IndexedDB, mede o envio de quadros YUV ao WebGL (360p e 720p), mede a CPU e lista os candidatos ICE.
  No fim aparece o "caminho recomendado" de reprodução para aquela TV.
- **Log:** todas as linhas (com erros de JavaScript e console.error/warn capturados), com filtro de avisos/erros.

**Fundo transparente:** tecla **vermelha** (em qualquer tela), botão "Fundo" no Diagnóstico ou `?transparent=1`.
Deixa html/body/palco/player transparentes para ver o plano de vídeo da emissora atrás do app. Fica lembrado no aparelho.

Log e capacidades também vão para o painel do Coordinator, onde dá para ler de longe e pedir o teste completo.

## Como funciona

- `js/scheduler.js`: decide peça a peça entre P2P e HTTP pelo prazo de cada peça (P2P se há folga e um peer com ela;
  HTTP se urgente, se ninguém tem, se o peer estourou o prazo ou após um travamento).
- `js/player.js`: mp4box.js reempacota o MP4 para MSE seguindo o índice de amostras de cada faixa
  (funciona com moov no início/fim, fragmentado, e áudio/vídeo em blocos separados). Recupera sozinho travamentos internos.
  Três modos de reprodução, com fallback automático:
  - `mse` (padrão): MSE + mp4box.
  - `sw`: player nativo em tela cheia com `<video src="stream/<id>/...">`; o `sw.js` (Service Worker) intercepta os
    pedidos com Range e responde com as peças que a página entrega (P2P, cache ou HTTP), uma por vez e no ritmo do player
    (`js/swstream.js`). Usado quando o MSE recebe dados mas não exibe nenhum quadro em 8s, como numa LG webOS com a
    programação no ar. O modo que funcionou fica lembrado no aparelho.
  - `file`: baixa tudo e toca do Blob (último recurso).
  `?playback=mse|sw|file` força um modo (`mse` também apaga o modo lembrado).
- `js/store.js`: se o IndexedDB recusar gravar (QuotaExceeded, caso da LG), o cache passa a ser só em memória
  (`memOnlyCacheMB`, 128 MB).
- `js/peers.js`: malha WebRTC (DataChannel), bitfield/have, upload das peças do cache. Falhas de conexão aparecem
  no Diagnóstico com os tipos de candidato ICE de cada lado.
- `js/store.js`: cache em IndexedDB (LRU, 1 GB) + memória.

Código ES2017 sem build (async/await, `Map`, `fetch`). Para engines mais antigos, transpile com Babel.

## Limitações
- Peças recebidas de peers não são verificadas por hash (próximo passo).
- Só STUN por padrão: CGNAT/NAT simétrico ou mDNS bloqueado na rede local → usa HTTP.

mp4box.js 0.5.2 (BSD-3, `js/vendor/mp4box.LICENSE`).
