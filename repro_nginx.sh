#!/usr/bin/env bash
mkdir -p /tmp/nginx/conf.d /tmp/nginx/sites-enabled
cat > /tmp/nginx/nginx.conf <<'CONF'
events { worker_connections 768; }
http {
    include /tmp/nginx/sites-enabled/*;
    include /tmp/nginx/conf.d/*.conf;
}
CONF

cat > /tmp/nginx/sites-enabled/panel.conf <<'CONF'
server {
    listen 80 default_server;
    server_name panel.example.com _;
    location / { return 200 "panel"; }
}
CONF

cat > /tmp/nginx/conf.d/node.conf <<'CONF'
server {
    listen 8080;
    server_name node.example.com _;
    location / { return 200 "node"; }
}
CONF

nginx -t -c /tmp/nginx/nginx.conf
