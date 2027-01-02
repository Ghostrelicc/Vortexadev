#!/usr/bin/env bash
# GRVPN node — install / reinstall / uninstall / turn on / turn off / restart
# ONE protocol after the node is already installed.
#
# Usage: service-manage.sh <service> <action>
#   service: ssh | xray | zivpn | wireguard | amneziawg | mtproto
#   action:  install | reinstall | uninstall | enable | disable | restart
#
# Started by the agent's /rpc/service.manage in its own transient systemd unit
# (the agent itself is sandboxed). Progress goes to $JOB_LOG and the result to
# $STATUS so the panel can poll /rpc/service.manage.status.
#
# Rules:
#   * "turned off" protocols get a marker in $OFF_DIR; the agent and the
#     updater never start or heal a marked protocol;
#   * WireGuard/AmneziaWG server keys and obfuscation values survive an
#     uninstall (parked in $KEEP_DIR) so customers' configs keep working after
#     a later install;
#   * install choices are written to /etc/default/autoscript-node so updates
#     keep them;
#   * SSH is the operator's own way into the server: it can be repaired and
#     restarted, never stopped or removed from here.
set -uo pipefail

SVC="${1:-}"
ACTION="${2:-}"
ROOT="${GRVPN_NODE_ROOT:-/opt/autoscript-node}"
ENV_FILE="${GRVPN_ENV_FILE:-/etc/default/autoscript-node}"
STATE_DIR="${GRVPN_STATE_DIR:-/var/lib/autoscript-node}"
OFF_DIR="${GRVPN_SVC_OFF_DIR:-$STATE_DIR/svc-off}"
KEEP_DIR="$STATE_DIR/svc-keep"
STATUS="$STATE_DIR/service-manage.json"
JOB_LOG="$STATE_DIR/service-manage.last.log"
LOG_DIR=/var/log/autoscript

mkdir -p "$STATE_DIR" "$OFF_DIR" "$LOG_DIR" 2>/dev/null || true
: >"$JOB_LOG"
STARTED_AT="$(date +%s)"

log() { printf '[%s] %s\n' "$(date -u '+%H:%M:%S')" "$*" | tee -a "$JOB_LOG" >>"$LOG_DIR/service-manage.log"; }

write_status() { # write_status <state> [error]
  python3 - "$STATUS" "$SVC" "$ACTION" "$1" "${2:-}" "$STARTED_AT" "$JOB_LOG" <<'PY' 2>/dev/null || true
import json, sys, time
path, svc, action, state, error, started, logf = sys.argv[1:8]
try:
    tail = open(logf, encoding="utf-8", errors="replace").read()[-6000:]
except Exception:
    tail = ""
out = {"service": svc, "action": action, "state": state, "error": error,
       "startedAt": int(started), "finishedAt": int(time.time()) if state != "running" else 0,
       "log": tail}
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f)
import os
os.replace(tmp, path)
PY
}

fail() { log "ERROR: $*"; write_status failed "$*"; exit 1; }
done_ok() { log "done"; write_status ok ""; exit 0; }

case "$SVC" in ssh|xray|zivpn|wireguard|amneziawg|mtproto) ;; *) fail "unknown service '$SVC'";; esac
case "$ACTION" in install|reinstall|uninstall|enable|disable|restart|upgrade) ;; *) fail "unknown action '$ACTION'";; esac

write_status running ""
log "$ACTION $SVC"

# shellcheck disable=SC1090
[ -r "$ENV_FILE" ] && { set -a; . "$ENV_FILE"; set +a; } 2>/dev/null || true

# ── helpers ──────────────────────────────────────────────────────────────────
set_env() { # set_env KEY VALUE — persist an install choice for updates
  [ -f "$ENV_FILE" ] || return 0
  if grep -q "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=\"$2\"|" "$ENV_FILE"
  else
    printf '%s="%s"\n' "$1" "$2" >>"$ENV_FILE"
  fi
}
mark_off()  { : >"$OFF_DIR/$SVC"; }
clear_off() { rm -f "$OFF_DIR/$SVC"; }
is_off()    { [ -e "$OFF_DIR/$SVC" ]; }

PKG=""
for p in apt-get dnf yum zypper; do command -v "$p" >/dev/null 2>&1 && { PKG="$p"; break; }; done
pkg_install() {
  case "$PKG" in
    apt-get) DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" >>"$JOB_LOG" 2>&1 \
               || { DEBIAN_FRONTEND=noninteractive apt-get update -y >>"$JOB_LOG" 2>&1;
                    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" >>"$JOB_LOG" 2>&1; } ;;
    dnf)     dnf install -y "$@" >>"$JOB_LOG" 2>&1 ;;
    yum)     yum install -y "$@" >>"$JOB_LOG" 2>&1 ;;
    zypper)  zypper --non-interactive install "$@" >>"$JOB_LOG" 2>&1 ;;
    *)       return 1 ;;
  esac
}

fw_allow() { # fw_allow <port> <tcp|udp>
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow "$1/$2" comment "grvpn $SVC" >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port="$1/$2" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
  elif command -v iptables >/dev/null 2>&1; then
    iptables -C INPUT -p "$2" --dport "$1" -j ACCEPT 2>/dev/null \
      || iptables -I INPUT -p "$2" --dport "$1" -j ACCEPT 2>/dev/null || true
  fi
}

fw_allow_zivpn() { # ZiVPN app dials the whole 6000-19999 UDP hop range
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 6000:19999/udp comment "grvpn $SVC" >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port=6000-19999/udp >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
  elif command -v iptables >/dev/null 2>&1; then
    iptables -C INPUT -p udp --dport 6000:19999 -j ACCEPT 2>/dev/null \
      || iptables -I INPUT -p udp --dport 6000:19999 -j ACCEPT 2>/dev/null || true
    if command -v iptables-save >/dev/null 2>&1 && [ -d /etc/iptables ]; then
      iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
    fi
  fi
}

zivpn_listen_port() {
  local port
  port="$(sed -n 's/.*"listen"[[:space:]]*:[[:space:]]*"[^"]*:\([0-9][0-9]*\)".*/\1/p' /etc/zivpn/config.json 2>/dev/null | head -n1 || true)"
  case "$port" in ''|*[!0-9]*) port=5667 ;; esac
  echo "$port"
}

zivpn_hop_rules() { # zivpn_hop_rules <port>|off — PREROUTING 6000:19999 -> listen port
  local port="$1" bin
  for bin in iptables ip6tables; do
    command -v "$bin" >/dev/null 2>&1 || continue
    if [ "$port" = off ]; then
      "$bin" -w 2 -t nat -C PREROUTING -p udp --dport 6000:19999 -m addrtype --dst-type LOCAL -m conntrack --ctstate NEW -j REIGNOVAX_ZIVPN 2>/dev/null \
        && "$bin" -w 2 -t nat -D PREROUTING -p udp --dport 6000:19999 -m addrtype --dst-type LOCAL -m conntrack --ctstate NEW -j REIGNOVAX_ZIVPN 2>/dev/null || true
      "$bin" -w 2 -t nat -C PREROUTING -p udp --dport 6000:19999 -j REIGNOVAX_ZIVPN 2>/dev/null \
        && "$bin" -w 2 -t nat -D PREROUTING -p udp --dport 6000:19999 -j REIGNOVAX_ZIVPN 2>/dev/null || true
      "$bin" -w 2 -t nat -F REIGNOVAX_ZIVPN 2>/dev/null || true
      continue
    fi
    "$bin" -w 2 -t nat -N REIGNOVAX_ZIVPN 2>/dev/null || true
    if ! "$bin" -w 2 -t nat -C REIGNOVAX_ZIVPN -m socket --nowildcard -j RETURN 2>/dev/null \
       || ! "$bin" -w 2 -t nat -C REIGNOVAX_ZIVPN -j REDIRECT --to-ports "$port" 2>/dev/null; then
      "$bin" -w 2 -t nat -F REIGNOVAX_ZIVPN 2>/dev/null || true
      "$bin" -w 2 -t nat -A REIGNOVAX_ZIVPN -m socket --nowildcard -j RETURN 2>/dev/null || true
      "$bin" -w 2 -t nat -A REIGNOVAX_ZIVPN -j REDIRECT --to-ports "$port" 2>/dev/null || true
    fi
    if ! "$bin" -w 2 -t nat -C PREROUTING -p udp --dport 6000:19999 -m addrtype --dst-type LOCAL -m conntrack --ctstate NEW -j REIGNOVAX_ZIVPN 2>/dev/null \
       && ! "$bin" -w 2 -t nat -C PREROUTING -p udp --dport 6000:19999 -j REIGNOVAX_ZIVPN 2>/dev/null; then
      "$bin" -w 2 -t nat -A PREROUTING -p udp --dport 6000:19999 -m addrtype --dst-type LOCAL -m conntrack --ctstate NEW -j REIGNOVAX_ZIVPN 2>/dev/null \
        || "$bin" -w 2 -t nat -A PREROUTING -p udp --dport 6000:19999 -j REIGNOVAX_ZIVPN 2>/dev/null || true
    fi
  done
  return 0
}

unit_up() { systemctl enable "$1" >/dev/null 2>&1 || true
            systemctl reset-failed "$1" >/dev/null 2>&1 || true
            systemctl restart "$1" >>"$JOB_LOG" 2>&1
            sleep 2
            if systemctl is-active --quiet "$1"; then log "$1 running"; return 0; fi
            journalctl -u "$1" -n 15 --no-pager >>"$JOB_LOG" 2>&1 || true
            return 1; }
unit_off() { systemctl disable --now "$1" >>"$JOB_LOG" 2>&1 || true; log "$1 stopped"; }

# Let the agent rebuild users/peers/config for a freshly (re)installed plane.
# This job runs in its own systemd unit, so restarting the agent is safe.
agent_resync() { systemctl restart autoscript-node >/dev/null 2>&1 || true; log "agent restarted to re-apply accounts"; }

# ── per-protocol units ──────────────────────────────────────────────────────
unit_for() {
  case "$SVC" in
    ssh)       if systemctl cat ssh.service >/dev/null 2>&1; then echo ssh; else echo sshd; fi ;;
    xray)      echo xray ;;
    zivpn)     echo zivpn ;;
    wireguard) echo wg-quick@grvpn-wg ;;
    amneziawg) echo awg-quick@grvpn-awg ;;
    mtproto)   echo autoscript-mtproto ;;
  esac
}
UNIT="$(unit_for)"

# ── SSH ─────────────────────────────────────────────────────────────────────
ssh_install() {
  command -v sshd >/dev/null 2>&1 || [ -x /usr/sbin/sshd ] || pkg_install openssh-server \
    || fail "could not install openssh-server"
  [ "$ACTION" = reinstall ] && [ "$PKG" = apt-get ] && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall openssh-server >>"$JOB_LOG" 2>&1 || true
  UNIT="$(unit_for)"
  unit_up "$UNIT" || fail "$UNIT did not start"
  if systemctl cat autoscript-node-ssh-ws.service >/dev/null 2>&1; then
    unit_up autoscript-node-ssh-ws || log "warning: SSH-WebSocket bridge did not start"
  fi
  agent_resync
}

# ── Xray ────────────────────────────────────────────────────────────────────
xray_unit_file() {
  [ -f /etc/systemd/system/xray.service ] || [ -f /lib/systemd/system/xray.service ] \
    || [ -f /usr/lib/systemd/system/xray.service ] && return 0
  cat >/etc/systemd/system/xray.service <<'XUNIT'
[Unit]
Description=Xray Service
After=network.target nss-lookup.target

[Service]
Type=simple
ExecStart=/usr/local/bin/xray run -config /usr/local/etc/xray/config.json
Restart=always
RestartSec=2
RestartPreventExitStatus=23
LimitNPROC=65535
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
XUNIT
  systemctl daemon-reload
}
xray_install() {
  local args="install"
  [ "$ACTION" = reinstall ] && args="install --force"
  if [ "$ACTION" = reinstall ] || ! command -v xray >/dev/null 2>&1; then
    log "downloading the official Xray installer"
    curl -fsSL --max-time 120 https://github.com/XTLS/Xray-install/raw/main/install-release.sh -o /tmp/xray-install.sh \
      || fail "could not download the Xray installer (GitHub unreachable?)"
    # shellcheck disable=SC2086
    bash /tmp/xray-install.sh $args >>"$JOB_LOG" 2>&1 || fail "the Xray installer failed"
    rm -f /tmp/xray-install.sh
  fi
  command -v xray >/dev/null 2>&1 || fail "xray binary missing after install"
  clear_off
  systemctl unmask xray >/dev/null 2>&1 || true
  xray_unit_file
  install -d -m 0755 /usr/local/etc/xray /var/log/xray
  if [ ! -s /usr/local/etc/xray/config.json ]; then
    printf '%s\n' '{"log":{"loglevel":"warning"},"inbounds":[],"outbounds":[{"protocol":"freedom","tag":"direct"}]}' \
      >/usr/local/etc/xray/config.json
  fi
  [ -x "$ROOT/render-config.sh" ] && { bash "$ROOT/render-config.sh" >>"$JOB_LOG" 2>&1 || log "warning: config render failed (previous config kept)"; }
  systemctl reload nginx >/dev/null 2>&1 || true
  unit_up xray || fail "xray did not start"
  set_env INSTALL_XRAY 1
  agent_resync
}
xray_uninstall() {
  mark_off
  unit_off xray
  if [ -x /usr/local/bin/xray ]; then
    curl -fsSL --max-time 120 https://github.com/XTLS/Xray-install/raw/main/install-release.sh -o /tmp/xray-install.sh \
      && bash /tmp/xray-install.sh remove >>"$JOB_LOG" 2>&1 || log "warning: official remove failed; removing the binary only"
    rm -f /tmp/xray-install.sh /usr/local/bin/xray
  fi
  rm -f /etc/systemd/system/xray.service
  systemctl daemon-reload
  set_env INSTALL_XRAY 0
  log "xray removed (accounts and config are kept for a later install)"
}

# ── ZIVPN ───────────────────────────────────────────────────────────────────
zivpn_fetch() {
  local ARCH ZARCH url
  ARCH="$(uname -m)"
  case "$ARCH" in x86_64|amd64) ZARCH=amd64 ;; aarch64|arm64) ZARCH=arm64 ;; *) return 1 ;; esac
  for url in \
    "https://github.com/zahidbd2/udp-zivpn/releases/latest/download/udp-zivpn-linux-${ZARCH}" \
    "https://github.com/zahidbd2/zi-vpn/releases/latest/download/zivpn-linux-${ZARCH}" \
    "https://github.com/zahidbd2/zivpn/releases/latest/download/zivpn-linux-${ZARCH}" \
    "https://raw.githubusercontent.com/zahidbd2/udp-zivpn/main/zivpn-linux-${ZARCH}"
  do
    if curl -fsSL --connect-timeout 10 --max-time 120 "$url" -o /usr/local/bin/zivpn.new 2>/dev/null \
       && [ -s /usr/local/bin/zivpn.new ] && head -c 4 /usr/local/bin/zivpn.new | grep -q ELF; then
      chmod +x /usr/local/bin/zivpn.new
      mv -f /usr/local/bin/zivpn.new /usr/local/bin/zivpn
      return 0
    fi
    rm -f /usr/local/bin/zivpn.new
  done
  return 1
}
zivpn_install() {
  if [ "$ACTION" = reinstall ] || [ ! -x /usr/local/bin/zivpn ]; then
    log "downloading ZIVPN"
    systemctl stop zivpn >/dev/null 2>&1 || true
    zivpn_fetch || fail "could not download the ZIVPN binary for $(uname -m)"
  fi
  clear_off
  install -d -m 0755 /etc/zivpn
  if [ ! -f /etc/zivpn/config.json ]; then
    zivpn_unused="__grvpn_disabled_$(openssl rand -hex 24)"
    (umask 077; cat >/etc/zivpn/config.json <<ZCFG
{ "listen": ":5667", "cert": "/etc/zivpn/zivpn.crt", "key": "/etc/zivpn/zivpn.key", "obfs": "zivpn", "auth": { "mode": "passwords", "config": ["$zivpn_unused", "$zivpn_unused"] } }
ZCFG
    )
  fi
  if [ -e /usr/local/etc/xray/fullchain.pem ] && [ -e /usr/local/etc/xray/privkey.pem ] && command -v jq >/dev/null 2>&1; then
    local t; t="$(mktemp)"
    jq --arg c "$(readlink -f /usr/local/etc/xray/fullchain.pem)" --arg k "$(readlink -f /usr/local/etc/xray/privkey.pem)" \
      '.cert=$c | .key=$k' /etc/zivpn/config.json >"$t" 2>/dev/null && mv "$t" /etc/zivpn/config.json || rm -f "$t"
  elif [ ! -f /etc/zivpn/zivpn.crt ]; then
    openssl req -x509 -nodes -sha384 -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 \
      -keyout /etc/zivpn/zivpn.key -out /etc/zivpn/zivpn.crt -days 3650 \
      -subj "/CN=zivpn-${NODE_ID:-node}" >>"$JOB_LOG" 2>&1 || true
  fi
  cat >/etc/systemd/system/zivpn.service <<'UNIT'
[Unit]
Description=ZIVPN UDP server
After=network.target
[Service]
ExecStart=/usr/local/bin/zivpn server -c /etc/zivpn/config.json
Restart=on-failure
RestartSec=3
LimitNOFILE=65535
[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  fw_allow 5667 udp
  fw_allow_zivpn
  zivpn_hop_rules "$(zivpn_listen_port)"
  unit_up zivpn || fail "zivpn did not start"
  set_env INSTALL_ZIVPN 1
  agent_resync
}
zivpn_uninstall() {
  mark_off
  zivpn_hop_rules off
  unit_off zivpn
  rm -f /etc/systemd/system/zivpn.service /usr/local/bin/zivpn
  systemctl daemon-reload
  set_env INSTALL_ZIVPN 0
  log "zivpn removed (its config is kept for a later install)"
}

# ── WireGuard / AmneziaWG ───────────────────────────────────────────────────
wg_rand() { local r; r="$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')"; echo $(( $1 + r % ($2 - $1 + 1) )); }
wg_vars() {
  if [ "$SVC" = wireguard ]; then
    TOOL=wg; IFACE=grvpn-wg; CONF=/etc/wireguard/grvpn-wg.conf; NET=10.66
    PORT="${WG_PORT:-51820}"; ENVKEY=INSTALL_WIREGUARD; IS_AWG=0
  else
    TOOL=awg; IFACE=grvpn-awg; CONF=/etc/amnezia/amneziawg/grvpn-awg.conf; NET=10.67
    PORT="${AWG_PORT:-51821}"; ENVKEY=INSTALL_AMNEZIAWG; IS_AWG=1
  fi
}
wg_tools() {
  if [ "$SVC" = wireguard ]; then
    if [ "$ACTION" = reinstall ] && [ "$PKG" = apt-get ]; then
      DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall wireguard-tools >>"$JOB_LOG" 2>&1 || true
    fi
    command -v wg >/dev/null 2>&1 || pkg_install wireguard-tools || fail "could not install wireguard-tools"
    modprobe wireguard >/dev/null 2>&1 || true
    return 0
  fi
  if [ "$ACTION" = reinstall ] || ! command -v awg >/dev/null 2>&1; then
    [ "$PKG" = apt-get ] || fail "AmneziaWG can only be installed automatically on Ubuntu/Debian"
    log "installing AmneziaWG (builds a kernel module, can take a few minutes)"
    . /etc/os-release 2>/dev/null || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      software-properties-common gnupg ca-certificates "linux-headers-$(uname -r)" >>"$JOB_LOG" 2>&1 || true
    if [ "${ID:-}" = ubuntu ] && command -v add-apt-repository >/dev/null 2>&1; then
      add-apt-repository -y ppa:amnezia/ppa >>"$JOB_LOG" 2>&1 || true
    else
      install -d -m 0755 /etc/apt/keyrings
      if gpg --batch --no-default-keyring --keyring /etc/apt/keyrings/amnezia.gpg \
           --keyserver hkps://keyserver.ubuntu.com --recv-keys 57290828 >>"$JOB_LOG" 2>&1; then
        printf 'deb [signed-by=/etc/apt/keyrings/amnezia.gpg] https://ppa.launchpadcontent.net/amnezia/ppa/ubuntu focal main\n' \
          >/etc/apt/sources.list.d/amnezia.list
      fi
    fi
    DEBIAN_FRONTEND=noninteractive apt-get update -y >>"$JOB_LOG" 2>&1 || true
    local reinst=""; [ "$ACTION" = reinstall ] && reinst="--reinstall"
    DEBIAN_FRONTEND=noninteractive apt-get install -y $reinst amneziawg >>"$JOB_LOG" 2>&1 \
      || DEBIAN_FRONTEND=noninteractive apt-get install -y $reinst amneziawg-dkms amneziawg-tools >>"$JOB_LOG" 2>&1 || true
  fi
  command -v awg >/dev/null 2>&1 || fail "AmneziaWG tools did not install (see log)"
  modprobe amneziawg >/dev/null 2>&1 || true
}
wg_conf() {
  install -d -m 0700 "$(dirname "$CONF")"
  # Bring back the server keys an earlier uninstall parked, so old customer
  # configs keep working.
  if [ ! -s "$CONF" ] && [ -s "$KEEP_DIR/$IFACE.conf" ]; then
    install -m 0600 "$KEEP_DIR/$IFACE.conf" "$CONF"
    log "restored the previous server keys"
  fi
  if [ ! -s "$CONF" ]; then
    local priv extra=""
    priv="$("$TOOL" genkey 2>/dev/null || true)"
    [ -n "$priv" ] || fail "could not generate a server key"
    if [ "$IS_AWG" = 1 ]; then
      local s1 s2
      s1="$(wg_rand 15 120)"; s2="$(wg_rand 15 120)"
      [ $((s1 + 56)) -ne "$s2" ] || s2=$((s2 + 1))
      extra="Jc = $(wg_rand 4 8)
Jmin = 40
Jmax = 70
S1 = $s1
S2 = $s2
H1 = $(wg_rand 5 2147483647)
H2 = $(wg_rand 5 2147483647)
H3 = $(wg_rand 5 2147483647)
H4 = $(wg_rand 5 2147483647)"
    fi
    umask 077
    cat >"$CONF" <<WGCONF
# Managed by the GRVPN node. Peers are added live by the node agent.
[Interface]
PrivateKey = $priv
Address = ${NET}.0.1/16
ListenPort = $PORT
MTU = 1420
$extra
PostUp = WAN=\$(ip route show default | awk '{print \$5; exit}'); iptables -t nat -A POSTROUTING -s ${NET}.0.0/16 -o "\$WAN" -j MASQUERADE; iptables -I FORWARD -i %i -j ACCEPT; iptables -I FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t mangle -A FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
PostDown = WAN=\$(ip route show default | awk '{print \$5; exit}'); iptables -t nat -D POSTROUTING -s ${NET}.0.0/16 -o "\$WAN" -j MASQUERADE; iptables -D FORWARD -i %i -j ACCEPT; iptables -D FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t mangle -D FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
WGCONF
    chmod 600 "$CONF"
    umask 022
    log "created $IFACE with new server keys"
  fi
}
wg_install() {
  wg_vars
  wg_tools
  mkdir -p /etc/sysctl.d 2>/dev/null || true
  printf 'net.ipv4.ip_forward = 1\n' >/etc/sysctl.d/99-grvpn-wireguard.conf 2>/dev/null || true
  sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
  wg_conf
  clear_off
  fw_allow "$PORT" udp
  unit_up "$UNIT" || fail "$IFACE did not come up"
  set_env "$ENVKEY" 1
  agent_resync
  log "reminder: your cloud provider's firewall must also allow UDP $PORT"
}
wg_uninstall() {
  wg_vars
  mark_off
  unit_off "$UNIT"
  if [ -s "$CONF" ]; then
    install -d -m 0700 "$KEEP_DIR"
    install -m 0600 "$CONF" "$KEEP_DIR/$IFACE.conf"
    rm -f "$CONF"
    log "server keys parked so a later install keeps customers' configs working"
  fi
  set_env "$ENVKEY" 0
}

# ── Telegram MTProto proxy ──────────────────────────────────────────────────
mtproto_install() {
  [ -f "$ROOT/mtproto/mtprotoproxy.py" ] || fail "proxy files missing — update the node first"
  local port="${MTPROTO_PORT:-9443}"
  getent group grvpn-mtproto >/dev/null 2>&1 || groupadd --system grvpn-mtproto >/dev/null 2>&1 || true
  id -u grvpn-mtproto >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin -g grvpn-mtproto grvpn-mtproto >/dev/null 2>&1 || true
  install -d -m 0750 -o root -g grvpn-mtproto /etc/grvpn-mtproto
  if [ ! -s /etc/grvpn-mtproto/config.py ]; then
    cat >/etc/grvpn-mtproto/config.py <<MTPCONF
# Managed by the GRVPN node agent. Do not edit; the panel rewrites it.
PORT = ${port}
USERS = {'_idle': '$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')'}
MODES = {'classic': False, 'secure': False, 'tls': True}
TLS_DOMAIN = 'www.google.com'
METRICS_PORT = 9785
METRICS_LISTEN_ADDR_IPV4 = '127.0.0.1'
METRICS_LISTEN_ADDR_IPV6 = None
METRICS_WHITELIST = ['127.0.0.1']
STATS_PRINT_PERIOD = 86400
MTPCONF
  fi
  chown root:grvpn-mtproto /etc/grvpn-mtproto/config.py 2>/dev/null || true
  chmod 0640 /etc/grvpn-mtproto/config.py 2>/dev/null || true
  chmod 0755 "$ROOT" 2>/dev/null || true
  chmod -R u+rwX,go+rX "$ROOT/mtproto" "$ROOT/venv" 2>/dev/null || true
  install -m 0644 "$ROOT/systemd/autoscript-mtproto.service" /etc/systemd/system/
  systemctl daemon-reload
  touch /etc/grvpn-mtproto/enabled
  clear_off
  fw_allow "$port" tcp
  unit_up autoscript-mtproto || fail "the Telegram proxy did not start"
  set_env INSTALL_MTPROTO 1
  agent_resync
}
mtproto_uninstall() {
  mark_off
  unit_off autoscript-mtproto
  rm -f /etc/grvpn-mtproto/enabled
  set_env INSTALL_MTPROTO 0
  log "Telegram proxy removed (its port and settings are kept for a later install)"
}

# ── dispatch ────────────────────────────────────────────────────────────────
present() {
  case "$SVC" in
    ssh)       return 0 ;;
    xray)      command -v xray >/dev/null 2>&1 ;;
    zivpn)     [ -x /usr/local/bin/zivpn ] ;;
    wireguard) [ -s /etc/wireguard/grvpn-wg.conf ] ;;
    amneziawg) [ -s /etc/amnezia/amneziawg/grvpn-awg.conf ] ;;
    mtproto)   [ -f /etc/grvpn-mtproto/enabled ] ;;
  esac
}

if [ "$SVC" = ssh ]; then
  case "$ACTION" in
    install|reinstall) ssh_install; done_ok ;;
    restart) unit_up "$UNIT" || fail "$UNIT did not restart"
             systemctl restart autoscript-node-ssh-ws >/dev/null 2>&1 || true; done_ok ;;
    *) fail "SSH is also how you log in to this server, so it cannot be turned off or removed from the panel" ;;
  esac
fi

case "$ACTION" in
  upgrade)
    present || fail "$SVC is not installed on this server"
    case "$SVC" in
      wireguard|amneziawg)
        [ "$PKG" = apt-get ] || fail "Package upgrades from the panel require APT"
        package=wireguard-tools
        [ "$SVC" != amneziawg ] || package=amneziawg-tools
        DEBIAN_FRONTEND=noninteractive apt-get update >>"$JOB_LOG" 2>&1 || fail "Could not refresh signed package lists"
        DEBIAN_FRONTEND=noninteractive apt-get install -y --only-upgrade "$package" >>"$JOB_LOG" 2>&1 || fail "Could not upgrade $package"
        ;;
      mtproto)
        python3 "$ROOT/agent/services/protocol_updates.py" >>"$JOB_LOG" 2>&1 || fail "Could not upgrade MTProto. See the job log."
        ;;
      *) fail "Use Protocol updates for Xray" ;;
    esac ;;
  install|reinstall)
    case "$SVC" in
      xray) xray_install ;; zivpn) zivpn_install ;;
      wireguard|amneziawg) wg_install ;; mtproto) mtproto_install ;;
    esac ;;
  uninstall)
    case "$SVC" in
      xray) xray_uninstall ;; zivpn) zivpn_uninstall ;;
      wireguard|amneziawg) wg_uninstall ;; mtproto) mtproto_uninstall ;;
    esac ;;
  enable)
    present || fail "$SVC is not installed on this server — install it first"
    clear_off
    unit_up "$UNIT" || fail "$UNIT did not start"
    agent_resync ;;
  disable)
    present || fail "$SVC is not installed on this server"
    mark_off
    unit_off "$UNIT" ;;
  restart)
    present || fail "$SVC is not installed on this server"
    is_off && fail "$SVC is turned off — turn it on instead"
    unit_up "$UNIT" || fail "$UNIT did not restart" ;;
esac
done_ok
