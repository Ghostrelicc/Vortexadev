#!/usr/bin/env bash
# Re-render nginx vhost from DB settings and reload services safely.
set -euo pipefail
# shellcheck disable=SC1091
source /etc/autoscript/agent.env

DB="${DB_PATH:-/etc/autoscript/db.sqlite}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/autoscript}"
OUT=/etc/nginx/sites-available/autoscript-panel.conf

mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled

# `http2 on;` only exists from nginx 1.25.1. Older builds (Debian 11/12,
# Ubuntu 20.04/22.04) fail the config test with
#   [emerg] unknown directive "http2"
# and then nginx will not start at all. Detect the version once and let the
# renderer pick the directive form this nginx actually understands.
NGINX_VER="$(nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9.]*\).*#\1#p')"
export NGINX_VER
python3 - "$DB" "$INSTALL_ROOT" "${PANEL_DOMAIN:-}" <<'PY'

import json, os, re, sqlite3, sys
from pathlib import Path

db_path, install_root, panel_env = sys.argv[1:4]
con = sqlite3.connect(db_path)

def kv(key, default=""):
    row = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row[0] if row and row[0] is not None else default

def port_list(raw, defaults, allowed):
    out = []
    for item in str(raw or "").replace(" ", ",").split(","):
        try:
            port = int(item.strip())
        except Exception:
            continue
        if port in allowed and port not in out:
            out.append(port)
    return out or [p for p in defaults if p in allowed]

domain = (kv("panel.domain", panel_env) or panel_env).strip()
tls_ports = port_list(kv("panel.tlsPorts", "443,2053,2083,2087,2096,8443"), [443, 2053, 2083, 2087, 2096, 8443], {443, 2053, 2083, 2087, 2096, 8443})
plain_ports = port_list(kv("panel.plainPorts", "80,8080,8880,2052,2082,2086,2095"), [80, 8080, 8880, 2052, 2082, 2086, 2095], {80, 8080, 8880, 2052, 2082, 2086, 2095})

valid = re.compile(r"^(?=.{1,253}$)(?!-)[A-Za-z0-9.-]+(?<!-)$")
hosts = []

def add(value):
    host = (value or "").strip().lower()
    host = host.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0]
    if not host or "." not in host or host.startswith("*.") or not valid.match(host):
        return
    if host not in hosts:
        hosts.append(host)

add(domain)
add(kv("panel.directDomain", ""))

if kv("vpn.usePanelDomain", "1") != "1":
    add(kv("vpn.domain", ""))

# A node installed on this same box has its own VPN hostname (e.g.
# sg-v4-sin03.edge-grvpn.com) AND its own certificate. It must be served here
# with THAT certificate — otherwise the only name nginx answers for with a
# matching cert is the panel/RPC domain, and every client reaching the local
# node over TLS gets a certificate/name mismatch.
#
# Sources, most authoritative first:
#   · /etc/default/autoscript-node — written by node/install.sh, so it carries
#     the exact hostnames the node issued its cert for (VPN_HOST, VPN_DOMAIN and
#     every extra SAN host) plus the installed cert paths;
#   · settings localNode.* — written by backend/install.sh when the co-located
#     node was provisioned; used when the env file is missing or truncated.
node_hosts = []
node_wildcards = []
node_cert = Path("/etc/autoscript/tls/fullchain.pem")
node_key = Path("/etc/autoscript/tls/privkey.pem")

def add_node_host(raw):
    h = (raw or "").strip().strip('"').strip("'").lower()
    h = h.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0]
    if not h:
        return
    if h.startswith("*."):
        root = h[2:]
        if root and root not in node_wildcards:
            node_wildcards.append(root)
        return
    add(h)
    if h not in node_hosts:
        node_hosts.append(h)

try:
    env = {}
    for line in Path("/etc/default/autoscript-node").read_text().splitlines():
        k, _, v = line.partition("=")
        env[k.strip()] = v.strip().strip('"').strip("'")
    for key in ("VPN_HOST", "VPN_DOMAIN"):
        add_node_host(env.get(key, ""))
    # Extra per-protocol / per-transport hostnames the node ordered as SANs on
    # the same certificate. Leaving them out of the map is what made those
    # hostnames fall back to the panel cert while a valid node cert existed.
    for item in str(env.get("SAN_DOMAINS", "") or "").replace(",", " ").replace(";", " ").split():
        add_node_host(item)
    if env.get("FULLCHAIN"):
        node_cert = Path(env["FULLCHAIN"])
    if env.get("CERTKEY"):
        node_key = Path(env["CERTKEY"])
except Exception:
    pass

for key in ("localNode.vpnDomain", "localNode.domain", "localNode.rootDomain", "localNode.wildcardDomain"):
    add_node_host(kv(key, ""))

def node_serves(host):
    """True when the co-located node's certificate covers this hostname."""
    if host in node_hosts:
        return True
    for root in node_wildcards:
        # A wildcard cert covers exactly one label below its root.
        if host.endswith("." + root) and "." not in host[: -(len(root) + 1)]:
            return True
    return False





for proto in ("ssh", "vmess", "vless", "trojan"):
    add(kv(f"hosts.{proto}", ""))

for tp in ("tcp", "ws", "xhttp", "httpupgrade", "grpc"):
    add(kv(f"hosts.{tp}", ""))
    add(kv(f"hosts.{tp}.tls", ""))
    add(kv(f"hosts.{tp}.ntls", ""))
    raw = kv(f"hosts.{tp}.cdn", "")
    if raw:
        try:
            for item in json.loads(raw):
                if isinstance(item, dict):
                    add(item.get("host", ""))
        except Exception:
            pass

# CDN entries are reference-only for building client sub-links; they are
# NOT provisioned into nginx (no server_name, no cert map). Skipping the
# `cdns` table keeps nginx focused on origins we actually terminate TLS for.


cert_root = Path("/etc/autoscript/certs/hosts")
cert_map = []
key_map = []
def _valid_pem(p: Path) -> bool:
    try:
        if not p.is_file() or p.stat().st_size < 100:
            return False
        with p.open("rb") as f:
            head = f.read(64)
        return b"-----BEGIN" in head
    except Exception:
        return False
for host in hosts:
    fullchain = cert_root / host / "fullchain.pem"
    privkey = cert_root / host / "privkey.pem"
    if _valid_pem(fullchain) and _valid_pem(privkey):
        cert_map.append(f"    {host} {fullchain};")
        key_map.append(f"    {host} {privkey};")
        continue
    # The co-located node issues its OWN certificate for the VPN domain (and any
    # extra SAN hosts) the admin entered at install time, and stores it at the
    # paths recorded in /etc/default/autoscript-node. Without this branch those
    # hostnames silently fell back to the panel certificate, so clients
    # connecting to the local node over TLS hit a name mismatch.
    if node_serves(host):
        if _valid_pem(node_cert) and _valid_pem(node_key):
            cert_map.append(f"    {host} {node_cert};")
            key_map.append(f"    {host} {node_key};")


def listens(ports, ssl):
    lines = []
    for i, p in enumerate(ports):
        # Mark only the IPv4 listener as default_server. On some nginx builds
        # an IPv6 wildcard listener without ipv6only=on also claims the IPv4
        # socket, so putting default_server on both families can fail with a
        # duplicate "0.0.0.0:<port>" default server inside this same file.
        d = " default_server" if i == 0 else ""
        # VPN TLS ports carry WS / HTTPUpgrade tunnels. Advertising HTTP/2 here
        # lets some Xray clients negotiate h2 before the WebSocket Upgrade path,
        # which causes extremely slow upload or broken handshakes. Keep these
        # listeners on HTTP/1.1; xHTTP stream-up also works over HTTP/1.1.
        # NOTE: no `ipv6only=on` here. It is a *socket* option, and nginx
        # allows it on the FIRST server block that binds a given address only
        # — the panel-web vhost also binds [::]:443, so repeating it fails the
        # whole config with `duplicate listen options for [::]:443`. ipv6only
        # is on by default since nginx 1.3.4, so dropping it changes nothing.
        suf = " ssl" if ssl else ""
        lines.append(f"    listen {p}{d}{suf};")
        lines.append(f"    listen [::]:{p}{suf};")

    return "\n".join(lines)
tls_listens = listens(tls_ports, True)
plain_listens = listens(plain_ports, False)

# ---------------------------------------------------------------------------
# Subscription links (`/sub/<token>`) are served by the panel app, NOT by the
# SSH-over-WebSocket bridge. Without an explicit location they fall into the
# `location /` catch-all below and the client receives the raw sshd banner
# ("SSH-2.0-OpenSSH_...") instead of the subscription HTML/base64 payload.
def _sub_paths():
    paths = ["/sub"]
    raw = (kv("subscription.publicPath", "/sub") or "/sub").strip()
    raw = "/" + raw.strip("/")
    if raw not in paths and re.match(r"^/[A-Za-z0-9._~/-]+$", raw):
        paths.append(raw)
    return paths


def _sub_locations(indent="    "):
    blocks = []
    for p in _sub_paths():
        blocks.append(f"""{indent}# Subscription endpoint → panel app (never the SSH bridge).
{indent}location ^~ {p}/ {{
{indent}    if ($scheme = http) {{ return 403; }}
{indent}    # /sub/ is PUBLIC and unauthenticated: one refresh loop, crawler or
{indent}    # abusive client used to be enough to pin the panel's worker threads
{indent}    # and the SSR renderer until the whole box stopped responding.
{indent}    # 5r/s per IP with a small burst is generous for a real user (page +
{indent}    # its polls) and hard-stops floods at the edge, before any app code.
{indent}    limit_req  zone=sub_public burst=20 nodelay;
{indent}    limit_conn sub_public_conn 12;
{indent}    limit_req_status 429;
{indent}    limit_conn_status 429;
{indent}    proxy_pass http://grvpn_panel_web/sub/;
{indent}    proxy_http_version 1.1;
{indent}    proxy_set_header Host $host;
{indent}    proxy_set_header X-Real-IP $remote_addr;
{indent}    proxy_set_header X-Forwarded-For $remote_addr;
{indent}    proxy_set_header X-Forwarded-Proto $scheme;
{indent}    proxy_set_header X-Forwarded-Host $host;
{indent}    proxy_set_header Connection "";
{indent}    proxy_buffering on;
{indent}    proxy_read_timeout 120s;
{indent}    proxy_send_timeout 120s;
{indent}    proxy_connect_timeout 10s;
{indent}    proxy_hide_header Cache-Control;
{indent}    add_header Cache-Control "no-store" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
{indent}    add_header X-GRVPN-Edge "subscription" always;
{indent}}}""")
    return "\n\n".join(blocks)


tpl = Path(install_root, "backend/nginx/panel.conf.tpl").read_text()
rendered = (tpl
    .replace("__SERVER_NAMES__", " ".join(hosts) or domain)
    .replace("__SERVER_NAMES_REDIRECT__", domain)
    .replace("__ROOT__", install_root)
    .replace("__CERT__", "/etc/autoscript/certs")
    .replace("__TLS_LISTENS__", tls_listens)
    .replace("__PLAIN_LISTENS__", plain_listens)
    .replace("__SUB_LOCATIONS__", _sub_locations())
    .replace("__HOST_CERT_MAP__", "\n".join(cert_map))
    .replace("__HOST_KEY_MAP__", "\n".join(key_map)))


Path("/etc/nginx/sites-available/autoscript-panel.conf").write_text(rendered)
print(f"apply_settings: domain={domain} hosts={' '.join(hosts)} tls={','.join(map(str, tls_ports))} plain={','.join(map(str, plain_ports))}")
# ---------------------------------------------------------------------------
# Panel web vhost: single direct hostname, always uncached. No CDN host.
web_out = Path("/etc/nginx/sites-available/autoscript-panel-web.conf")
direct_domain = (kv("panel.directDomain", "") or domain).strip().lower()
panel_port = (kv("panel.port", "") or os.environ.get("PANEL_PORT", "")).strip()

def _cert_pair(host):
    hc, hk = cert_root / host / "fullchain.pem", cert_root / host / "privkey.pem"
    if _valid_pem(hc) and _valid_pem(hk):
        return hc, hk
    return Path("/etc/autoscript/certs/fullchain.pem"), Path("/etc/autoscript/certs/privkey.pem")

def _proxy(indent="        ", upstream_path="", host_hdr="$host", keepalive=False):
    # Plain HTTP to loopback: uvicorn no longer terminates TLS (nginx does).
    #
    # $connection_keepalive resolves to "upgrade" only for real websocket
    # requests and to "" (empty) for every normal HTTP request, so ordinary
    # API / server-function calls reuse the `grvpn_panel_web` keepalive pool
    # instead of being sent with `Connection: close` (which forced a fresh
    # TCP connect + teardown per request — the main latency regression).
    conn = '""' if keepalive else "$connection_keepalive"
    upgrade = "" if keepalive else "\nproxy_set_header Upgrade $http_upgrade;"
    body = f"""proxy_pass http://grvpn_panel_web{upstream_path};
proxy_http_version 1.1;
proxy_set_header Host {host_hdr};
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header X-Forwarded-Host $host;{upgrade}
proxy_set_header Connection {conn};
proxy_read_timeout 300s;
proxy_send_timeout 300s;
proxy_connect_timeout 10s;"""
    return "\n".join(indent + line for line in body.splitlines())


def _nginx_ver():
    raw = (os.environ.get("NGINX_VER") or "").strip()
    parts = []
    for chunk in raw.split(".")[:3]:
        try:
            parts.append(int(chunk))
        except Exception:
            break
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)

# nginx >= 1.25.1 wants `http2 on;`; older builds only understand the
# `listen ... http2` parameter and hard-fail on the standalone directive.
_NEW_HTTP2 = _nginx_ver() >= (1, 25, 1)


def _listen_block():
    # No `ipv6only=on`: the VPN vhost binds the same [::]:443 socket, and nginx
    # only accepts socket options on the first block that binds an address.
    if _NEW_HTTP2:
        return "    listen 443 ssl;\n    listen [::]:443 ssl;\n    http2 on;"
    return "    listen 443 ssl http2;\n    listen [::]:443 ssl http2;"



def _head(host, label, session_id):
    fc, pk = _cert_pair(host)
    return f"""server {{
{_listen_block()}
    server_name {host};


    ssl_certificate     {fc};
    ssl_certificate_key {pk};
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_cache   shared:{session_id}:10m;
    ssl_session_timeout 1d;

    client_max_body_size 64m;
    gzip on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 512;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml application/manifest+json;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-GRVPN-Edge "{label}" always;"""

TAIL = """
    access_log /var/log/nginx/autoscript-panel-access.log;
    error_log  /var/log/nginx/autoscript-panel-error.log;
}"""

def _direct_server(host):
    # Immutable build output and static assets may be cached; everything else
    # (API, auth, server functions, subscription links) stays uncached.
    # The panel UI is mounted ONLY under /dash — `/` on this hostname belongs
    # to the SSH-over-WebSocket bridge, exactly like every VPN vhost, so an
    # injector payload hitting the root path is never answered by the panel.
    return _head(host, "direct", "SSLPANELDIRECT") + f"""

    location ~* ^/_build/ {{
{_proxy(keepalive=True)}
        add_header Cache-Control "public, max-age=31536000, immutable" always;
    }}

    # Match actual files below /assets/. The old expression matched only the
    # literal `/assets` path and let every hashed script fall through.
    location ^~ /assets/ {{
{_proxy(keepalive=True)}
        add_header Cache-Control "public, max-age=31536000, immutable" always;
    }}

    location ~* ^/(icon-.*\\.png|favicon\\.ico|favicon\\.png|manifest\\.webmanifest|sw\\.js)$ {{
{_proxy(keepalive=True)}
        add_header Cache-Control "public, max-age=300, must-revalidate" always;
    }}

    # Absolute /api/... calls from the /dash document. Without this location
    # they hit the SSH-bridge catch-all, which answers 200 and never returns a
    # body — sign-in hung with "no response".
    location ^~ /api/ {{
{_proxy(upstream_path="/api/")}
        add_header Cache-Control "no-store" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }}

    location = /dash {{ return 301 $scheme://$host/dash/; }}

    location ^~ /dash/assets/ {{
{_proxy(keepalive=True, upstream_path="/assets/")}
        proxy_set_header X-Forwarded-Prefix /dash;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
    }}

    location /dash/ {{
{_proxy(upstream_path="/")}
        proxy_set_header X-Forwarded-Prefix /dash;
        add_header Cache-Control "no-store" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }}

{_sub_locations()}

    # Root and everything else on this hostname → SSH-over-WebSocket bridge.

    location / {{
        proxy_pass         http://127.0.0.1:10000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host       $host;
        proxy_set_header   X-Real-IP  $grvpn_panel_client_ip;
        proxy_buffering    off;
        proxy_request_buffering off;
        proxy_read_timeout 7d;
        proxy_send_timeout 7d;
    }}
{TAIL}"""


# The primary panel vhost already contains the direct domain in `hosts`, owns
# the same :443 socket and provides /dash, /api, /sub and the SSH fallback.
# Rendering a second server block for that identical hostname produces nginx's
# "conflicting server name" warning and makes routing depend on include order.
# Keep support for a genuinely separate direct-only hostname, but never emit a
# duplicate vhost for a name the primary listener already serves.
if panel_port.isdigit() and direct_domain and direct_domain not in hosts:
    wtpl = Path(install_root, "backend/nginx/panel-web.conf.tpl").read_text()
    web = (wtpl
        .replace("__PANEL_PORT__", panel_port)
        .replace("__DIRECT_SERVER__", _direct_server(direct_domain)))
    web_out.write_text(web)
    print(f"apply_settings: panel-web direct={direct_domain} port={panel_port}")
elif web_out.exists():
    web_out.unlink()

PY

rm -rf /var/cache/nginx/grvpn-panel 2>/dev/null || true

# `$connection_upgrade` / `$connection_keepalive` are referenced by the panel
# vhosts; define them once. Rewritten unconditionally so existing installs pick
# up `$connection_keepalive` (empty Connection header for non-websocket
# requests => the grvpn_panel_web keepalive pool is actually used).
cat >/etc/nginx/conf.d/grvpn-upgrade-map.conf <<'EOF'
# Managed by apply_settings.sh — do not edit.
map $http_upgrade $connection_upgrade  { default upgrade; "" close; }
map $http_upgrade $connection_keepalive { default upgrade; "" ""; }
EOF

  # Simple customer address: the first address a CDN reports (its client header,
  # else the first X-Forwarded-For hop), else the connecting address. Works with
  # any CDN, no lists. (2.47.0's CDN-trust files are removed.)
  rm -f /etc/nginx/conf.d/grvpn-cdn-trust.conf; rm -rf /etc/nginx/grvpn-cdn-trust

# ---------------------------------------------------------------------------
# Shared http-context include: Cloudflare real-IP restoration + the panel
# upstream. These MUST exist exactly once. Previously both the VPN vhost and
# the panel-web vhost carried the same `real_ip_header` line, which nginx
# rejects with `"real_ip_header" directive is duplicate`.
_PANEL_PORT="$(sqlite3 "$DB" "SELECT value FROM settings WHERE key='panel.port'" 2>/dev/null || true)"
[ -n "${_PANEL_PORT:-}" ] || _PANEL_PORT="${PANEL_PORT:-}"
{
  echo "# Managed by apply_settings.sh — do not edit."
  if [ -n "${_PANEL_PORT:-}" ]; then
    # keepalive 32 (was 64): idle upstream sockets are held PER WORKER and each
    # one occupies a worker_connections slot. With `worker_processes auto` on a
    # 4-core box, 64 here meant up to 256 permanently pinned slots for a panel
    # that only ever sees a handful of concurrent requests. 300s idle timeout
    # (was 300s) is also longer than uvicorn's own keep-alive (5s), which left
    # half-open sockets counted by nginx but already gone upstream — the exact
    # shape of a "connection leak". 60s stays comfortably below any proxy hop.
    echo "upstream grvpn_panel_web { server 127.0.0.1:${_PANEL_PORT}; keepalive 32; keepalive_requests 10000; keepalive_timeout 60s; }"
  fi

  for cidr in 173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 \
              141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 \
              197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 \
              104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 \
              2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 \
              2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32; do
    echo "set_real_ip_from $cidr;"
  done
  echo "real_ip_header CF-Connecting-IP;"
  echo "real_ip_recursive on;"
  # VPN locations forward this customer address; admin locations keep $remote_addr.
  echo "map \"\$http_cf_connecting_ip|\$http_ali_cdn_real_ip|\$http_true_client_ip|\$http_fastly_client_ip|\$http_x_forwarded_for\" \$grvpn_panel_client_ip {"
  echo "    default \$remote_addr;"
  echo "    \"~^\\s*(?<gpc1>[0-9A-Fa-f:.]+)\\s*\\|\" \$gpc1;"
  echo "    \"~^[^|]*\\|\\s*(?<gpc2>[0-9A-Fa-f:.]+)\\s*\\|\" \$gpc2;"
  echo "    \"~^[^|]*\\|[^|]*\\|\\s*(?<gpc3>[0-9A-Fa-f:.]+)\\s*\\|\" \$gpc3;"
  echo "    \"~^[^|]*\\|[^|]*\\|[^|]*\\|\\s*(?<gpc4>[0-9A-Fa-f:.]+)\\s*\\|\" \$gpc4;"
  echo "    \"~^[^|]*\\|[^|]*\\|[^|]*\\|[^|]*\\|\\s*(?<gpc5>[0-9A-Fa-f:.]+)\" \$gpc5;"
  echo "}"
  # Rate/conn zones for the PUBLIC subscription surface. Defined here (http
  # context, exactly once) because /sub/ locations are rendered into more than
  # one vhost and duplicate limit_req_zone directives make nginx refuse to
  # start. Keyed on the real client IP (after the Cloudflare restore above).
  echo "limit_req_zone \$binary_remote_addr zone=sub_public:10m rate=5r/s;"
  echo "limit_conn_zone \$binary_remote_addr zone=sub_public_conn:10m;"
} >/etc/nginx/conf.d/grvpn-realip.conf

# Self-heal older installs and third-party snippets: strip http-context real-IP
# declarations from every loaded config except our canonical shared include.
# nginx inherits these directives, so even one stale vhost declaration makes
# `real_ip_header` duplicate and prevents nginx from starting.
_REALIP_CONF="$(readlink -f /etc/nginx/conf.d/grvpn-realip.conf)"
for f in /etc/nginx/sites-available/* /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -f "$f" ] || continue
  [ "$(readlink -f "$f")" = "$_REALIP_CONF" ] && continue
  if grep -qE '^[[:space:]]*(set_real_ip_from|real_ip_header|real_ip_recursive)[[:space:]]' "$f" 2>/dev/null; then
    sed -i -E '/^[[:space:]]*(set_real_ip_from|real_ip_header|real_ip_recursive)[[:space:]]/d' "$f"
    echo "apply_settings: removed duplicate real-IP directives from $f"
  fi
done

# The panel upstream also belongs only in the shared include. Limit this
# migration to our generated vhosts so unrelated upstreams remain untouched.
for f in /etc/nginx/sites-available/autoscript-panel.conf \
         /etc/nginx/sites-available/autoscript-panel-web.conf; do
  [ -f "$f" ] || continue
  sed -i -E '/^[[:space:]]*upstream grvpn_panel_web[[:space:]]/d' "$f"
done

if [ -f /etc/nginx/sites-available/autoscript-panel-web.conf ]; then
  ln -sf /etc/nginx/sites-available/autoscript-panel-web.conf /etc/nginx/sites-enabled/autoscript-panel-web.conf
else
  rm -f /etc/nginx/sites-enabled/autoscript-panel-web.conf
fi


ln -sf "$OUT" /etc/nginx/sites-enabled/autoscript-panel.conf

# Distro stock vhost also claims `default_server` on :80, which makes nginx -t
# fail with "a duplicate default server for 0.0.0.0:80". Our vhost is the
# default now, so retire Debian/Ubuntu's placeholder.
for stale in /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf; do
  [ -e "$stale" ] && rm -f "$stale" && echo "apply_settings: removed conflicting $stale"
done

# Any other vhost (e.g. the node agent's /etc/nginx/conf.d/grvpn-node.conf when
# panel + node share one box) may also claim `default_server`. Keep those
# vhosts working, but drop the duplicate default marker so `nginx -t` passes.
for other in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -e "$other" ] || continue
  case "$(readlink -f "$other")" in
    "$(readlink -f "$OUT")") continue ;;
  esac
  if grep -q 'default_server' "$other" 2>/dev/null; then
    sed -i -E 's/([[:space:]])default_server([;[:space:]])/\1\2/g; s/[[:space:]]+default_server;/;/g' "$other"
    echo "apply_settings: removed duplicate default_server from $other"
  fi
done



# Ensure the nginx worker (www-data) can lazy-load per-host certs referenced
# by variable-based ssl_certificate. Without this, existing 600/root cert
# files trigger "tls: internal error" on handshake.
if [ -d /etc/autoscript/certs ]; then
  chgrp -R www-data /etc/autoscript/certs 2>/dev/null || true
  find /etc/autoscript/certs -type d -exec chmod 755 {} + 2>/dev/null || true
  find /etc/autoscript/certs -type f -name '*.pem' -exec chmod 644 {} + 2>/dev/null || true
  find /etc/autoscript/certs -type f -name 'privkey.pem' -exec chmod 640 {} + 2>/dev/null || true
fi


# --- http2 self-heal -------------------------------------------------------
# Any vhost on this box (ours, an older rendering of ours, or the node agent's)
# may carry the nginx >= 1.25.1 syntax `http2 on;` while this box runs an older
# nginx, which hard-fails with `unknown directive "http2"` and leaves nginx
# down. Rewrite every enabled vhost to the form this nginx understands, then
# test again. Idempotent and safe on both nginx generations.
_http2_downgrade() {
  local changed=0 f
  for f in /etc/nginx/sites-enabled/* /etc/nginx/sites-available/* /etc/nginx/conf.d/*.conf; do
    [ -f "$(readlink -f "$f" 2>/dev/null || echo "$f")" ] || continue
    if grep -qE '^[[:space:]]*http2[[:space:]]+(on|off);' "$f" 2>/dev/null; then
      # drop the standalone directive and put http2 back on the listen lines
      sed -i -E '/^[[:space:]]*http2[[:space:]]+(on|off);[[:space:]]*$/d' "$f"
      sed -i -E 's/^([[:space:]]*listen[^;]*[[:space:]]ssl)([[:space:]]|;)/\1 http2\2/' "$f"
      sed -i -E 's/ http2 http2/ http2/g' "$f"
      changed=1
      echo "apply_settings: downgraded http2 syntax in $f (nginx ${NGINX_VER:-unknown})"
    fi
  done
  return $((1 - changed))
}

# --- duplicate listen options self-heal ------------------------------------
# `ipv6only=on` (and `reuseport`) are socket options: nginx only accepts them
# on the first server block that binds a given address, so an older rendering
# that put them on every vhost fails with
#   [emerg] duplicate listen options for [::]:443
# Strip them everywhere; ipv6only is on by default anyway.
_dedupe_listen_options() {
  local changed=0 f
  for f in /etc/nginx/sites-enabled/* /etc/nginx/sites-available/* /etc/nginx/conf.d/*.conf; do
    [ -f "$(readlink -f "$f" 2>/dev/null || echo "$f")" ] || continue
    if grep -qE '^[[:space:]]*listen[^;]*(ipv6only=(on|off)|reuseport)' "$f" 2>/dev/null; then
      sed -i -E '/^[[:space:]]*listen/ s/[[:space:]]+ipv6only=(on|off)//g; /^[[:space:]]*listen/ s/[[:space:]]+reuseport//g' "$f"
      changed=1
      echo "apply_settings: removed duplicate listen socket options in $f"
    fi
  done
  return $((1 - changed))
}

# --- worker capacity -------------------------------------------------------
# The distro default `events { worker_connections 768; }` is far too small for
# a box that holds 7-day-timeout VPN transports plus upstream keepalive pools:
# nginx then logs "768 worker_connections are not enough while connecting to
# upstream" and the panel answers with an empty reply. A panel sharing the VPS
# with long-lived VPN transports needs more than the former 4096 default: once
# that pool is full, nginx waits for a connection to close and every fast panel
# API appears to take 1–3 minutes. Raise it (idempotent,
# self-testing, rolls back on failure) BEFORE we validate/reload below.
for _tn in \
  "$(dirname "${BASH_SOURCE[0]}")/../../scripts/tune-nginx.sh" \
  "${INSTALL_ROOT}/scripts/tune-nginx.sh" \
  /opt/autoscript/scripts/tune-nginx.sh
do
  if [ -f "$_tn" ]; then
    bash "$_tn" "${NGINX_WORKER_CONNECTIONS:-16384}" || true
    break
  fi
done

if ! nginx -t 2>/tmp/grvpn-nginx-test.log; then
  if grep -q 'unknown directive "http2"' /tmp/grvpn-nginx-test.log; then
    _http2_downgrade || true
  fi
  if grep -q 'duplicate listen options' /tmp/grvpn-nginx-test.log; then
    _dedupe_listen_options || true
  fi
  cat /tmp/grvpn-nginx-test.log
  nginx -t
fi
# Reload keeps live VPN/WS connections; only fall back to a restart when nginx
# is not currently running.
if systemctl is-active --quiet nginx; then
  systemctl reload nginx
else
  systemctl restart nginx
fi


if command -v xray >/dev/null 2>&1 && xray -test -config /usr/local/etc/xray/config.json >/dev/null 2>&1; then
  systemctl restart xray 2>/dev/null || true
fi

# --- xHTTP / WS path audit -------------------------------------------------
# The panel hands clients a fixed path table (src/lib/connection-profiles.ts)
# and this box is supposed to have an nginx location for every one of them.
# A rendered config that drifted (stale after a domain/CDN change, an old
# rendering that predates a mode) only shows up as a client-side handshake
# failure - "unexpected response version. Expecting 0 but actually 111", i.e.
# an HTML error page fed to an xHTTP client. Catch it here, at apply time.
# Non-fatal: a protocol that is not installed on this box must not fail apply.
for _vxp in \
  "$(dirname "${BASH_SOURCE[0]}")/../../scripts/verify-xhttp-paths.sh" \
  /opt/autoscript/scripts/verify-xhttp-paths.sh \
  /opt/autoscript-node/scripts/verify-xhttp-paths.sh
do
  if [ -f "$_vxp" ]; then
    echo "apply_settings: auditing client paths ..."
    bash "$_vxp" || true
    break
  fi
done
