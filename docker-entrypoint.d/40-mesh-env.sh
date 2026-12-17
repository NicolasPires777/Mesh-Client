#!/bin/sh
# Gera js/env.js a partir das variáveis de ambiente do container (roda antes do nginx subir).
#   COORDINATOR_URL  ex.: wss://nvp-dev.com.br/system/mesh-coord/ws
#   ORIGIN_BASE      opcional; padrão = COORDINATOR_URL sem o /ws (https://.../system/mesh-coord)
#   ICE_SERVERS      opcional; JSON, ex.: [{"urls":"stun:stun.l.google.com:19302"}]
set -eu
OUT="${MESH_ENV_OUT:-/usr/share/nginx/html/js/env.js}"
esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
{
  echo "window.P2P_ENV = {"
  if [ -n "${COORDINATOR_URL:-}" ]; then echo "  coordinator: \"$(esc "$COORDINATOR_URL")\","; fi
  if [ -n "${ORIGIN_BASE:-}" ]; then echo "  originBase: \"$(esc "$ORIGIN_BASE")\","; fi
  if [ -n "${ICE_SERVERS:-}" ]; then echo "  iceServers: ${ICE_SERVERS},"; fi
  echo "  _generated: \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\""
  echo "};"
} > "$OUT"
echo "mesh-client: env.js gerado (coordinator=${COORDINATOR_URL:-padrão do config.js})"
