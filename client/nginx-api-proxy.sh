#!/bin/sh
# Writes the optional /api reverse proxy include. API_UPSTREAM empty (Kubernetes: the ingress routes /api) = no proxy block.
set -eu
out=/etc/nginx/conf.d/api-proxy.inc
if [ -z "${API_UPSTREAM:-}" ]; then
  : > "$out"
  exit 0
fi
cat > "$out" <<CONF
  location /api/ {
    proxy_pass ${API_UPSTREAM};
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection \$connection_upgrade;
    proxy_read_timeout 3600s;
    client_max_body_size 10m;
  }
CONF
