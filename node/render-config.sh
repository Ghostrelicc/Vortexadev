#!/usr/bin/env bash
# Re-render the GRVPN node runtime configs without package install/cert issuance.
# Full installs and panel-triggered resyncs both call this file so nginx path
# routing and managed Xray inbounds cannot drift apart.
set -Eeuo pipefail

# Fall back to what the installer persisted, never to the panel/RPC hostname:
# the panel domain is the API host and has no VPN cert, so using it here made
# every resync render a vhost for the wrong name with a missing certificate.
if [ -r /etc/default/autoscript-node ]; then
  # shellcheck disable=SC1091
  . /etc/default/autoscript-node
fi

AGENT_PORT="${AGENT_PORT:-4001}"
CF_TLS_PORTS="${CF_TLS_PORTS:-443 2053 2083 2087 2096 8443}"
CF_PLAIN_PORTS="${CF_PLAIN_PORTS:-80 8080 8880 2052 2082 2086 2095}"
CF_TLS_PORTS="$(for p in $CF_TLS_PORTS; do [ "$p" = "$AGENT_PORT" ] || printf '%s ' "$p"; done)"
CF_PLAIN_PORTS="$(for p in $CF_PLAIN_PORTS; do [ "$p" = "$AGENT_PORT" ] || printf '%s ' "$p"; done)"

# ── never fight the panel for a port ────────────────────────────────────────
# A local node installed on the panel box shares one nginx. The panel vhost
# already owns 80/443 (and whatever else apply_settings.sh rendered). Emitting
# a second server block for those ports — with a `_` catch-all server_name and
# a `location = /` that proxies to the SSH-over-WS bridge — makes nginx either
# refuse to start or serve the bridge instead of the panel. Because the agent's
# path watchdog re-renders and reloads nginx about two minutes after install,
# that is exactly what took the whole panel down shortly after a fresh install.
# So: collect the listen ports every OTHER nginx server block already uses and
# drop them from the node's port lists.
# 256-bit AEAD only (AES-256-GCM / ChaCha20-Poly1305) with ECDHE. TLS 1.3
# suites are pinned too when this nginx understands ssl_conf_command (>=1.19.4);
# older nginx would refuse the directive, so it is left out there.
TLS12_CIPHERS="ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305"
TLS13_LINE=""
_ngx_ver="$(nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' || true)"
if [ -n "$_ngx_ver" ] && [ "$(printf '%s\n1.19.4\n' "$_ngx_ver" | sort -V | head -n1)" = "1.19.4" ]; then
  TLS13_LINE="ssl_conf_command Ciphersuites TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256;"
fi

_panel_ports() {
  local f
  for f in /etc/nginx/nginx.conf /etc/nginx/conf.d/*.conf /etc/nginx/sites-enabled/*; do
    [ -f "$f" ] || continue
    case "$f" in */grvpn-node.conf|*/reignovax-acme-check.conf) continue ;; esac
    sed -nE 's/^[[:space:]]*listen[[:space:]]+([^;#]*);.*/\1/p' "$f" \
      | tr -d '[]' \
      | sed -E 's#.*:##; s/[^0-9].*$//' \
      | grep -E '^[0-9]+$' || true
  done | sort -u
}
_taken="$(_panel_ports | tr '\n' ' ')"
if [ -n "$(printf '%s' "$_taken" | xargs || true)" ]; then
  _filter_ports() {
    local out="" p t keep
    for p in $1; do
      keep=1
      for t in $_taken; do [ "$p" = "$t" ] && keep=0 && break; done
      [ "$keep" = "1" ] && out="$out $p"
    done
    printf '%s' "$(printf '%s' "$out" | xargs || true)"
  }
  _tls_kept="$(_filter_ports "$CF_TLS_PORTS")"
  _plain_kept="$(_filter_ports "$CF_PLAIN_PORTS")"
  if [ "$_tls_kept" != "$(printf '%s' "$CF_TLS_PORTS" | xargs || true)" ] || \
     [ "$_plain_kept" != "$(printf '%s' "$CF_PLAIN_PORTS" | xargs || true)" ]; then
    echo "render-config: another vhost on this box already owns port(s) [${_taken% }] — leaving them alone" >&2
  fi
  CF_TLS_PORTS="$_tls_kept"
  CF_PLAIN_PORTS="$_plain_kept"
  # Sharing nginx with the panel also means we must never claim default_server.
  NODE_DEFSRV=""
fi

# ── raw TCP + gRPC front ports ──────────────────────────────────────────────
# Raw TCP has no path and no HTTP framing, so nginx cannot proxy it. Xray binds
# the canonical public ports itself and falls back into nginx on loopback for
# every non-raw handshake (see agent/services/xray_config.py). nginx must
# therefore NOT listen on the ports Xray claims — and Xray must not claim a
# port another vhost on this box (the panel, on a local node) already owns.
NGINX_FALLBACK_HTTP="${NGINX_FALLBACK_HTTP:-8081}"
NGINX_FALLBACK_H2C="${NGINX_FALLBACK_H2C:-8082}"
_port_taken() {
  local t
  for t in $_taken; do [ "$1" = "$t" ] && return 0; done
  return 1
}
_claim_front() {   # $1 = wanted port → echoes the port Xray may bind, or 0
  [ -n "${1:-}" ] || { echo 0; return; }
  if _port_taken "$1" || [ "$1" = "$AGENT_PORT" ] || [ "$1" = "${GRPC_PORT:-0}" ]; then
    echo 0
  else
    echo "$1"
  fi
}
_claim_fronts() {
  local out="" p claimed
  for p in $1; do
    claimed="$(_claim_front "$p")"
    [ "$claimed" = "0" ] || out="$out $claimed"
  done
  printf '%s' "$(printf '%s' "$out" | xargs || true)"
}
# Xray fronts every available CF port for pathless VLESS/Trojan TCP, then
# falls non-raw traffic back into nginx. This lets an account's selected port
# be honoured instead of silently forcing every TCP profile to 443/80.
XRAY_FRONT_TLS_PORTS="$(_claim_fronts "${XRAY_FRONT_TLS_PORTS:-443 2053 2083 2096 8443}")"
# Plain :80 never carries raw TCP; nginx keeps it for WS/HTTP.
XRAY_FRONT_PLAIN_PORTS="$(_claim_fronts "$(printf '%s' "${XRAY_FRONT_PLAIN_PORTS:-8080 8880 2052 2082 2095}" | tr ' ,' '\n\n' | grep -vx '80' | xargs || true)")"
XRAY_VMESS_TCP_TLS_PORT=0
XRAY_VMESS_TCP_PLAIN_PORT="$(_claim_front "${XRAY_VMESS_TCP_PLAIN_PORT:-2086}")"

_claim_direct_tls() {
  local port owner
  for port in "$@"; do
    case " $XRAY_FRONT_TLS_PORTS $XRAY_FRONT_PLAIN_PORTS $XRAY_VMESS_TCP_TLS_PORT $XRAY_VMESS_TCP_PLAIN_PORT " in
      *" $port "*) continue ;;
    esac
    [ "$(_claim_front "$port")" != "0" ] || continue
    owner="$(ss -ltnpH "sport = :$port" 2>/dev/null || true)"
    if [ -z "$owner" ] || [[ "$owner" == *'("xray",'* ]]; then
      printf '%s' "$port"
      return
    fi
  done
  printf '0'
}
if [ -z "$XRAY_FRONT_TLS_PORTS" ]; then
  direct_tls="$(_claim_direct_tls 2443 2445)"
  if [ "$direct_tls" != "0" ]; then XRAY_FRONT_TLS_PORTS="$direct_tls"; fi
fi
if [ "$XRAY_VMESS_TCP_TLS_PORT" = "0" ]; then
  XRAY_VMESS_TCP_TLS_PORT="$(_claim_direct_tls 2444 2446)"
fi
XRAY_DIRECT_TCP_TLS_PORT="$(_claim_direct_tls 2447 2448)"
XRAY_DIRECT_REALITY_TCP_PORT="$(_claim_direct_tls 2449 2450)"

_drop_ports() {   # $1 = list, $2… = ports to remove
  local list="$1"; shift
  local out="" p d keep
  for p in $list; do
    keep=1
    for d in "$@"; do [ "$p" = "$d" ] && keep=0 && break; done
    [ "$keep" = "1" ] && out="$out $p"
  done
  printf '%s' "$(printf '%s' "$out" | xargs || true)"
}
CF_TLS_PORTS="$(_drop_ports "$CF_TLS_PORTS" $XRAY_FRONT_TLS_PORTS "$XRAY_VMESS_TCP_TLS_PORT" "$XRAY_DIRECT_TCP_TLS_PORT")"
CF_PLAIN_PORTS="$(_drop_ports "$CF_PLAIN_PORTS" $XRAY_FRONT_PLAIN_PORTS "$XRAY_VMESS_TCP_PLAIN_PORT")"

# The agent reads /etc/default/autoscript-node-front when it renders the Xray
# config, so both sides always agree on who owns which port. It is written once
# per run, from write_front_env() below, after the cert paths are final.
install -d -m 0755 /etc/default 2>/dev/null || true
write_front_env() {
  cat >/etc/default/autoscript-node-front <<EOF
# Written by render-config.sh — do not edit; ports Xray binds directly.
XRAY_FRONT_TLS_PORTS="${XRAY_FRONT_TLS_PORTS}"
XRAY_FRONT_PLAIN_PORTS="${XRAY_FRONT_PLAIN_PORTS}"
NGINX_TLS_PORTS="${CF_TLS_PORTS}"
NGINX_PLAIN_PORTS="${CF_PLAIN_PORTS}"
XRAY_VMESS_TCP_TLS_PORT=${XRAY_VMESS_TCP_TLS_PORT}
XRAY_DIRECT_TCP_TLS_PORT=${XRAY_DIRECT_TCP_TLS_PORT}
XRAY_DIRECT_REALITY_TCP_PORT=${XRAY_DIRECT_REALITY_TCP_PORT}
XRAY_VMESS_TCP_PLAIN_PORT=${XRAY_VMESS_TCP_PLAIN_PORT}
FULLCHAIN=${FULLCHAIN:-}
CERTKEY=${CERTKEY:-}
EOF
}



SAN_DOMAINS="${SAN_DOMAINS:-${VPN_DOMAIN:-}}"

case "$SAN_DOMAINS" in \**) SAN_DOMAINS="${VPN_HOST:-${SAN_DOMAINS#\*.}}" ;; esac
# Never serve the panel/RPC hostname from the node vhost: the admin gave a VPN
# domain at install time and that is the only name this node terminates TLS
# for. If SAN_DOMAINS somehow carries the panel host, drop it.
if [ -n "${PANEL_DOMAIN:-}" ]; then
  _clean=""
  for d in $SAN_DOMAINS; do [ "$d" = "$PANEL_DOMAIN" ] || _clean="$_clean $d"; done
  SAN_DOMAINS="$(printf '%s' "$_clean" | xargs || true)"
fi
[ -n "$SAN_DOMAINS" ] || SAN_DOMAINS="${VPN_HOST:-}"
[ -n "$SAN_DOMAINS" ] || SAN_DOMAINS="$(hostname -f 2>/dev/null || echo _)"
CERT_HOST="${SAN_DOMAINS%% *}"

# Only claim `default_server` when nothing else on this box already does — a
# local node installed next to the panel shares nginx, and a second
# default_server on 0.0.0.0:80 makes nginx refuse to start entirely.
_defsrv_taken() {
  local f
  for f in /etc/nginx/nginx.conf /etc/nginx/conf.d/*.conf /etc/nginx/sites-enabled/*; do
    [ -f "$f" ] || continue
    case "$f" in */grvpn-node.conf) continue ;; esac
    grep -Eq '^[[:space:]]*listen[^;#]*default_server' "$f" && return 0
  done
  return 1
}
if [ -z "${NODE_DEFSRV+x}" ]; then
  if _defsrv_taken; then NODE_DEFSRV=""; else NODE_DEFSRV=" default_server"; fi
fi
# Prefer the installer's stable cert path, then Let's Encrypt live, then the
# self-signed stand-in ensure_cert() creates below.
if [ -z "${FULLCHAIN:-}" ] || [ -z "${CERTKEY:-}" ]; then
  if [ -s "/etc/autoscript/tls/fullchain.pem" ] && [ -s "/etc/autoscript/tls/privkey.pem" ]; then
    FULLCHAIN=/etc/autoscript/tls/fullchain.pem
    CERTKEY=/etc/autoscript/tls/privkey.pem
  else
    FULLCHAIN="/etc/letsencrypt/live/${CERT_HOST}/fullchain.pem"
    CERTKEY="/etc/letsencrypt/live/${CERT_HOST}/privkey.pem"
  fi
fi
# gRPC REQUIRES HTTP/2, so the TLS vhost must negotiate h2 — without it every
# gRPC client fails the handshake, which is why gRPC "did not work" at all.
# nginx >= 1.25.1 uses the `http2 on;` directive; older builds use the
# `listen … http2` flag. Detect once instead of guessing.
if [ -z "${H2_DIRECTIVE:-}" ] && [ -z "${H2_LISTEN:-}" ]; then
  _nginx_ver="$(nginx -v 2>&1 | sed -nE 's#.*nginx/([0-9]+\.[0-9]+\.[0-9]+).*#\1#p')"
  _v_major="${_nginx_ver%%.*}"; _v_rest="${_nginx_ver#*.}"
  _v_minor="${_v_rest%%.*}"; _v_patch="${_v_rest#*.}"
  if [ -n "$_nginx_ver" ] && { [ "${_v_major:-0}" -gt 1 ] \
      || { [ "${_v_major:-0}" -eq 1 ] && [ "${_v_minor:-0}" -gt 25 ]; } \
      || { [ "${_v_major:-0}" -eq 1 ] && [ "${_v_minor:-0}" -eq 25 ] && [ "${_v_patch:-0}" -ge 1 ]; }; }; then
    H2_DIRECTIVE="    http2 on;"
  else
    H2_LISTEN=" http2"
  fi
fi
H2_DIRECTIVE="${H2_DIRECTIVE:-}"
H2_LISTEN="${H2_LISTEN:-}"



render_xray_config() {
  if [ -f /opt/autoscript-node/agent/services/xray_config.py ]; then
    py=python3
    [ -x /opt/autoscript-node/venv/bin/python ] && py=/opt/autoscript-node/venv/bin/python
    "$py" - <<'PY'
import json, pathlib, sys
sys.path.insert(0, "/opt/autoscript-node")
from agent.services import xray_config
users_path = pathlib.Path("/usr/local/etc/xray/users.json")
users = None
try:
    if users_path.is_file():
        users = json.loads(users_path.read_text())
except Exception:
    users = None
if not isinstance(users, list):
    # Fall back to the durable panel set; never treat a missing snapshot as
    # "no accounts" — that rendered an empty Xray config on every update.
    try:
        cached = json.loads(pathlib.Path("/var/lib/autoscript-node/user-set.json").read_text())
        users = cached.get("xray") if isinstance(cached, dict) else None
    except Exception:
        users = None
if isinstance(users, list):
    policy = {}
    try:
        policy = json.loads(pathlib.Path("/usr/local/etc/xray/policy.json").read_text()) or {}
    except Exception:
        policy = {}
    from agent.services import xray as xray_svc
    cfg_path = pathlib.Path("/usr/local/etc/xray/config.json")
    try:
        changed = xray_config.write(users, policy if isinstance(policy, dict) else {}, validate=xray_svc.config_valid)
        ok = changed or xray_svc.config_valid(cfg_path)[0]
    except ValueError as error:
        print("render-config: Xray rejected the candidate: " + str(error)[-300:], file=sys.stderr)
        ok = cfg_path.is_file() and xray_svc.config_valid(cfg_path)[0]
    if not ok:
        ok = xray_svc.write_safe(users)
    if ok:
        xray_svc.open_direct_ports(xray_config.front_ports())
else:
    print("render-config: no account snapshot readable, keeping current Xray config", file=sys.stderr)
PY
  fi
}

render_locations() {
  echo "    include /etc/nginx/snippets/grvpn-custom-profiles.conf;"
  cat <<'LOC'
    # --- Real-looking front paths (CDN/API/media) ---------------------------
    # No rewrites: Xray listens on exactly these paths, and the panel puts the
    # same strings in client configs. One table, three places, zero drift.
    location = /assets { proxy_pass http://127.0.0.1:10001; include /etc/nginx/snippets/grvpn-ws.conf; }
    location = /stream { proxy_pass http://127.0.0.1:10002; include /etc/nginx/snippets/grvpn-ws.conf; }
    location = /media  { proxy_pass http://127.0.0.1:10003; include /etc/nginx/snippets/grvpn-ws.conf; }

    # httpupgrade
    location = /live    { proxy_pass http://127.0.0.1:10021; include /etc/nginx/snippets/grvpn-ws.conf; }
    location = /events  { proxy_pass http://127.0.0.1:10022; include /etc/nginx/snippets/grvpn-ws.conf; }
    location = /channel { proxy_pass http://127.0.0.1:10023; include /etc/nginx/snippets/grvpn-ws.conf; }

    # xHTTP appends session/upload suffixes below the configured path.
    location ^~ /upload    { proxy_pass http://grvpn_vmess_xh;   include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /download  { proxy_pass http://grvpn_vless_xh;   include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /content   { proxy_pass http://grvpn_trojan_xh;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /video     { proxy_pass http://grvpn_vmess_xh1;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /playback  { proxy_pass http://grvpn_vless_xh1;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /manifest  { proxy_pass http://grvpn_trojan_xh1; include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /telemetry { proxy_pass http://grvpn_vmess_xhp;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /metrics   { proxy_pass http://grvpn_vless_xhp;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /collect   { proxy_pass http://grvpn_trojan_xhp; include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /edge      { proxy_pass http://grvpn_vmess_xha;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /gateway   { proxy_pass http://grvpn_vless_xha;  include /etc/nginx/snippets/grvpn-xh.conf; }
    location ^~ /relay     { proxy_pass http://grvpn_trojan_xha; include /etc/nginx/snippets/grvpn-xh.conf; }

    # gRPC — its own transport, its own upstreams. serviceName maps 1:1 to the
    # request prefix (/cdn/Tun, /rpc/Tun, /static/Tun) and MUST be proxied with
    # grpc_pass over h2c; proxy_pass would break the HTTP/2 framing. These
    # never share settings with WS/xHTTP and carry no path parameter.
    location ^~ /cdn/    { grpc_pass grpc://127.0.0.1:10041; include /etc/nginx/snippets/grvpn-grpc.conf; }
    location ^~ /rpc/    { grpc_pass grpc://127.0.0.1:10042; include /etc/nginx/snippets/grvpn-grpc.conf; }
    location ^~ /static/ { grpc_pass grpc://127.0.0.1:10043; include /etc/nginx/snippets/grvpn-grpc.conf; }

    # SSH-over-WebSocket / HTTP-Injector bridge. Catch-all, same as the panel
    # box: injector payloads use arbitrary paths ("/ssh", "/?u=", "/cdn-cgi/..."),
    # and an exact "/" match answered those with nginx's 404 page, which is why
    # SSH + Payload failed while TLS/stunnel and proxy modes worked. Every VPN
    # transport above is a longer ^~ prefix or exact match, so it still wins.
    location / { proxy_pass http://127.0.0.1:10080; include /etc/nginx/snippets/grvpn-ws.conf; }

    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; default_type text/plain; }
    location = /health { return 200 'ok'; add_header Content-Type text/plain; }
LOC
}


# nginx must be able to serve the TLS ports, otherwise the whole vhost — path
# routing included — is rejected and clients hit a bare web page instead of
# Xray. A self-signed cert keeps the SAME routing result for every path, so it
# is the only accepted stand-in; it never replaces a real cert that exists.
ensure_cert() {
  if [ -s "$FULLCHAIN" ] && [ -s "$CERTKEY" ]; then return 0; fi
  install -d -m 0755 /etc/autoscript/tls
  FULLCHAIN=/etc/autoscript/tls/fullchain.pem
  CERTKEY=/etc/autoscript/tls/privkey.pem
  if [ -s "$FULLCHAIN" ] && [ -s "$CERTKEY" ]; then return 0; fi
  echo "render-config: no TLS certificate for ${SAN_DOMAINS%% *} — generating a self-signed one so path routing stays up" >&2
  openssl req -x509 -sha384 -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes -days 3650     -subj "/CN=${SAN_DOMAINS%% *}" -keyout "$CERTKEY" -out "$FULLCHAIN" >/dev/null 2>&1 || {
      echo "render-config: could not create a self-signed certificate" >&2
      return 1
    }
  chmod 644 "$FULLCHAIN"; chmod 640 "$CERTKEY"
  if id www-data >/dev/null 2>&1; then chgrp www-data "$CERTKEY" 2>/dev/null || true; fi
}

render_nginx_config() {
  install -d -m 0755 /etc/nginx/snippets /etc/nginx/conf.d
  ensure_cert || true
  # Simple customer address: the first address a CDN reports (its client header,
  # else the first X-Forwarded-For hop), else the connecting address. Works with
  # any CDN, no lists. (2.47.0's CDN-trust files are removed.)
  rm -f /etc/nginx/conf.d/grvpn-cdn-trust.conf; rm -rf /etc/nginx/grvpn-cdn-trust
  cat >/etc/nginx/conf.d/grvpn-node-clientip.conf <<'GRVPN_NODE_CLIENTIP'
map "$http_cf_connecting_ip|$http_ali_cdn_real_ip|$http_true_client_ip|$http_fastly_client_ip|$http_x_forwarded_for" $grvpn_client_ip {
    default $remote_addr;
    "~^\s*(?<grvpn_ip1>[0-9A-Fa-f:.]+)\s*\|" $grvpn_ip1;
    "~^[^|]*\|\s*(?<grvpn_ip2>[0-9A-Fa-f:.]+)\s*\|" $grvpn_ip2;
    "~^[^|]*\|[^|]*\|\s*(?<grvpn_ip3>[0-9A-Fa-f:.]+)\s*\|" $grvpn_ip3;
    "~^[^|]*\|[^|]*\|[^|]*\|\s*(?<grvpn_ip4>[0-9A-Fa-f:.]+)\s*\|" $grvpn_ip4;
    "~^[^|]*\|[^|]*\|[^|]*\|[^|]*\|\s*(?<grvpn_ip5>[0-9A-Fa-f:.]+)" $grvpn_ip5;
}
GRVPN_NODE_CLIENTIP
  cat >/etc/nginx/snippets/grvpn-ws.conf <<'SNIP'
proxy_http_version 1.1;
proxy_set_header Upgrade    $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host       $host;
proxy_set_header X-Real-IP  $grvpn_client_ip;
proxy_set_header X-Forwarded-For $grvpn_client_ip;
proxy_set_header X-GRVPN-Proxy nginx;
proxy_buffering off;
proxy_request_buffering off;
proxy_socket_keepalive on;
proxy_read_timeout 7d;
proxy_send_timeout 7d;
proxy_ignore_client_abort on;
reset_timedout_connection on;
lingering_close off;
SNIP
  cat >/etc/nginx/snippets/grvpn-xh.conf <<'SNIP'
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host      $host;
proxy_set_header X-Real-IP $grvpn_client_ip;
proxy_set_header X-Forwarded-For $grvpn_client_ip;
proxy_set_header X-GRVPN-Proxy nginx;
proxy_buffering off;
proxy_request_buffering off;
proxy_socket_keepalive on;
proxy_read_timeout 7d;
proxy_send_timeout 7d;
proxy_max_temp_file_size 0;
proxy_ignore_client_abort on;
reset_timedout_connection on;
lingering_close off;
SNIP
  cat >/etc/nginx/snippets/grvpn-grpc.conf <<'SNIP'
grpc_socket_keepalive on;
grpc_read_timeout 7d;
grpc_send_timeout 7d;
grpc_set_header X-Real-IP $grvpn_client_ip;
grpc_set_header X-Forwarded-For $grvpn_client_ip;
grpc_set_header X-GRVPN-Proxy nginx;
client_body_timeout 7d;
client_max_body_size 0;
SNIP
  # Cert paths are final only after ensure_cert(); publish them (and the front
  # ports) for the agent's Xray renderer in one write.
  write_front_env
  {

    echo "# GRVPN node — Xray fronted on all Cloudflare-supported ports."
    for spec in vmess:xh:10011 vless:xh:10012 trojan:xh:10013 vmess:xh1:10051 vless:xh1:10052 trojan:xh1:10053 vmess:xhp:10061 vless:xhp:10062 trojan:xhp:10063 vmess:xha:10071 vless:xha:10072 trojan:xha:10073; do
      _p="${spec%%:*}"; _rest="${spec#*:}"; _k="${_rest%%:*}"; _port="${_rest#*:}"
      echo "upstream grvpn_${_p}_${_k} { server 127.0.0.1:${_port}; keepalive 32; keepalive_requests 100000; keepalive_timeout 60s; }"
    done
    # No ports left (panel owns them all) → no server block at all. An empty
    # `listen` list would silently fall back to nginx's default :80.
    if [ -n "$(printf '%s' "$CF_PLAIN_PORTS" | xargs || true)" ]; then
    echo; echo "server {"
    first=1; for p in $CF_PLAIN_PORTS; do [ $first = 1 ] && d="$NODE_DEFSRV" && first=0 || d=""; echo "    listen ${p}${d};"; echo "    listen [::]:${p}${d};"; done
    echo "    server_name ${SAN_DOMAINS:-_};"; echo "    client_max_body_size 0;"; render_locations; echo "    access_log /var/log/nginx/grvpn-node.access.log;"; echo "    error_log  /var/log/nginx/grvpn-node.error.log crit;"; echo "}"
    fi
    if [ -n "$(printf '%s' "$CF_TLS_PORTS" | xargs || true)" ]; then
    echo; echo "server {"
    first=1; for p in $CF_TLS_PORTS; do [ $first = 1 ] && d="$NODE_DEFSRV" && first=0 || d=""; echo "    listen ${p}${d} ssl${H2_LISTEN};"; echo "    listen [::]:${p}${d} ssl${H2_LISTEN};"; done
    [ -n "$H2_DIRECTIVE" ] && echo "$H2_DIRECTIVE"
    echo "    server_name ${SAN_DOMAINS:-_};"; echo "    ssl_certificate     ${FULLCHAIN};"; echo "    ssl_certificate_key ${CERTKEY};"; echo "    ssl_protocols TLSv1.2 TLSv1.3;"; echo "    ssl_ciphers ${TLS12_CIPHERS};"; echo "    ssl_prefer_server_ciphers on;"; [ -n "$TLS13_LINE" ] && echo "    $TLS13_LINE"; echo "    ssl_session_cache   shared:SSL:10m;"; echo "    ssl_session_timeout 1d;"; echo "    ssl_session_tickets on;"; echo "    ssl_buffer_size     4k;"; echo "    client_max_body_size 0;"; render_locations; echo "    access_log /var/log/nginx/grvpn-node.access.log;"; echo "    error_log  /var/log/nginx/grvpn-node.error.log crit;"; echo "}"
    fi

    # ── loopback vhosts for the Xray raw-TCP fronts ────────────────────────
    # Everything Xray receives on 443/80 that is NOT a raw VLESS/Trojan
    # handshake is forwarded here, already TLS-terminated. Two blocks because
    # gRPC needs h2c while WS needs HTTP/1.1 Upgrade — they can never share a
    # listener, and this is what keeps TCP, WS/xHTTP and gRPC independent.
    if [ "$NGINX_FALLBACK_PROXY" = 1 ]; then _pp=" proxy_protocol"; else _pp=""; fi
    echo; echo "server {"
    echo "    listen 127.0.0.1:${NGINX_FALLBACK_HTTP}${_pp};"
    [ -n "$_pp" ] && { echo "    set_real_ip_from 127.0.0.1;"; echo "    real_ip_header proxy_protocol;"; }
    echo "    server_name ${SAN_DOMAINS:-_};"
    echo "    client_max_body_size 0;"
    render_locations
    echo "    access_log off;"
    echo "    error_log  /var/log/nginx/grvpn-node.error.log crit;"
    echo "}"
    echo; echo "server {"
    echo "    listen 127.0.0.1:${NGINX_FALLBACK_H2C}${_pp}${H2_LISTEN};"
    [ -n "$_pp" ] && { echo "    set_real_ip_from 127.0.0.1;"; echo "    real_ip_header proxy_protocol;"; }
    [ -n "$H2_DIRECTIVE" ] && echo "$H2_DIRECTIVE"
    echo "    server_name ${SAN_DOMAINS:-_};"
    echo "    client_max_body_size 0;"
    render_locations
    echo "    access_log off;"
    echo "    error_log  /var/log/nginx/grvpn-node.error.log crit;"
    echo "}"
  } >/etc/nginx/conf.d/grvpn-node.conf
  if [ -r /usr/local/etc/xray/policy.json ] && [ -f /opt/autoscript-node/agent/services/nginx.py ]; then
    local python_bin=python3
    [ -x /opt/autoscript-node/venv/bin/python ] && python_bin=/opt/autoscript-node/venv/bin/python
    "$python_bin" - <<'PY'
import json
import sys
sys.path.insert(0, "/opt/autoscript-node")
from agent.services import nginx, xray_config
from agent.services.xray import POLICY_SNAPSHOT

policy = json.loads(POLICY_SNAPSHOT.read_text(encoding="utf-8"))
profiles, _ = xray_config.custom_configs_detailed(policy)
ports = {profile["port"] for profile in profiles if profile.get("directFrontend")}
if ports:
    existing = nginx.MANAGED_VHOST.read_text(encoding="utf-8")
    nginx._write_routes(nginx.managed_port_text(existing, ports), nginx.MANAGED_VHOST)
nginx._write_routes(nginx.profile_routes(profiles))
PY
  fi
}

NGINX_FALLBACK_PROXY="${NGINX_FALLBACK_PROXY:-1}"
if ! command -v nginx >/dev/null 2>&1 || ! nginx -V 2>&1 | grep -q 'http_realip_module'; then
  NGINX_FALLBACK_PROXY=0
fi

xray_fallback_xver_matches() {
  local want="$1" cfg=/usr/local/etc/xray/config.json
  [ -f "$cfg" ] || return 0
  python3 - "$cfg" "$want" "$NGINX_FALLBACK_HTTP" "$NGINX_FALLBACK_H2C" <<'PY'
import json, sys
cfg, want, ports = sys.argv[1], int(sys.argv[2]), {int(sys.argv[3]), int(sys.argv[4])}
try:
    data = json.load(open(cfg))
except Exception:
    sys.exit(0)
for inbound in data.get("inbounds") or []:
    for fb in (inbound.get("settings") or {}).get("fallbacks") or []:
        try:
            dest = int(fb.get("dest"))
        except (TypeError, ValueError):
            continue
        if dest in ports and int(fb.get("xver") or 0) != want:
            sys.exit(1)
sys.exit(0)
PY
}

if [ ! -e /etc/nginx/snippets/grvpn-custom-profiles.conf ]; then
  install -d -m 0755 /etc/nginx/snippets
  install -m 0644 /dev/null /etc/nginx/snippets/grvpn-custom-profiles.conf
fi
render_nginx_config
render_xray_config
if [ "$NGINX_FALLBACK_PROXY" = 1 ] && ! xray_fallback_xver_matches 1; then
  echo "render-config: Xray config was not refreshed — keeping nginx fallbacks without PROXY protocol" >&2
  NGINX_FALLBACK_PROXY=0
  render_nginx_config
fi


# Nodes hold the same long-lived xhttp/WS upstreams as the panel, so they hit
# the distro's 768 worker_connections ceiling just as easily. Tune first, then
# validate below.
for _tn in \
  "$(dirname "${BASH_SOURCE[0]}")/scripts/tune-nginx.sh" \
  /opt/autoscript-node/scripts/tune-nginx.sh \
  /opt/autoscript/scripts/tune-nginx.sh
do
  [ -f "$_tn" ] && { bash "$_tn" "${NGINX_WORKER_CONNECTIONS:-4096}" || true; break; }
done

# Self-heal the one nginx failure that takes the whole node offline: another
# vhost on this box (usually the panel, on a local node) already owns
# `default_server` on 0.0.0.0:80. Re-render without the flag and retest.
if command -v nginx >/dev/null 2>&1; then

  if ! nginx -t 2>/tmp/grvpn-nginx-test.log; then
    if grep -qi 'duplicate default server' /tmp/grvpn-nginx-test.log && [ -n "$NODE_DEFSRV" ]; then
      echo "render-config: another vhost already owns default_server — re-rendering without it" >&2
      NODE_DEFSRV=""
      render_nginx_config
      nginx -t >/tmp/grvpn-nginx-test.log 2>&1 || cat /tmp/grvpn-nginx-test.log >&2
    elif [ "$NGINX_FALLBACK_PROXY" = 1 ]; then
      echo "render-config: nginx rejected PROXY protocol fallbacks — re-rendering without them" >&2
      NGINX_FALLBACK_PROXY=0
      render_nginx_config
      render_xray_config
      nginx -t >/tmp/grvpn-nginx-test.log 2>&1 || cat /tmp/grvpn-nginx-test.log >&2
    else
      cat /tmp/grvpn-nginx-test.log >&2
    fi
  fi
  rm -f /tmp/grvpn-nginx-test.log 2>/dev/null || true
fi

