# Autoscript — Nginx template.
# Rendered by apply_settings.sh.
# Nginx handles ONLY the VPN protocols on Cloudflare-supported ports.

map $http_upgrade $is_ws { default 0; websocket 1; }

# Per-host TLS certificates. apply_settings.sh maps only hostnames whose
# certificate files already exist; everything else safely falls back to the
# panel certificate until issuance completes.
map $ssl_server_name $autoscript_ssl_cert {
    default __CERT__/fullchain.pem;
__HOST_CERT_MAP__
}

map $ssl_server_name $autoscript_ssl_key {
    default __CERT__/privkey.pem;
__HOST_KEY_MAP__
}

# Upstream pools with keepalive so xhttp "packet-up" mode reuses TCP
# connections to Xray instead of opening a new socket per upload chunk.
# xHTTP mode -> inbound: xh=stream-up · xh1=stream-one · xhp=packet-up · xha=auto
upstream xray_vmess_xh { server 127.0.0.1:10011; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vless_xh { server 127.0.0.1:10012; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_trojan_xh { server 127.0.0.1:10013; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vmess_xh1 { server 127.0.0.1:10051; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vless_xh1 { server 127.0.0.1:10052; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_trojan_xh1 { server 127.0.0.1:10053; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vmess_xhp { server 127.0.0.1:10061; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vless_xhp { server 127.0.0.1:10062; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_trojan_xhp { server 127.0.0.1:10063; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vmess_xha { server 127.0.0.1:10071; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_vless_xha { server 127.0.0.1:10072; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }
upstream xray_trojan_xha { server 127.0.0.1:10073; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }

# gRPC is HTTP/2 end-to-end and must never pass through the WS/xHTTP proxy
# directives. serviceName maps to /cdn, /rpc and /static respectively.
upstream xray_vmess_gr { server 127.0.0.1:10041; }
upstream xray_vless_gr { server 127.0.0.1:10042; }
upstream xray_trojan_gr { server 127.0.0.1:10043; }


# Cloudflare real-IP restoration + the panel upstream live in the shared
# include /etc/nginx/conf.d/grvpn-realip.conf (http context, defined once),
# together with $grvpn_panel_client_ip: the customer address behind ANY CDN.

# Higher rate — xhttp "packet-up" mode issues many small upload POSTs per
# second; the old 300r/s cap was throttling Xray uploads to a crawl.
limit_req_zone $binary_remote_addr zone=vpn_ws:10m rate=5000r/s;

# ---------- REUSABLE PROXY OPTIMIZATION ----------
# We turn off buffering for ALL vpn paths to prevent stalls/disconnects.
proxy_buffering         off;
proxy_request_buffering off;
proxy_http_version     1.1;
proxy_socket_keepalive on;
proxy_connect_timeout  75s;
proxy_read_timeout     7d;
proxy_send_timeout     7d;
proxy_max_temp_file_size 0;
send_timeout           7d;
tcp_nodelay            on;
client_body_buffer_size 512k;


# ---------------- Plain HTTP (Cloudflare orange-cloud plain ports) ---------
server {
__PLAIN_LISTENS__
    # Accept ANY hostname (catch-all) so newly-configured per-protocol /
    # per-transport domains are served immediately — no nginx edit needed
    # when the user adds a fresh vmess/vless/trojan/CDN hostname.
    server_name __SERVER_NAMES__ _;
    client_max_body_size 0;

    location = / { rewrite ^ /__ws last; }
    location /__ws {
        internal;
        limit_req  zone=vpn_ws burst=600 nodelay;
        proxy_pass         http://127.0.0.1:10000;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host       $host;
        proxy_set_header   X-Real-IP  $grvpn_panel_client_ip;
        proxy_read_timeout 7d; proxy_send_timeout 7d;
    }

    # TanStack SSR currently emits root-relative client chunks even when the
    # page itself is mounted at /dash. Route only the directory form here;
    # the exact camouflage endpoint `/assets` below remains unchanged.
    location ^~ /assets/ {
        proxy_pass http://grvpn_panel_web/assets/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        gzip on; gzip_proxied any; gzip_vary on;
        gzip_types text/css application/javascript application/json image/svg+xml;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-GRVPN-Edge "root-asset-compat" always;
    }

    # xray transports — real-looking front paths (CDN/API/media).
    # No rewrites: xray listens on exactly these paths and the panel puts the
    # same strings in client configs, so nothing can drift.
    location = /assets { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /stream { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10002;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /media { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10003;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /live { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10021;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /events { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10022;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /channel { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10023;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /upload { proxy_pass http://xray_vmess_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /download { proxy_pass http://xray_vless_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /content { proxy_pass http://xray_trojan_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /video { proxy_pass http://xray_vmess_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /playback { proxy_pass http://xray_vless_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    # The PWA manifest is a panel asset. This exact match must come before the
    # `/manifest` xHTTP tunnel route below: a prefix match would send
    # /manifest.webmanifest to Xray and return 404.
    # Public branding must work on subscription pages without a panel session.
    location ~ ^/(favicon\.(ico|png|svg)|apple-touch-icon\.png|icon-(192|512|maskable-512)\.png)$ {
        proxy_pass http://grvpn_panel_web;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=86400";
    }
    location = /manifest.webmanifest {
        proxy_pass http://grvpn_panel_web/manifest.webmanifest;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=300, must-revalidate" always;
    }
    location = /manifest { proxy_pass http://xray_trojan_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /telemetry { proxy_pass http://xray_vmess_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /metrics { proxy_pass http://xray_vless_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /collect { proxy_pass http://xray_trojan_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /edge { proxy_pass http://xray_vmess_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /gateway { proxy_pass http://xray_vless_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /relay { proxy_pass http://xray_trojan_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }

    location ^~ /cdn/ { grpc_pass grpc://xray_vmess_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }
    location ^~ /rpc/ { grpc_pass grpc://xray_vless_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }
    location ^~ /static/ { grpc_pass grpc://xray_trojan_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }

    # ---- Panel UI at /dash on every host / port -------------------------
    # nginx terminates TLS (or serves plain behind the Cloudflare proxy) and
    # reverse-proxies to the panel server on loopback. The /dash prefix is
    # stripped upstream; the client router re-adds it as its basepath.
    # Root-level API calls. The panel document lives under /dash but the app
    # issues absolute /api/... requests; without this they fell through to the
    # SSH-over-WebSocket catch-all below, which answers 200 and never sends a
    # body (sign-in appeared to hang forever).
    # Never accept panel credentials on plaintext VPN listeners.
    location ^~ /api/ { return 403; }
    location = /dash { return 302 https://__SERVER_NAMES_REDIRECT__/dash/; }
    location /dash/ {
        if ($request_method !~ ^(GET|HEAD)$) { return 403; }
        return 302 https://__SERVER_NAMES_REDIRECT__$request_uri;
    }


__SUB_LOCATIONS__

    # Fallback: anything else on this port → SSH bridge (accepts empty,
    # arbitrary or injector payloads on any path).

    location / {
        limit_req  zone=vpn_ws burst=600 nodelay;
        proxy_pass         http://127.0.0.1:10000;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host       $host;
        proxy_set_header   X-Real-IP  $grvpn_panel_client_ip;
        proxy_read_timeout 7d; proxy_send_timeout 7d;
    }
    access_log /var/log/nginx/autoscript-access.log;
    error_log  /var/log/nginx/autoscript-error.log;
}

# ---------------- TLS (Cloudflare-supported TLS ports) ---------------------
server {
__TLS_LISTENS__
    # Wildcard server_name + default_server so nginx accepts ANY SNI here
    # and the $ssl_server_name map picks the correct per-host cert. This is
    # what lets a fresh "vmess-only" or "vless-tls-only" domain start
    # serving its own real cert as soon as apply_settings has run once.
    server_name __SERVER_NAMES__ _;

    ssl_certificate     $autoscript_ssl_cert;
    ssl_certificate_key $autoscript_ssl_key;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers on;
    # TLS session resumption. VPN clients reconnect constantly (sleep/wake,
    # network switch, multi-stream speedtests); without resumption every one
    # of those pays a full handshake, which shows up as latency spikes and
    # jitter rather than as a steady RTT increase.
    # 10m shared cache ~= 40k sessions (~4k sessions per 1MB).
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets on;
    # Smaller TLS records flush sooner -> lower per-record latency for
    # interactive tunnel traffic (proxy_buffering is already off).
    ssl_buffer_size     4k;
    client_max_body_size 0;

    location = / { rewrite ^ /__ws last; }
    location /__ws {
        internal;
        limit_req  zone=vpn_ws burst=600 nodelay;
        proxy_pass         http://127.0.0.1:10000;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host       $host;
        proxy_set_header   X-Real-IP  $grvpn_panel_client_ip;
        proxy_read_timeout 7d; proxy_send_timeout 7d;
    }

    # Backward-compatible target for root-relative chunks emitted by SSR when
    # the document is served under /dash. Keep exact `/assets` for VPN traffic.
    location ^~ /assets/ {
        proxy_pass http://grvpn_panel_web/assets/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        gzip on; gzip_proxied any; gzip_vary on;
        gzip_types text/css application/javascript application/json image/svg+xml;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-GRVPN-Edge "root-asset-compat" always;
    }

    # xray transports — real-looking front paths (CDN/API/media).
    # No rewrites: xray listens on exactly these paths and the panel puts the
    # same strings in client configs, so nothing can drift.
    location = /assets { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /stream { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10002;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /media { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10003;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /live { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10021;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /events { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10022;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location = /channel { limit_req zone=vpn_ws burst=600 nodelay;
        proxy_pass http://127.0.0.1:10023;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /upload { proxy_pass http://xray_vmess_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /download { proxy_pass http://xray_vless_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /content { proxy_pass http://xray_trojan_xh;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /video { proxy_pass http://xray_vmess_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /playback { proxy_pass http://xray_vless_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    # Keep the panel PWA manifest out of the Trojan xHTTP `/manifest` route.
    # Public branding must work on subscription pages without a panel session.
    location ~ ^/(favicon\.(ico|png|svg)|apple-touch-icon\.png|icon-(192|512|maskable-512)\.png)$ {
        proxy_pass http://grvpn_panel_web;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=86400";
    }
    location = /manifest.webmanifest {
        proxy_pass http://grvpn_panel_web/manifest.webmanifest;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering on;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=300, must-revalidate" always;
    }
    location = /manifest { proxy_pass http://xray_trojan_xh1;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /telemetry { proxy_pass http://xray_vmess_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /metrics { proxy_pass http://xray_vless_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /collect { proxy_pass http://xray_trojan_xhp;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /edge { proxy_pass http://xray_vmess_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /gateway { proxy_pass http://xray_vless_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }
    location ^~ /relay { proxy_pass http://xray_trojan_xha;
        proxy_http_version 1.1;
        proxy_set_header Host $host; proxy_set_header X-Real-IP $grvpn_panel_client_ip;
        proxy_set_header X-Forwarded-For $grvpn_panel_client_ip; proxy_set_header X-GRVPN-Proxy nginx;
        proxy_set_header Connection ""; proxy_buffering off; proxy_request_buffering off;
        proxy_read_timeout 7d; proxy_send_timeout 7d; }

    location ^~ /cdn/ { grpc_pass grpc://xray_vmess_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }
    location ^~ /rpc/ { grpc_pass grpc://xray_vless_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }
    location ^~ /static/ { grpc_pass grpc://xray_trojan_gr; grpc_socket_keepalive on; grpc_read_timeout 7d; grpc_send_timeout 7d; }




    # ---- Panel UI at /dash on every host / port -------------------------
    # nginx terminates TLS (or serves plain behind the Cloudflare proxy) and
    # reverse-proxies to the panel server on loopback. The /dash prefix is
    # stripped upstream; the client router re-adds it as its basepath.
    # Root-level API calls. The panel document lives under /dash but the app
    # issues absolute /api/... requests; without this they fell through to the
    # SSH-over-WebSocket catch-all below, which answers 200 and never sends a
    # body (sign-in appeared to hang forever).
    location ^~ /api/ {
        proxy_pass http://grvpn_panel_web/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_keepalive;
        proxy_buffering on;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        add_header Cache-Control "no-store" always;
        add_header X-GRVPN-Edge "api" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }
    location = /dash { return 301 $scheme://$host/dash/; }
    # Hashed build output — immutable, safe to cache at the edge forever.
    location ^~ /dash/assets/ {
        proxy_pass http://grvpn_panel_web/assets/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Prefix /dash;
        proxy_set_header Connection "";
        proxy_buffering on;
        gzip on; gzip_proxied any; gzip_vary on;
        gzip_types text/css application/javascript application/json image/svg+xml;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-GRVPN-Edge "dash-asset" always;
    }
    location /dash/ {
        proxy_pass http://grvpn_panel_web/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Prefix /dash;
        proxy_set_header Upgrade $http_upgrade;
        # "upgrade" only for real websockets, "" otherwise, so ordinary API
        # calls reuse the grvpn_panel_web keepalive pool instead of paying a
        # fresh TCP connect + teardown per request.
        proxy_set_header Connection $connection_keepalive;
        # The global `proxy_buffering off` at the top of this file is correct
        # for VPN tunnel paths and wrong for JSON API responses — re-enable
        # buffering and compression scoped to the panel only.
        proxy_buffering on;
        proxy_request_buffering on;
        proxy_buffer_size 32k;
        proxy_buffers 16 32k;
        proxy_busy_buffers_size 64k;
        gzip on;
        gzip_proxied any;
        gzip_comp_level 5;
        gzip_min_length 512;
        gzip_vary on;
        gzip_types text/plain text/css application/javascript application/json image/svg+xml application/manifest+json;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_hide_header Cache-Control;
        add_header Cache-Control "no-store" always;
        add_header X-GRVPN-Edge "dash-tls" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }

__SUB_LOCATIONS__

    # Fallback: anything else on this TLS port → SSH bridge (SSH-over-TLS
    # for VPN apps; accepts empty, arbitrary or injector payloads).

    location / {
        limit_req  zone=vpn_ws burst=600 nodelay;
        proxy_pass         http://127.0.0.1:10000;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host       $host;
        proxy_set_header   X-Real-IP  $grvpn_panel_client_ip;
        proxy_read_timeout 7d; proxy_send_timeout 7d;
    }
    access_log /var/log/nginx/autoscript-access.log;
    error_log  /var/log/nginx/autoscript-error.log;
}
