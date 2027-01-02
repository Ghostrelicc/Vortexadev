#!/usr/bin/env bash
# ZiVPN provisioning through the official zahidbd2/udp-zivpn installer scripts.
#
# Every node gets the exact vendor layout because zi.sh (amd64), zi2.sh (arm64)
# and uninstall.sh are downloaded from the official repository and executed
# verbatim. Only a minimal PATH shim is placed in front of the installer:
#   * sudo   -> runs the command directly (node scripts are already root);
#   * apt-get -> ignores update/upgrade/full-upgrade so a node install never
#     upgrades the whole operating system, package installs still work.
# The panel owns the password list. The installer is fed a random disabled
# sentinel (so the public "zi" default is never left live), and an existing
# config's listen port + panel passwords are restored after a reinstall.
#
# Usage (all commands are safe to repeat):
#   zivpn-official.sh install     install / reinstall with the official script
#   zivpn-official.sh converge    install only when missing/legacy layout
#   zivpn-official.sh uninstall   remove with the official uninstall script
#   zivpn-official.sh status      prints "official" or "needs-converge"/"absent"

ZIVPN_OFFICIAL_BASE="${ZIVPN_OFFICIAL_BASE:-https://raw.githubusercontent.com/zahidbd2/udp-zivpn/main}"
ZIVPN_CONFIG="${ZIVPN_CONFIG:-/etc/zivpn/config.json}"
ZIVPN_UNIT_FILE="${ZIVPN_UNIT_FILE:-/etc/systemd/system/zivpn.service}"
ZIVPN_OLD_UNIT_FILE="${ZIVPN_OLD_UNIT_FILE:-/etc/systemd/system/grvpn-zivpn.service}"
ZIVPN_BIN="${ZIVPN_BIN:-/usr/local/bin/zivpn}"
ZIVPN_HOP_RANGE="${ZIVPN_HOP_RANGE:-6000:19999}"
ZIVPN_LEGACY_CHAIN="${ZIVPN_LEGACY_CHAIN:-REIGNOVAX_ZIVPN}"

_zivpn_msg() { printf '[zivpn] %s\n' "$*"; }

zivpn_official_arch() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'amd64\n' ;;
    aarch64|arm64) printf 'arm64\n' ;;
    *) return 1 ;;
  esac
}

zivpn_official_script_name() {
  case "$1" in
    amd64) printf 'zi.sh\n' ;;
    arm64) printf 'zi2.sh\n' ;;
    *) return 1 ;;
  esac
}

_zivpn_download() { # url dest
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 15 --max-time 180 "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 20 -O "$2" "$1"
  else
    return 127
  fi
}

_zivpn_listen_port() {
  python3 - "$ZIVPN_CONFIG" <<'PY' 2>/dev/null || printf '5667\n'
import json, sys
try:
    listen = json.load(open(sys.argv[1])).get("listen") or ""
    port = str(listen).rsplit(":", 1)[-1]
    assert port.isdigit() and 0 < int(port) <= 65535
    print(port)
except Exception:
    print(5667)
PY
}

_zivpn_snapshot_config() { # print {"listen":..,"auth":..} or nothing
  [ -s "$ZIVPN_CONFIG" ] || return 0
  python3 - "$ZIVPN_CONFIG" <<'PY' 2>/dev/null || true
import json, sys
try:
    cfg = json.load(open(sys.argv[1]))
    if isinstance(cfg, dict):
        print(json.dumps({"listen": cfg.get("listen"), "auth": cfg.get("auth")}))
except Exception:
    pass
PY
}

_zivpn_restore_config() { # <snapshot-json> <sentinel>
  python3 - "$ZIVPN_CONFIG" "$1" "$2" <<'PY'
import json, pathlib, sys
path = pathlib.Path(sys.argv[1])
backup, sentinel = sys.argv[2], sys.argv[3]
cfg = json.loads(path.read_text())
prev = {}
if backup:
    try:
        prev = json.loads(backup) or {}
    except Exception:
        prev = {}
listen = prev.get("listen")
if isinstance(listen, str) and listen.rsplit(":", 1)[-1].isdigit():
    cfg["listen"] = listen
auth = prev.get("auth")
prev_pw = auth.get("config") if isinstance(auth, dict) else None
passwords = [p for p in prev_pw if isinstance(p, str) and p and p != "zi"] \
    if isinstance(prev_pw, list) else []
if not passwords:
    passwords = [sentinel]
if len(passwords) == 1:
    passwords = passwords * 2
cur = cfg.get("auth") if isinstance(cfg.get("auth"), dict) else {}
cur.update({"mode": "passwords", "config": passwords})
cfg["auth"] = cur
tmp = path.with_name(".config.json.tmp")
tmp.write_text(json.dumps(cfg, indent=2) + "\n")
tmp.replace(path)
PY
}

zivpn_official_installed_any() {
  [ -x "$ZIVPN_BIN" ] || [ -s "$ZIVPN_CONFIG" ] || [ -f "$ZIVPN_UNIT_FILE" ] || [ -f "$ZIVPN_OLD_UNIT_FILE" ] || \
    { command -v systemctl >/dev/null 2>&1 && systemctl cat zivpn.service >/dev/null 2>&1; }
}

zivpn_official_layout_ok() {
  [ -x "$ZIVPN_BIN" ] || return 1
  [ -r "$ZIVPN_UNIT_FILE" ] || return 1
  grep -q '^Description=zivpn VPN Server' "$ZIVPN_UNIT_FILE" || return 1
  grep -q '^AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW' "$ZIVPN_UNIT_FILE" || return 1
  grep -q '^Environment=ZIVPN_LOG_LEVEL=info' "$ZIVPN_UNIT_FILE" || return 1
  [ -s "$ZIVPN_CONFIG" ] || return 1
  [ -s /etc/zivpn/zivpn.crt ] && [ -s /etc/zivpn/zivpn.key ] || return 1
  python3 - "$ZIVPN_CONFIG" <<'PY' || return 1
import json, sys
cfg = json.load(open(sys.argv[1]))
assert isinstance(cfg, dict)
listen = cfg.get("listen")
assert isinstance(listen, str) and listen.rsplit(":", 1)[-1].isdigit()
PY
}

_zivpn_default_iface() {
  command -v ip >/dev/null 2>&1 || return 0
  ip -4 route show default 2>/dev/null | awk '{for (i=1; i<NF; i++) if ($i == "dev") { print $(i+1); exit }}'
}

_zivpn_retire_legacy_chain() { # <iptables|ip6tables>
  local bin="$1" line
  command -v "$bin" >/dev/null 2>&1 || return 0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    case "$line" in
      "-A PREROUTING "*"-j $ZIVPN_LEGACY_CHAIN"*)
        # shellcheck disable=SC2086
        "$bin" -w 2 -t nat -D ${line#-A } 2>/dev/null || true ;;
    esac
  done <<EOF
$("$bin" -w 2 -t nat -S PREROUTING 2>/dev/null || true)
EOF
  if "$bin" -w 2 -t nat -S "$ZIVPN_LEGACY_CHAIN" >/dev/null 2>&1; then
    "$bin" -w 2 -t nat -F "$ZIVPN_LEGACY_CHAIN" 2>/dev/null || true
    "$bin" -w 2 -t nat -X "$ZIVPN_LEGACY_CHAIN" 2>/dev/null || true
  fi
}

# Keep exactly one official PREROUTING DNAT (6000:19999 -> listener) on the
# default-route interface. The official installer appends without checking,
# so duplicates are removed and the target port follows config.json.
zivpn_official_nat() { # <port>|off
  local port="$1" iface line
  _zivpn_retire_legacy_chain iptables
  _zivpn_retire_legacy_chain ip6tables
  if command -v iptables >/dev/null 2>&1; then
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      case "$line" in
        "-A PREROUTING "*"--dport $ZIVPN_HOP_RANGE"*DNAT*)
          # shellcheck disable=SC2086
          iptables -w 2 -t nat -D ${line#-A } 2>/dev/null || true ;;
      esac
    done <<EOF
$(iptables -w 2 -t nat -S PREROUTING 2>/dev/null || true)
EOF
    if [ "$port" != off ] && [ -n "$port" ]; then
      iface="$(_zivpn_default_iface)"
      if [ -n "$iface" ]; then
        iptables -w 2 -t nat -A PREROUTING -i "$iface" -p udp --dport "$ZIVPN_HOP_RANGE" \
          -j DNAT --to-destination ":$port" 2>/dev/null || true
      fi
    fi
    if command -v iptables-save >/dev/null 2>&1 && [ -d /etc/iptables ]; then
      iptables-save >/etc/iptables/rules.v4 2>/dev/null || true
    fi
  fi
  if command -v ip6tables >/dev/null 2>&1; then
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      case "$line" in
        "-A PREROUTING "*"--dport $ZIVPN_HOP_RANGE"*DNAT*)
          # shellcheck disable=SC2086
          ip6tables -w 2 -t nat -D ${line#-A } 2>/dev/null || true ;;
      esac
    done <<EOF
$(ip6tables -w 2 -t nat -S PREROUTING 2>/dev/null || true)
EOF
  fi
}

_zivpn_open_firewall() { # <port>
  local port="$1"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    ufw allow "$ZIVPN_HOP_RANGE/udp" >/dev/null 2>&1 || true
    ufw allow "$port/udp" >/dev/null 2>&1 || true
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port="${ZIVPN_HOP_RANGE/:/-}/udp" >/dev/null 2>&1 || true
    firewall-cmd --permanent --add-port="$port/udp" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
  elif command -v iptables >/dev/null 2>&1 && ! command -v ufw >/dev/null 2>&1; then
    iptables -w 2 -C INPUT -p udp --dport "$ZIVPN_HOP_RANGE" -j ACCEPT 2>/dev/null || \
      iptables -w 2 -I INPUT -p udp --dport "$ZIVPN_HOP_RANGE" -j ACCEPT 2>/dev/null || true
    iptables -w 2 -C INPUT -p udp --dport "$port" -j ACCEPT 2>/dev/null || \
      iptables -w 2 -I INPUT -p udp --dport "$port" -j ACCEPT 2>/dev/null || true
    if command -v iptables-save >/dev/null 2>&1 && [ -d /etc/iptables ]; then
      iptables-save >/etc/iptables/rules.v4 2>/dev/null || true
    fi
  fi
}

_zivpn_prepare_shims() { # <workdir>
  local work="$1" real_apt=""
  mkdir -p "$work/bin"
  cat >"$work/bin/sudo" <<'SH'
#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -E|-n|-H|-S) shift ;;
    -u|-g) shift 2 ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || exit 0
exec "$@"
SH
  chmod +x "$work/bin/sudo"
  real_apt="$(command -v apt-get 2>/dev/null || true)"
  if [ -n "$real_apt" ]; then
    for tool in apt-get apt; do
      cat >"$work/bin/$tool" <<SH
#!/bin/sh
for arg in "\$@"; do
  case "\$arg" in upgrade|dist-upgrade|full-upgrade) exit 0 ;; esac
done
exec "$real_apt" "\$@"
SH
      chmod +x "$work/bin/$tool"
    done
  fi
  if ! command -v wget >/dev/null 2>&1 && command -v curl >/dev/null 2>&1; then
    cat >"$work/bin/wget" <<'SH'
#!/bin/sh
url=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -O) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
[ -n "$url" ] && [ -n "$out" ] || exit 2
exec curl -fsSL --connect-timeout 15 --max-time 180 "$url" -o "$out"
SH
    chmod +x "$work/bin/wget"
  fi
}

zivpn_official_install() {
  local arch script work backup sentinel log rc port
  arch="$(zivpn_official_arch)" || { _zivpn_msg "unsupported architecture $(uname -m)"; return 1; }
  script="$(zivpn_official_script_name "$arch")" || return 1
  command -v python3 >/dev/null 2>&1 || { _zivpn_msg "python3 is required"; return 1; }
  work="$(mktemp -d)"
  backup="$(_zivpn_snapshot_config)"
  sentinel="__grvpn_disabled_$(openssl rand -hex 24 2>/dev/null || printf '%s%s' "$$" "$(date +%s)")"
  _zivpn_prepare_shims "$work"
  if ! _zivpn_download "$ZIVPN_OFFICIAL_BASE/$script" "$work/$script"; then
    _zivpn_msg "could not download the official $script installer"
    rm -rf "$work"
    return 1
  fi
  _zivpn_msg "running the official $script installer"
  log="$(mktemp)"
  ( cd "$work" && printf '%s\n' "$sentinel" | \
      PATH="$work/bin:$PATH" DEBIAN_FRONTEND=noninteractive APT_LISTCHANGES_FRONTEND=none \
      bash "./$script" ) >"$log" 2>&1
  rc=$?
  if [ ! -x "$ZIVPN_BIN" ] || [ ! -s "$ZIVPN_CONFIG" ] || [ ! -s /etc/zivpn/zivpn.crt ] || [ ! -s /etc/zivpn/zivpn.key ]; then
    _zivpn_msg "the official installer failed (rc=$rc)"
    tail -n 30 "$log" 2>/dev/null || true
    rm -rf "$work" "$log"
    return 1
  fi
  rm -f "$log"
  rm -rf "$work"
  # Keep the previous listener port and panel-managed passwords across reinstall.
  _zivpn_restore_config "$backup" "$sentinel" || { _zivpn_msg "could not rewrite $ZIVPN_CONFIG"; return 1; }
  port="$(_zivpn_listen_port)"
  # Retire the pre-official unit so only the vendor service runs.
  if [ -f "$ZIVPN_OLD_UNIT_FILE" ] || { command -v systemctl >/dev/null 2>&1 && systemctl cat grvpn-zivpn.service >/dev/null 2>&1; }; then
    systemctl disable --now grvpn-zivpn.service >/dev/null 2>&1 || true
    rm -f "$ZIVPN_OLD_UNIT_FILE"
  fi
  zivpn_official_nat "$port"
  _zivpn_open_firewall "$port"
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable zivpn.service >/dev/null 2>&1 || true
  systemctl reset-failed zivpn.service >/dev/null 2>&1 || true
  systemctl restart zivpn.service >/dev/null 2>&1 || systemctl start zivpn.service >/dev/null 2>&1 || true
  if command -v systemctl >/dev/null 2>&1; then
    local ready=0
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if systemctl is-active --quiet zivpn.service; then ready=1; break; fi
      sleep 0.5
    done
    if [ "$ready" != 1 ]; then
      _zivpn_msg "zivpn.service did not start after the official install"
      journalctl -u zivpn.service -n 20 --no-pager 2>/dev/null || true
      return 1
    fi
  fi
  _zivpn_msg "installed (official layout, UDP $port, hop $ZIVPN_HOP_RANGE)"
  return 0
}

zivpn_converge() {
  if zivpn_official_layout_ok; then
    zivpn_official_nat "$(_zivpn_listen_port)"
    _zivpn_open_firewall "$(_zivpn_listen_port)"
    return 0
  fi
  if ! zivpn_official_installed_any; then
    return 0
  fi
  _zivpn_msg "existing install is not on the official layout - converging"
  zivpn_official_install
}

zivpn_official_uninstall() {
  local work
  work="$(mktemp -d)"
  _zivpn_prepare_shims "$work"
  if _zivpn_download "$ZIVPN_OFFICIAL_BASE/uninstall.sh" "$work/uninstall.sh"; then
    _zivpn_msg "running the official uninstall.sh"
    ( cd "$work" && PATH="$work/bin:$PATH" bash ./uninstall.sh ) >/dev/null 2>&1 || true
  else
    _zivpn_msg "could not download the official uninstall.sh - removing the same files directly"
  fi
  rm -rf "$work"
  # Always retire our own leftovers and the pre-official unit/NAT layout too.
  systemctl disable --now zivpn.service zivpn_backfill.service grvpn-zivpn.service >/dev/null 2>&1 || true
  rm -f "$ZIVPN_UNIT_FILE" /etc/systemd/system/zivpn_backfill.service "$ZIVPN_OLD_UNIT_FILE" "$ZIVPN_BIN"
  rm -rf /etc/zivpn
  zivpn_official_nat off
  systemctl daemon-reload >/dev/null 2>&1 || true
  _zivpn_msg "removed"
  return 0
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  case "${1:-}" in
    install)   zivpn_official_install ;;
    converge)  zivpn_converge ;;
    uninstall) zivpn_official_uninstall ;;
    status)
      if zivpn_official_layout_ok; then echo official
      elif zivpn_official_installed_any; then echo needs-converge
      else echo absent; fi ;;
    *) echo "usage: $0 install|converge|uninstall|status" >&2; exit 2 ;;
  esac
fi
