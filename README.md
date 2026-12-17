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

## Como funciona

- `js/scheduler.js`: decide peça a peça entre P2P e HTTP pelo prazo de cada peça (P2P se há folga e um peer com ela;
  HTTP se urgente, se ninguém tem, se o peer estourou o prazo ou após um travamento).
- `js/player.js`: mp4box.js reempacota o MP4 para MSE seguindo o índice de amostras de cada faixa
  (funciona com moov no início/fim, fragmentado, e áudio/vídeo em blocos separados). Recupera sozinho travamentos internos.
- `js/peers.js`: malha WebRTC (DataChannel), bitfield/have, upload das peças do cache. Falhas de conexão aparecem
  no Diagnóstico com os tipos de candidato ICE de cada lado.
- `js/store.js`: cache em IndexedDB (LRU, 1 GB) + memória.

Código ES2017 sem build (async/await, `Map`, `fetch`). Para engines mais antigos, transpile com Babel.

## Limitações
- Peças recebidas de peers não são verificadas por hash (próximo passo).
- Só STUN por padrão: CGNAT/NAT simétrico ou mDNS bloqueado na rede local → usa HTTP.

mp4box.js 0.5.2 (BSD-3, `js/vendor/mp4box.LICENSE`).
