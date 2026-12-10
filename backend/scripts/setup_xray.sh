#!/usr/bin/env bash
# Install and configure xray-core with three inbounds (VMess/VLESS/Trojan)
# behind Nginx on 127.0.0.1. Nginx handles TLS on the Cloudflare ports and
# routes the real-looking front paths (/assets, /stream, /media, ...) straight
# to the local ports below — xray listens on those exact paths, no rewrites.
set -euo pipefail

XRAY_CFG_DIR="/usr/local/etc/xray"
XRAY_CFG="${XRAY_CFG_DIR}/config.json"
LOG_DIR="/var/log/xray"

xray_test() {
  xray run -test -config "$XRAY_CFG" >/dev/null 2>&1 || xray -test -config "$XRAY_CFG" >/dev/null 2>&1
}

# 1) Install xray-core. Pass XRAY_VERSION=v1.8.24 (or "latest") to pin/downgrade.
XRAY_VERSION="${XRAY_VERSION:-}"
install_xray_fallback() {
  local arch asset tmp ver rel
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) asset="Xray-linux-64.zip" ;;
    aarch64|arm64) asset="Xray-linux-arm64-v8a.zip" ;;
    armv7l|armv7*) asset="Xray-linux-arm32-v7a.zip" ;;
    *) echo "[xray] unsupported CPU arch: $arch" >&2; return 1 ;;
  esac
  ver="${1:-latest}"
  if [[ "$ver" == "latest" || -z "$ver" ]]; then
    rel="latest/download"
  else
    rel="download/${ver}"
  fi
  tmp="$(mktemp -d)"
  curl -fL "https://github.com/XTLS/Xray-core/releases/${rel}/${asset}" -o "$tmp/xray.zip"
  unzip -qo "$tmp/xray.zip" -d "$tmp/xray"
  install -m 755 "$tmp/xray/xray" /usr/local/bin/xray
  mkdir -p /usr/local/share/xray
  [[ -f "$tmp/xray/geoip.dat" ]] && install -m 644 "$tmp/xray/geoip.dat" /usr/local/share/xray/geoip.dat
  [[ -f "$tmp/xray/geosite.dat" ]] && install -m 644 "$tmp/xray/geosite.dat" /usr/local/share/xray/geosite.dat
  rm -rf "$tmp"
}

if [[ -n "$XRAY_VERSION" ]]; then
  echo "[xray] installing xray-core ${XRAY_VERSION}"
  install_xray_fallback "$XRAY_VERSION"
elif ! command -v xray >/dev/null 2>&1; then
  echo "[xray] installing xray-core (latest)"
  if ! bash -c "$(curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install; then
    echo "[xray] official installer failed, trying direct release fallback"
    install_xray_fallback "latest"
  fi
fi


cat >/etc/systemd/system/xray.service <<'EOF'
[Unit]
Description=Xray Service
Documentation=https://github.com/xtls
After=network.target nss-lookup.target

[Service]
User=root
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ExecStart=/usr/local/bin/xray run -config /usr/local/etc/xray/config.json
Restart=on-failure
RestartPreventExitStatus=23
LimitNPROC=10000
LimitNOFILE=1000000

[Install]
WantedBy=multi-user.target
EOF

# The official installer may leave a hardening drop-in that changes the runtime
# user. That can block our managed log/config paths after upgrades, so normalize
# to this script's known-good unit each time repair/update runs.
rm -rf /etc/systemd/system/xray.service.d
# A masked unit makes systemd answer "xray.service could not be found" no
# matter how often we rewrite the file.
systemctl unmask xray >/dev/null 2>&1 || true
systemctl daemon-reload

mkdir -p "$XRAY_CFG_DIR" "$LOG_DIR"
touch "$LOG_DIR/access.log" "$LOG_DIR/error.log"
chown -R root:root "$XRAY_CFG_DIR" "$LOG_DIR"
chmod 755 "$XRAY_CFG_DIR" "$LOG_DIR"
chmod 644 "$LOG_DIR/access.log" "$LOG_DIR/error.log"

# 2) Always normalize the config so upgrades repair old/broken templates while
# keeping existing VMess/VLESS/Trojan users.
python3 - "$XRAY_CFG" <<'PY'
import json, sys
from pathlib import Path

cfg_path = Path(sys.argv[1])
old = {}
if cfg_path.exists() and cfg_path.stat().st_size:
    try:
        old = json.loads(cfg_path.read_text())
    except Exception:
        old = {}

def clients(*tags):
    """Return the client list from the first inbound tag that had users,
    so clients survive upgrades between transports."""
    for tag in tags:
        for inbound in old.get("inbounds", []):
            if inbound.get("tag") == tag:
                users = inbound.get("settings", {}).get("clients", []) or []
                if users:
                    return users
    return []

def ws_inbound(tag, port, proto, path, extra=None):
    settings = {"clients": clients(tag, f"{proto}-ws", f"{proto}-xh", f"{proto}-hu")}
    if proto == "vless":
        settings["decryption"] = "none"
    if extra:
        settings.update(extra)
    return {
        "tag": tag, "listen": "127.0.0.1", "port": port, "protocol": proto,
        "settings": settings,
        "streamSettings": {"network": "ws", "security": "none", "wsSettings": {"path": path},
            "sockopt": {"tcpFastOpen": True, "tcpNoDelay": True,
                        "tcpcongestion": "bbr", "tcpKeepAliveInterval": 15,
                        "trustedXForwardedFor": ["X-GRVPN-Proxy"]}},
        # Loopback traffic from nginx — sniffing adds latency and gives
        # nothing here, so keep it off. Real routing decisions happen at
        # the outbound anyway.
        "sniffing": {"enabled": False},
    }

def xh_inbound(tag, port, proto, path, mode="stream-up"):
    settings = {"clients": clients(tag, f"{proto}-ws", f"{proto}-xh", f"{proto}-hu")}
    if proto == "vless":
        settings["decryption"] = "none"
    return {
        "tag": tag, "listen": "127.0.0.1", "port": port, "protocol": proto,
        "settings": settings,
        # `mode` is an inbound-level setting in Xray: a client asking for
        # stream-one cannot talk to a stream-up inbound. So every mode gets its
        # own inbound/port/path and all four are always published.
        "streamSettings": {"network": "xhttp", "security": "none", "xhttpSettings": {"path": path, "mode": mode},
            "sockopt": {"tcpFastOpen": True, "tcpNoDelay": True,
                        "tcpcongestion": "bbr", "tcpKeepAliveInterval": 15,
                        "trustedXForwardedFor": ["X-GRVPN-Proxy"]}},
        "sniffing": {"enabled": False},
    }

def hu_inbound(tag, port, proto, path):
    settings = {"clients": clients(tag, f"{proto}-ws", f"{proto}-xh", f"{proto}-hu")}
    if proto == "vless":
        settings["decryption"] = "none"
    return {
        "tag": tag, "listen": "127.0.0.1", "port": port, "protocol": proto,
        "settings": settings,
        "streamSettings": {"network": "httpupgrade", "security": "none", "httpupgradeSettings": {"path": path},
            "sockopt": {"tcpFastOpen": True, "tcpNoDelay": True,
                        "tcpcongestion": "bbr", "tcpKeepAliveInterval": 15,
                        "trustedXForwardedFor": ["X-GRVPN-Proxy"]}},
        "sniffing": {"enabled": False},
    }

def tcp_inbound(tag, port, proto):
    settings = {"clients": clients(tag, f"{proto}-tcp", f"{proto}-ws", f"{proto}-xh", f"{proto}-hu", f"{proto}-gr")}
    if proto == "vless":
        settings["decryption"] = "none"
    return {
        "tag": tag, "listen": "127.0.0.1", "port": port, "protocol": proto,
        "settings": settings,
        "streamSettings": {"network": "tcp", "security": "none",
                           "tcpSettings": {"header": {"type": "none"}}},
        "sniffing": {"enabled": False},
    }

def grpc_inbound(tag, port, proto, service):
    settings = {"clients": clients(tag, f"{proto}-gr", f"{proto}-ws", f"{proto}-xh", f"{proto}-hu")}
    if proto == "vless":
        settings["decryption"] = "none"
    return {
        "tag": tag, "listen": "127.0.0.1", "port": port, "protocol": proto,
        "settings": settings,
        "streamSettings": {"network": "grpc", "security": "none",
                           "grpcSettings": {"serviceName": service, "multiMode": True}},
        "sniffing": {"enabled": False},
    }


cfg = {
  "log": {"loglevel": "warning", "access": "/var/log/xray/access.log", "error": "/var/log/xray/error.log"},
  "api": {"tag": "api", "services": ["StatsService"]},
  "stats": {},
  "policy": {
    # bufferSize is PER CONNECTION and in KB. 16384 (16 MB) buffered so much
    # in userspace that RTT exploded under load, but 512 KB is too small for
    # VLESS/VMess/Trojan WS over TLS on high-BDP paths and can flatten upload
    # speedtests. 4096 KB matches the node agent's global Xray fast path.
    "levels": {"0": {"handshake": 8, "connIdle": 300, "uplinkOnly": 2, "downlinkOnly": 2,
                       "statsUserUplink": True, "statsUserDownlink": True,
                        "bufferSize": 4096}},
    "system": {"statsInboundUplink": True, "statsInboundDownlink": True,
                "statsOutboundUplink": True, "statsOutboundDownlink": True},
  },

  "inbounds": [
    {
      "tag": "api-in", "listen": "127.0.0.1", "port": 10085, "protocol": "dokodemo-door",
      "settings": {"address": "127.0.0.1", "port": 10085, "network": "tcp"},
    },
    # WebSocket inbounds
    ws_inbound("vmess-ws",  10001, "vmess",  "/assets"),
    ws_inbound("vless-ws",  10002, "vless",  "/stream"),
    ws_inbound("trojan-ws", 10003, "trojan", "/media"),
    # xHTTP inbounds
    xh_inbound("vmess-xh",  10011, "vmess",  "/upload"),
    xh_inbound("vless-xh",  10012, "vless",  "/download"),
    xh_inbound("trojan-xh", 10013, "trojan", "/content"),
    xh_inbound("vmess-xh1", 10051, "vmess", "/video", "stream-one"),
    xh_inbound("vless-xh1", 10052, "vless", "/playback", "stream-one"),
    xh_inbound("trojan-xh1", 10053, "trojan", "/manifest", "stream-one"),
    xh_inbound("vmess-xhp", 10061, "vmess", "/telemetry", "packet-up"),
    xh_inbound("vless-xhp", 10062, "vless", "/metrics", "packet-up"),
    xh_inbound("trojan-xhp", 10063, "trojan", "/collect", "packet-up"),
    xh_inbound("vmess-xha", 10071, "vmess", "/edge", "auto"),
    xh_inbound("vless-xha", 10072, "vless", "/gateway", "auto"),
    xh_inbound("trojan-xha", 10073, "trojan", "/relay", "auto"),
    # HTTPUpgrade inbounds
    hu_inbound("vmess-hu",  10021, "vmess",  "/live"),
    hu_inbound("vless-hu",  10022, "vless",  "/events"),
    hu_inbound("trojan-hu", 10023, "trojan", "/channel"),
    # Raw TCP is pathless. Public fronting is supplied by the node renderer;
    # these stable loopback inbounds keep legacy/local account provisioning in sync.
    tcp_inbound("vmess-tcp", 10031, "vmess"),
    tcp_inbound("vless-tcp", 10032, "vless"),
    tcp_inbound("trojan-tcp", 10033, "trojan"),
    # gRPC has independent HTTP/2 service names and ports.
    grpc_inbound("vmess-gr", 10041, "vmess", "cdn"),
    grpc_inbound("vless-gr", 10042, "vless", "rpc"),
    grpc_inbound("trojan-gr", 10043, "trojan", "static"),
  ],
  "outbounds": [
    # The upload leg of a speedtest is server -> internet on THIS outbound.
    # Without an explicit congestion control it inherited whatever cubic-ish
    # default the socket had, which is why upload measured far below download.
    {"protocol": "freedom", "tag": "direct",
     "settings": {"domainStrategy": "UseIPv4"},
     "streamSettings": {"sockopt": {"tcpNoDelay": True, "tcpFastOpen": True,
                                     "tcpcongestion": "bbr",
                                     "tcpKeepAliveInterval": 15}}},

    {"protocol": "blackhole", "tag": "block"},
  ],
  "routing": {"domainStrategy": "IPIfNonMatch",
              "rules": [{"type": "field", "inboundTag": ["api-in"], "outboundTag": "api"}]},
}
cfg_path.write_text(json.dumps(cfg, indent=2) + "\n")
PY

# 3) Validate + start.
if xray_test; then
  systemctl enable --now xray
  systemctl restart xray
  # enable/restart both report success while the process crash-loops; confirm.
  sleep 1
  if ! systemctl is-active --quiet xray; then
    echo "[xray] service failed to start:" >&2
    systemctl status xray --no-pager -l >&2 || true
    journalctl -u xray -n 30 --no-pager >&2 || true
    exit 1
  fi
  echo "[xray] running"
else
  echo "[xray] config test failed — leaving service stopped" >&2
  xray run -test -config "$XRAY_CFG" || xray -test -config "$XRAY_CFG" || true
  exit 1
fi

# --- PERFORMANCE TUNING (Transplanted from reference archive) ---
# Ensure helper tools present for NIC + IRQ tuning
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  ethtool irqbalance >/dev/null 2>&1 || true
systemctl enable --now irqbalance >/dev/null 2>&1 || true

# Kernel tuning: BBR + huge buffers + low latency
mkdir -p /etc/modules-load.d
echo tcp_bbr >/etc/modules-load.d/grvpn-bbr.conf
modprobe tcp_bbr 2>/dev/null || true


cat >/etc/sysctl.d/99-autoscript.conf <<'SYSCTL'
# Congestion control + queueing
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# Fast handshake (do NOT enable tcp_low_latency or tcp_notsent_lowat —
# both cap per-socket throughput on high-BDP CDN paths, which is exactly
# where Xray users notice slow speeds).
net.ipv4.tcp_fastopen = 3
net.ipv4.tcp_slow_start_after_idle = 0
net.ipv4.tcp_no_metrics_save = 1
net.ipv4.tcp_mtu_probing = 1

net.ipv4.tcp_ecn = 0
net.ipv4.tcp_sack = 1
net.ipv4.tcp_dsack = 1
net.ipv4.tcp_fack = 1
net.ipv4.tcp_window_scaling = 1
# Keep RFC1323 timestamps ON — BBR needs accurate RTT samples; turning them
# off measurably hurt upload throughput on real links.
net.ipv4.tcp_timestamps = 1
net.ipv4.tcp_adv_win_scale = 1
net.ipv4.tcp_moderate_rcvbuf = 1

# Socket buffers — allow BBR to open the window wide (128 MB max, matching the
# node agent's tuning). 32 MB caps a single high-BDP upload stream well below
# line rate on long-RTT CDN paths, which shows up as "slow upload" even with
# no shaping present.
net.ipv4.tcp_rmem = 4096 1048576 134217728
net.ipv4.tcp_wmem = 4096 1048576 134217728
net.ipv4.tcp_mem = 524288 1048576 2097152
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384
net.ipv4.udp_mem = 524288 1048576 2097152
net.core.rmem_default = 1048576
net.core.wmem_default = 1048576
net.core.rmem_max = 134217728
net.core.wmem_max = 134217728
net.core.optmem_max = 262144


# Backlogs & connection tracking
net.core.netdev_max_backlog = 500000
net.core.netdev_budget = 600
net.core.netdev_budget_usecs = 8000
net.core.somaxconn = 65535
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_max_tw_buckets = 2000000
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_keepalive_time = 300
net.ipv4.tcp_keepalive_intvl = 30
net.ipv4.tcp_keepalive_probes = 5
net.ipv4.tcp_syncookies = 1
net.ipv4.ip_local_port_range = 1024 65535
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1

# Loosen reverse-path filtering so tun/ppp VPN clients aren't dropped
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2

# Conntrack — raise ceilings for busy proxy hosts
net.netfilter.nf_conntrack_max = 1048576
net.nf_conntrack_max = 1048576
net.netfilter.nf_conntrack_tcp_timeout_established = 7200
net.netfilter.nf_conntrack_buckets = 262144

# File descriptors
fs.file-max = 2097152
fs.nr_open = 2097152

# VM — favor throughput over aggressive reclaim on VPN boxes
vm.swappiness = 10
vm.dirty_ratio = 20
vm.dirty_background_ratio = 5
SYSCTL
modprobe nf_conntrack 2>/dev/null || true
sysctl --system >/dev/null 2>&1 || true

# Modest initial window bump — 32 caused early loss and slower ramp-up on some paths.
DEF_ROUTE="$(ip route show default 2>/dev/null | head -n1)"
if [ -n "$DEF_ROUTE" ]; then
  # shellcheck disable=SC2086
  ip route change $DEF_ROUTE initcwnd 20 initrwnd 20 2>/dev/null || true
fi

# NIC tuning: max ring buffers + SAFE offloads only.
# CRITICAL: on a proxy/VPN/forwarding box, LRO MUST be OFF (it merges packets
# in a way that breaks forwarding & re-segmentation, cratering upload speed).
# Also skip the exotic tx-udp_tnl-* toggles — many drivers silently disable
# GSO/TSO when those fail.
WAN_IF0="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
if [ -n "$WAN_IF0" ] && command -v ethtool >/dev/null 2>&1; then
  MAXRX="$(ethtool -g "$WAN_IF0" 2>/dev/null | awk '/^RX:/ && NR<8 {print $2; exit}')"
  MAXTX="$(ethtool -g "$WAN_IF0" 2>/dev/null | awk '/^TX:/ && NR<8 {print $2; exit}')"
  [ -n "$MAXRX" ] && ethtool -G "$WAN_IF0" rx "$MAXRX" 2>/dev/null || true
  [ -n "$MAXTX" ] && ethtool -G "$WAN_IF0" tx "$MAXTX" 2>/dev/null || true
  # Safe stateless offloads for a forwarding box
  for f in tso gso gro sg tx rx; do
    ethtool -K "$WAN_IF0" "$f" on 2>/dev/null || true
  done
  # LRO breaks forwarding — force it OFF
  ethtool -K "$WAN_IF0" lro off 2>/dev/null || true

  # Only apply RPS when NIC has a single RX queue (multi-queue NICs already
  # spread interrupts; RPS on top adds IPI overhead and REDUCES throughput).
  RXQS=$(ls -d /sys/class/net/"$WAN_IF0"/queues/rx-* 2>/dev/null | wc -l)
  if [ "$RXQS" = "1" ]; then
    CPUS=$(nproc 2>/dev/null || echo 1)
    MASK=$(printf '%x' $(( (1 << CPUS) - 1 )))
    echo "$MASK" > /sys/class/net/"$WAN_IF0"/queues/rx-0/rps_cpus 2>/dev/null || true
    echo 32768 > /proc/sys/net/core/rps_sock_flow_entries 2>/dev/null || true
    echo 8192 > /sys/class/net/"$WAN_IF0"/queues/rx-0/rps_flow_cnt 2>/dev/null || true
  else
    # Clear any RPS we may have set on a previous run (multi-queue → 0)
    for q in /sys/class/net/"$WAN_IF0"/queues/rx-*/rps_cpus; do
      [ -w "$q" ] && echo 0 > "$q" 2>/dev/null || true
    done
  fi
fi


# NAT fallback for SSH tunnel clients using tun/forwarding mode. Safe to re-run.
WAN_IF="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
if [ -n "$WAN_IF" ]; then
  iptables -t nat -C POSTROUTING -o "$WAN_IF" -j MASQUERADE 2>/dev/null \
    || iptables -t nat -A POSTROUTING -o "$WAN_IF" -j MASQUERADE 2>/dev/null || true
  iptables -C FORWARD -i tun+ -o "$WAN_IF" -j ACCEPT 2>/dev/null \
    || iptables -A FORWARD -i tun+ -o "$WAN_IF" -j ACCEPT 2>/dev/null || true
  iptables -C FORWARD -i ppp+ -o "$WAN_IF" -j ACCEPT 2>/dev/null \
    || iptables -A FORWARD -i ppp+ -o "$WAN_IF" -j ACCEPT 2>/dev/null || true
  iptables -C FORWARD -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null \
    || iptables -A FORWARD -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
  iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null \
    || iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true
fi

# Raise per-process file descriptor limits
mkdir -p /etc/security/limits.d
cat >/etc/security/limits.d/99-grvpn.conf <<'LIMITS'
* soft nofile 1048576
* hard nofile 1048576
root soft nofile 1048576
root hard nofile 1048576
* soft nproc 65535
* hard nproc 65535
LIMITS

# Nginx global tuning. Proxy buffering / http_version / keepalive are kept
# in the panel vhost template so they are only declared once; here we only
# set global defaults that do not conflict with the vhost.
if [ -d /etc/nginx/conf.d ]; then
  cat >/etc/nginx/conf.d/00-grvpn-tune.conf <<'NGINX'
client_max_body_size 0;
NGINX
fi

# sshd tuning
mkdir -p /etc/ssh/sshd_config.d
cat >/etc/ssh/sshd_config.d/98-grvpn-perf.conf <<'SSHD'
MaxStartups 500:30:1000
MaxSessions 200
Compression no
DisableForwarding no
AllowTcpForwarding all
AllowStreamLocalForwarding yes
PermitOpen any
PermitListen any
PermitTunnel yes
GatewayPorts clientspecified
TCPKeepAlive yes
ClientAliveInterval 60
ClientAliveCountMax 3
SSHD

systemctl daemon-reload >/dev/null 2>&1 || true
systemctl reload-or-restart nginx 2>/dev/null || true
systemctl reload-or-restart ssh 2>/dev/null || systemctl reload-or-restart sshd 2>/dev/null || true
