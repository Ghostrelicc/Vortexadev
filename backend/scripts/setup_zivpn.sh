#!/usr/bin/env bash
# ============================================================================
# grvpn — ZIVPN UDP hysteria-style tunnel (production build)
#
# Fixes for "Failed to initialize client [no recent network activity]":
#   - Larger kernel UDP buffers (default 208 KB drops packets on any load).
#   - NAT REDIRECT of the entire 6000-19999 UDP hop range → :5667 for both
#     iptables and nftables (injector clients dial random UDP ports).
#   - Persist across reboots on iptables-persistent AND nftables.
#   - Open firewall on ufw / firewalld / iptables / nftables (v4 and v6).
#   - Extended conntrack UDP timeouts so long-lived tunnels don't get
#     dropped mid-session.
# ============================================================================
set -euo pipefail
DOMAIN="${1:-}"
DOMAIN="${DOMAIN,,}"
umask 077
LISTEN_PORT="${ZIVPN_PORT:-5667}"
HOP_RANGE="${ZIVPN_HOP_RANGE:-6000:19999}"
STATE_DIR="/etc/grvpn"
CONF_DIR="/etc/zivpn"
BIN="/usr/local/bin/zivpn"
LOG="/var/log/grvpn/tunnels-zivpn.log"
mkdir -p "$STATE_DIR" "$CONF_DIR" "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1
echo "[$(date -Is)] setup_zivpn domain=${DOMAIN:-<self>} listen=${LISTEN_PORT} hop=${HOP_RANGE}"

CERT_FILE="$CONF_DIR/server.crt"
KEY_FILE="$CONF_DIR/server.key"
if [[ -n "$DOMAIN" ]]; then
  if [[ ! "$DOMAIN" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9]$ || "$DOMAIN" != *.* || "${#DOMAIN}" -gt 253 ]]; then
    echo "Invalid ZiVPN DNS hostname."
    exit 2
  fi
  CERT_FILE=""
  for cert_dir in "/etc/autoscript/certs/hosts/$DOMAIN" /etc/autoscript/certs /etc/autoscript/tls; do
    cert="$cert_dir/fullchain.pem"
    key="$cert_dir/privkey.pem"
    if [[ -s "$cert" && -s "$key" ]] &&
       openssl verify -verify_hostname "$DOMAIN" -untrusted "$cert" "$cert" >/dev/null 2>&1 &&
       cert_public="$(openssl x509 -in "$cert" -noout -pubkey)" &&
       key_public="$(openssl pkey -in "$key" -pubout 2>/dev/null)" &&
       [[ -n "$cert_public" && "$cert_public" == "$key_public" ]]; then
      CERT_FILE="$cert"
      KEY_FILE="$key"
      break
    fi
  done
  if [[ -z "$CERT_FILE" ]]; then
    echo "No valid local certificate covers $DOMAIN. Issue its certificate in Hosts first."
    exit 6
  fi
fi

# ---------------------------------------------------------------------------
# 1) Install zivpn binary.
# ---------------------------------------------------------------------------
if [[ ! -x "$BIN" ]]; then
  ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"
  case "$ARCH" in
    amd64|x86_64) ASSET="udp-zivpn-linux-amd64" ;;
    arm64|aarch64) ASSET="udp-zivpn-linux-arm64" ;;
    armv7l|armhf|arm) ASSET="udp-zivpn-linux-arm" ;;
    *) echo "unsupported arch: $ARCH"; exit 3 ;;
  esac
  DOWNLOADED=0
  for URL in \
    "https://github.com/zahidbd2/udp-zivpn/releases/latest/download/${ASSET}" \
    "https://github.com/zahidbd2/udp-zivpn/releases/download/udp-zivpn_1.4.9/${ASSET}" \
    "https://github.com/zahidbd2/udp-zivpn/releases/latest/download/${ASSET#udp-}"; do
    echo "  trying: $URL"
    if curl -fsSL --retry 3 --connect-timeout 10 -o "$BIN.tmp" "$URL"; then
      mv "$BIN.tmp" "$BIN"; DOWNLOADED=1; break
    fi
    rm -f "$BIN.tmp"
  done
  [[ "$DOWNLOADED" = 1 ]] || { echo "FATAL: zivpn download failed"; exit 4; }
  chmod +x "$BIN"
fi

# ---------------------------------------------------------------------------
# 2) Self-signed TLS cert (optional — obfs works without valid SAN).
# ---------------------------------------------------------------------------
if [[ -z "$DOMAIN" && ( ! -s "$CERT_FILE" || ! -s "$KEY_FILE" ) ]]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout "$CONF_DIR/server.key" -out "$CONF_DIR/server.crt" \
    -subj "/CN=${DOMAIN:-zivpn.local}" >/dev/null 2>&1
fi


# Preserve admin-configured obfs/port across reinstalls — the state file
# (/etc/grvpn/tunnels.zivpn.json) is the source of truth written by the
# panel; config.json is a fallback for legacy installs. A reinstall must
# never reset obfs back to the default.
EXISTING_OBFS=""
if [[ -s "$STATE_DIR/tunnels.zivpn.json" ]]; then
  EO="$(python3 -c 'import json;print(json.load(open("/etc/grvpn/tunnels.zivpn.json")).get("obfs",""))' 2>/dev/null || true)"
  [[ -n "$EO" ]] && EXISTING_OBFS="$EO"
fi
if [[ -z "$EXISTING_OBFS" && -s "$CONF_DIR/config.json" ]]; then
  EO="$(python3 -c 'import json;print(json.load(open("/etc/zivpn/config.json")).get("obfs",""))' 2>/dev/null || true)"
  [[ -n "$EO" ]] && EXISTING_OBFS="$EO"
fi
[[ -z "$EXISTING_OBFS" ]] && EXISTING_OBFS="zivpn"
if [[ -s "$STATE_DIR/tunnels.zivpn.json" ]]; then
  SP="$(python3 -c 'import json;print(json.load(open("/etc/grvpn/tunnels.zivpn.json")).get("port",""))' 2>/dev/null || true)"
  [[ -n "$SP" ]] && LISTEN_PORT="$SP"
fi

AUTH_CONFIG="$(python3 - <<'PY'
import json, pathlib, secrets
p = pathlib.Path('/etc/zivpn/passwords.json')
try:
    users = [str(x).strip() for x in json.loads(p.read_text()) if str(x).strip()]
except (OSError, ValueError, TypeError):
    try:
        users = json.loads(p.with_name("config.json").read_text()).get("auth", {}).get("config", [])
    except (OSError, ValueError, AttributeError):
        users = []
users = sorted({password for password in users if isinstance(password, str) and password
                and password not in {"zi", "__grvpn_no_active_zivpn_users__"}})
if not users:
    users = ["__grvpn_disabled_" + secrets.token_hex(24)]
print(json.dumps(users if len(users) > 1 else users * 2))
PY
)"

PREVIOUS_CONFIG="$(mktemp "$CONF_DIR/.previous.XXXXXX")"
PREVIOUS_UNIT=""
if [[ -s "$CONF_DIR/config.json" ]]; then
  cp "$CONF_DIR/config.json" "$PREVIOUS_CONFIG"
fi
for unit in grvpn-zivpn.service zivpn.service; do
  if systemctl is-active --quiet "$unit"; then
    PREVIOUS_UNIT="$unit"
    break
  fi
done

restore_zivpn_on_failure() {
  local status=$?
  if [[ "$status" -ne 0 ]]; then
    if [[ -s "$PREVIOUS_CONFIG" ]]; then
      mv -f "$PREVIOUS_CONFIG" "$CONF_DIR/config.json"
    else
      rm -f "$CONF_DIR/config.json"
    fi
    if [[ "$PREVIOUS_UNIT" != grvpn-zivpn.service ]]; then
      systemctl disable --now grvpn-zivpn.service 2>/dev/null || true
    fi
    if [[ -n "$PREVIOUS_UNIT" ]]; then
      systemctl enable "$PREVIOUS_UNIT" 2>/dev/null || true
      systemctl restart "$PREVIOUS_UNIT" 2>/dev/null || true
    fi
  fi
  rm -f "$PREVIOUS_CONFIG"
}
trap restore_zivpn_on_failure EXIT

python3 - "$CONF_DIR" "$LISTEN_PORT" "$CERT_FILE" "$KEY_FILE" "$EXISTING_OBFS" "$AUTH_CONFIG" <<'PY'
import json, pathlib, sys, tempfile
directory, port, cert, key, obfs, auth = sys.argv[1:]
port = int(port)
if not 1 <= port <= 65535:
    raise ValueError("Invalid ZiVPN UDP port")
target = pathlib.Path(directory) / "config.json"
config = {"listen": f":{port}", "cert": cert, "key": key, "obfs": obfs,
          "auth": {"mode": "passwords", "config": json.loads(auth)}}
with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as handle:
    json.dump(config, handle, indent=2)
pathlib.Path(handle.name).replace(target)
PY


# ---------------------------------------------------------------------------
# 3) systemd unit.
# ---------------------------------------------------------------------------
cat >/etc/systemd/system/grvpn-zivpn.service <<EOF
[Unit]
Description=grvpn ZIVPN UDP tunnel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$BIN server -c $CONF_DIR/config.json
Restart=always
RestartSec=3
Environment=ZIVPN_LOG_LEVEL=info
LimitNOFILE=1048576
User=root
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
if systemctl is-active --quiet zivpn.service; then
  systemctl disable --now zivpn.service
fi
systemctl enable grvpn-zivpn.service
systemctl restart grvpn-zivpn.service

# ---------------------------------------------------------------------------
# 4) Kernel tuning — the biggest single fix for "no recent network activity".
# ---------------------------------------------------------------------------
SYSCTL_FILE="/etc/sysctl.d/99-grvpn-udp.conf"
cat >"$SYSCTL_FILE" <<'EOF'
# grvpn — UDP tunneling tuning for zivpn. Managed by installer.
net.core.rmem_max = 33554432
net.core.wmem_max = 33554432
net.core.rmem_default = 4194304
net.core.wmem_default = 4194304
net.core.netdev_max_backlog = 65536
net.core.somaxconn = 4096
net.core.optmem_max = 65536
net.ipv4.udp_mem = 65536 131072 262144
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.ipv4.ip_local_port_range = 10240 65535
net.netfilter.nf_conntrack_udp_timeout = 60
net.netfilter.nf_conntrack_udp_timeout_stream = 300
net.netfilter.nf_conntrack_max = 262144
EOF
sysctl -p "$SYSCTL_FILE" >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 5) UDP port hopping — REDIRECT 6000-19999 → :LISTEN_PORT (iptables + nft).
#    Injector apps (HTTP Custom, NPV Tunnel, DarkTunnel) dial an arbitrary
#    UDP port in this range per packet to defeat carrier UDP shaping.
# ---------------------------------------------------------------------------
add_iptables_redirect() {
  local T="$1"
  command -v "$T" >/dev/null 2>&1 || return 0
  # Strip duplicate redirects from previous runs, then add fresh.
  while "$T" -t nat -C PREROUTING -p udp --dport "${HOP_RANGE}" -j REDIRECT --to-ports "${LISTEN_PORT}" 2>/dev/null; do
    "$T" -t nat -D PREROUTING -p udp --dport "${HOP_RANGE}" -j REDIRECT --to-ports "${LISTEN_PORT}" || break
  done
  "$T" -t nat -A PREROUTING -p udp --dport "${HOP_RANGE}" -j REDIRECT --to-ports "${LISTEN_PORT}" || true
  # Also open the range in INPUT so raw connect (some clients hit the
  # public IP without port hopping) still reaches the daemon.
  "$T" -C INPUT -p udp --dport "${HOP_RANGE}" -j ACCEPT 2>/dev/null || \
    "$T" -I INPUT 1 -p udp --dport "${HOP_RANGE}" -j ACCEPT || true
  "$T" -C INPUT -p udp --dport "${LISTEN_PORT}" -j ACCEPT 2>/dev/null || \
    "$T" -I INPUT 1 -p udp --dport "${LISTEN_PORT}" -j ACCEPT || true
}
add_iptables_redirect iptables
add_iptables_redirect ip6tables

# nftables fallback / addition — many modern distros ship pure nft.
if command -v nft >/dev/null 2>&1; then
  nft list table inet grvpn >/dev/null 2>&1 || nft add table inet grvpn 2>/dev/null || true
  nft list chain inet grvpn prerouting >/dev/null 2>&1 || \
    nft 'add chain inet grvpn prerouting { type nat hook prerouting priority dstnat; }' 2>/dev/null || true
  nft list chain inet grvpn input >/dev/null 2>&1 || \
    nft 'add chain inet grvpn input { type filter hook input priority 0; }' 2>/dev/null || true
  HOP_NFT="${HOP_RANGE/:/-}"
  nft add rule inet grvpn prerouting udp dport "${HOP_NFT}" redirect to :"${LISTEN_PORT}" 2>/dev/null || true
  nft add rule inet grvpn input udp dport "${HOP_NFT}" accept 2>/dev/null || true
  nft add rule inet grvpn input udp dport "${LISTEN_PORT}" accept 2>/dev/null || true
  mkdir -p /etc/nftables.d
  nft list table inet grvpn >/etc/nftables.d/grvpn.nft 2>/dev/null || true
fi

# Persist.
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
elif command -v iptables-save >/dev/null 2>&1; then
  mkdir -p /etc/iptables
  iptables-save  >/etc/iptables/rules.v4 2>/dev/null || true
  ip6tables-save >/etc/iptables/rules.v6 2>/dev/null || true
fi

# ufw / firewalld.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi 'active'; then
  ufw allow "${LISTEN_PORT}/udp" >/dev/null 2>&1 || true
  ufw allow "${HOP_RANGE%:*}:${HOP_RANGE#*:}/udp" >/dev/null 2>&1 || true
fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port="${LISTEN_PORT}/udp" >/dev/null 2>&1 || true
  firewall-cmd --permanent --add-port="${HOP_RANGE/:/-}/udp" >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
fi

# ---------------------------------------------------------------------------
# 6) State file + verify.
# ---------------------------------------------------------------------------
for attempt in {1..10}; do
  if ss -Hlunp "sport = :$LISTEN_PORT" | grep -Fq '"zivpn"'; then break; fi
  sleep 1
done
if ! ss -Hlunp "sport = :$LISTEN_PORT" | grep -Fq '"zivpn"'; then
  echo "ZiVPN failed to bind UDP :$LISTEN_PORT."
  exit 7
fi

SNI_VAL="${DOMAIN:-zivpn.local}"
cat >"$STATE_DIR/tunnels.zivpn.json" <<EOF
{
  "enabled": true,
  "port": ${LISTEN_PORT},
  "obfs": "${EXISTING_OBFS}",
  "domain": "${DOMAIN:-}",
  "sni": "${SNI_VAL}",
  "authMode": "per-user",
  "hopRange": "${HOP_RANGE}"
}
EOF
echo "ZIVPN ready on UDP :${LISTEN_PORT} (hop range ${HOP_RANGE} → :${LISTEN_PORT}). Run diagnose_udp.sh for a full health check."
