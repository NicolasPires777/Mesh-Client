FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 docker-entrypoint.d/40-mesh-env.sh /docker-entrypoint.d/40-mesh-env.sh
COPY index.html sw.js sw-probe.js /usr/share/nginx/html/
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js

# Configuração em tempo de execução (gera js/env.js na subida do container)
ENV COORDINATOR_URL="" \
    ORIGIN_BASE="" \
    ICE_SERVERS=""

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
