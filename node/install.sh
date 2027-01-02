#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  GRVPN · Node Bootstrapper
#  One-shot installer that turns a fresh systemd Linux box (Debian/Ubuntu,
#  RHEL/Rocky/Alma/Fedora, openSUSE, Arch, Alpine) on any hypervisor or
#  container platform into a GRVPN edge node. Idempotent — safe to re-run.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ─── Cross-platform OS + virtualization support layer ───────────────────────
# Supported distributions: Ubuntu, Debian, Linux Mint, Pop!_OS, Kali, Raspbian,
# RHEL, CentOS Stream, Rocky, AlmaLinux, Oracle Linux, Fedora, Amazon Linux,
# openSUSE / SLES, Arch, Manjaro, Alpine.
# Supported virtualization: KVM, QEMU, Xen, VMware, Hyper-V, VirtualBox,
# Proxmox (KVM + LXC), OpenVZ / Virtuozzo, LXC / LXD, Docker, bare metal.
OS_ID=""; OS_LIKE=""; OS_NAME=""; OS_VERSION=""; OS_FAMILY=""; PKG=""; ARCH="$(uname -m)"
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="${ID:-}"; OS_LIKE="${ID_LIKE:-}"; OS_NAME="${PRETTY_NAME:-${ID:-linux}}"; OS_VERSION="${VERSION_ID:-}"
fi
case " ${OS_ID} ${OS_LIKE} " in
  *ubuntu*|*debian*|*raspbian*|*linuxmint*|*pop*|*kali*) OS_FAMILY="debian" ;;
  *rhel*|*centos*|*fedora*|*rocky*|*almalinux*|*ol*|*amzn*) OS_FAMILY="rhel" ;;
  *suse*|*sles*|*opensuse*)                                OS_FAMILY="suse" ;;
  *arch*|*manjaro*|*endeavouros*)                          OS_FAMILY="arch" ;;
  *alpine*)                                                OS_FAMILY="alpine" ;;
esac
if   command -v apt-get >/dev/null 2>&1; then PKG="apt";    [ -n "$OS_FAMILY" ] || OS_FAMILY="debian"
elif command -v dnf     >/dev/null 2>&1; then PKG="dnf";    [ -n "$OS_FAMILY" ] || OS_FAMILY="rhel"
elif command -v yum     >/dev/null 2>&1; then PKG="yum";    [ -n "$OS_FAMILY" ] || OS_FAMILY="rhel"
elif command -v zypper  >/dev/null 2>&1; then PKG="zypper"; [ -n "$OS_FAMILY" ] || OS_FAMILY="suse"
elif command -v pacman  >/dev/null 2>&1; then PKG="pacman"; [ -n "$OS_FAMILY" ] || OS_FAMILY="arch"
elif command -v apk     >/dev/null 2>&1; then PKG="apk";    [ -n "$OS_FAMILY" ] || OS_FAMILY="alpine"
else
  echo "[err] no supported package manager found (apt/dnf/yum/zypper/pacman/apk)" >&2; exit 1
fi
command -v systemctl >/dev/null 2>&1 || { echo "[err] systemd is required (this OS does not use systemd)" >&2; exit 1; }

# Translate Debian package names (the project's canonical names) per family.
pkg_name() {
  local p="$1"
  case "$OS_FAMILY" in
    debian) printf '%s' "$p" ;;
    rhel)
      case "$p" in
        python3-venv) printf 'python3' ;;
        stunnel4) printf 'stunnel' ;;
        build-essential) printf 'gcc gcc-c++ make' ;;
        uuid-runtime) printf 'util-linux' ;;
        iproute2) printf 'iproute' ;;
        iputils-ping) printf 'iputils' ;;
        cron) printf 'cronie' ;;
        sqlite3) printf 'sqlite' ;;
        ssl-cert|ufw) : ;;
        *) printf '%s' "$p" ;;
      esac ;;
    suse)
      case "$p" in
        python3-venv) printf 'python3' ;;
        stunnel4) printf 'stunnel' ;;
        build-essential) printf 'gcc gcc-c++ make' ;;
        uuid-runtime) printf 'util-linux' ;;
        iproute2) printf 'iproute2' ;;
        iputils-ping) printf 'iputils' ;;
        cron) printf 'cron' ;;
        sqlite3) printf 'sqlite3' ;;
        ssl-cert|ufw) : ;;
        *) printf '%s' "$p" ;;
      esac ;;
    arch)
      case "$p" in
        python3|python3-venv) printf 'python' ;;
        python3-pip) printf 'python-pip' ;;
        stunnel4) printf 'stunnel' ;;
        build-essential) printf 'base-devel' ;;
        uuid-runtime) printf 'util-linux' ;;
        iputils-ping) printf 'iputils' ;;
        cron) printf 'cronie' ;;
        sqlite3) printf 'sqlite' ;;
        openssh-server) printf 'openssh' ;;
        ssl-cert) : ;;
        *) printf '%s' "$p" ;;
      esac ;;
    alpine)
      case "$p" in
        python3-venv) printf 'python3' ;;
        python3-pip) printf 'py3-pip' ;;
        stunnel4) printf 'stunnel' ;;
        build-essential) printf 'build-base' ;;
        uuid-runtime) printf 'util-linux' ;;
        iputils-ping) printf 'iputils' ;;
        cron) printf 'cronie' ;;
        sqlite3) printf 'sqlite' ;;
        openssh-server) printf 'openssh' ;;
        ssl-cert|ufw) : ;;
        *) printf '%s' "$p" ;;
      esac ;;
    *) printf '%s' "$p" ;;
  esac
}

pkg_update() {
  case "$PKG" in
    apt)    DEBIAN_FRONTEND=noninteractive apt-get update -y ;;
    dnf)    dnf -y makecache ;;
    yum)    yum -y makecache ;;
    zypper) zypper --non-interactive refresh ;;
    pacman) pacman -Sy --noconfirm ;;
    apk)    apk update ;;
  esac
}

pkg_install() {
  local want=() p mapped
  for p in "$@"; do
    mapped="$(pkg_name "$p")"
    [ -n "$mapped" ] && want+=($mapped)
  done
  [ ${#want[@]} -gt 0 ] || return 0
  case "$PKG" in
    apt)    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${want[@]}" ;;
    dnf)    dnf install -y "${want[@]}" ;;
    yum)    yum install -y "${want[@]}" ;;
    zypper) zypper --non-interactive install --no-recommends "${want[@]}" ;;
    pacman) pacman -S --needed --noconfirm "${want[@]}" ;;
    apk)    apk add --no-cache "${want[@]}" ;;
  esac
}

pkg_remove() {
  local want=() p mapped
  for p in "$@"; do mapped="$(pkg_name "$p")"; [ -n "$mapped" ] && want+=($mapped); done
  [ ${#want[@]} -gt 0 ] || return 0
  case "$PKG" in
    apt)    DEBIAN_FRONTEND=noninteractive apt-get purge -y "${want[@]}" ;;
    dnf)    dnf remove -y "${want[@]}" ;;
    yum)    yum remove -y "${want[@]}" ;;
    zypper) zypper --non-interactive remove "${want[@]}" ;;
    pacman) pacman -Rns --noconfirm "${want[@]}" ;;
    apk)    apk del "${want[@]}" ;;
  esac
}

# Node.js 22 LTS across families.
install_nodejs22() {
  case "$OS_FAMILY" in
    debian) curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && pkg_install nodejs ;;
    rhel)   curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - && pkg_install nodejs ;;
    suse)   zypper --non-interactive install nodejs22 npm22 2>/dev/null || zypper --non-interactive install nodejs npm ;;
    arch)   pacman -S --needed --noconfirm nodejs npm ;;
    alpine) apk add --no-cache nodejs npm ;;
  esac
}

# Firewall abstraction: ufw where present, firewalld on RHEL/SUSE, nftables or
# raw iptables as the last resort. Containers without NET_ADMIN are skipped.
FW=""
fw_detect() {
  if [ "${VIRT_CONTAINER:-0}" = "1" ] && ! iptables -L -n >/dev/null 2>&1; then FW="none"; return; fi
  if   command -v ufw       >/dev/null 2>&1; then FW="ufw"
  elif command -v firewall-cmd >/dev/null 2>&1; then FW="firewalld"
  elif command -v nft       >/dev/null 2>&1; then FW="nft"
  elif command -v iptables  >/dev/null 2>&1; then FW="iptables"
  else FW="none"; fi
}
fw_reset() {
  case "$FW" in
    ufw) ufw --force reset >/dev/null 2>&1 || true; ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null ;;
    firewalld) systemctl enable --now firewalld >/dev/null 2>&1 || true ;;
  esac
}
fw_allow() { # fw_allow <port> <protocol> <comment>
  local port="$1" proto="${2:-tcp}"
  case "$FW" in
    ufw)       ufw allow "$port"/"$proto" comment "${3:-grvpn}" >/dev/null 2>&1 || true ;;
    firewalld)
      firewall-cmd --permanent --add-port="$port"/"$proto" >/dev/null 2>&1 || true
      firewall-cmd --reload >/dev/null 2>&1 || true ;;
    nft|iptables)
      iptables -C INPUT -p "$proto" --dport "$port" -j ACCEPT 2>/dev/null || \
        iptables -I INPUT -p "$proto" --dport "$port" -j ACCEPT 2>/dev/null || true ;;
  esac
}
fw_allow_zivpn() { # fw_allow_zivpn <comment> — app dials the whole UDP hop range
  local comment="${1:-grvpn zivpn}"
  case "$FW" in
    ufw) ufw allow 6000:19999/udp comment "$comment" >/dev/null 2>&1 || true ;;
    firewalld)
      firewall-cmd --permanent --add-port=6000-19999/udp >/dev/null 2>&1 || true
      firewall-cmd --reload >/dev/null 2>&1 || true ;;
    nft|iptables)
      iptables -C INPUT -p udp --dport 6000:19999 -j ACCEPT 2>/dev/null || \
        iptables -I INPUT -p udp --dport 6000:19999 -j ACCEPT 2>/dev/null || true
      if command -v iptables-save >/dev/null 2>&1 && [ -d /etc/iptables ]; then
        iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
      fi ;;
  esac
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
fw_commit() {
  case "$FW" in
    ufw)       ufw --force enable >/dev/null 2>&1 || true ;;
    firewalld) firewall-cmd --reload >/dev/null 2>&1 || true ;;
    nft|iptables) command -v iptables-save >/dev/null 2>&1 && { mkdir -p /etc/iptables; iptables-save > /etc/iptables/rules.v4 2>/dev/null || true; } ;;
    none)      echo "[warn] no usable firewall backend on this platform — ports left to the provider firewall" >&2 ;;
  esac
}

# Virtualization detection. Container platforms (OpenVZ, LXC, Docker) cannot
# always load kernel modules or own the qdisc/conntrack tables, so the shaper
# and BBR steps degrade gracefully instead of aborting the install.
VIRT="unknown"; VIRT_CONTAINER=0
detect_virt() {
  if command -v systemd-detect-virt >/dev/null 2>&1; then
    VIRT="$(systemd-detect-virt 2>/dev/null || echo none)"
  elif [ -f /proc/vz/veinfo ]; then VIRT="openvz"
  elif grep -qa 'hypervisor' /proc/cpuinfo 2>/dev/null; then VIRT="vm"
  else VIRT="none"; fi
  case "$VIRT" in
    openvz|lxc|lxc-libvirt|docker|podman|systemd-nspawn|container-other) VIRT_CONTAINER=1 ;;
  esac
}
detect_virt
fw_detect


# ── Legacy shaper coexistence guard ──────────────────────────────────────────
# The old single-box stack shaped and IP-limited users from its own timer
# (autoscript-ip-limit). The node agent now owns tc/iptables end to end, so
# running both means two writers fighting over the same qdiscs and marks —
# which silently destroys speed limits. Disable the legacy path and say so.
if systemctl list-unit-files 2>/dev/null | grep -q '^autoscript-ip-limit'; then
  echo "[warn] legacy shaper autoscript-ip-limit detected — refusing to enable it alongside the node agent; disabling it now"
  systemctl disable --now autoscript-ip-limit.timer >/dev/null 2>&1 || true
  systemctl disable --now autoscript-ip-limit.service >/dev/null 2>&1 || true
fi



: "${NODE_ID:?NODE_ID env var required}"
: "${MASTER:?MASTER origin env var required}"
for panel_url in "$MASTER" "${MASTER_DIRECT:-}"; do
  [ -z "$panel_url" ] && continue
  case "$panel_url" in https://?*) ;; *) echo "[error] panel URLs must use HTTPS" >&2; exit 1 ;; esac
  panel_authority="${panel_url#https://}"; panel_authority="${panel_authority%%/*}"
  case "$panel_authority" in ""|*@*) echo "[error] invalid panel HTTPS authority" >&2; exit 1 ;; esac
done
: "${AGENT_PORT:=}"
: "${BEARER:=}"
: "${SHARED_SECRET:=}"
: "${EXPECTED_IP:=}"
# Public hostname that end users connect to on THIS node. When present we ask
# Let's Encrypt for a real certificate for it (via nginx webroot) and hand that
# cert to Xray + ZIVPN so TLS transports work without client warnings.
: "${VPN_DOMAIN:=}"
: "${PANEL_DOMAIN:=}"
: "${ACME_EMAIL:=}"
: "${ALLOWED_PANEL_IPS:=}"

# ─── style ───────────────────────────────────────────────────────────────────
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_BOLD=$'\033[1m'
  C_CYAN=$'\033[38;5;51m'; C_BLUE=$'\033[38;5;69m'
  C_GREEN=$'\033[38;5;42m'; C_YELLOW=$'\033[38;5;214m'
  C_RED=$'\033[38;5;203m'; C_MUTE=$'\033[38;5;244m'
  C_ACCENT=$'\033[38;5;213m'
else
  C_RESET=""; C_DIM=""; C_BOLD=""; C_CYAN=""; C_BLUE=""
  C_GREEN=""; C_YELLOW=""; C_RED=""; C_MUTE=""; C_ACCENT=""
fi

STEP_TOTAL=18
STEP_NUM=0
STEP_STARTED_AT=0
INSTALL_STARTED_AT=$(date +%s)

banner() {
  local short_id="${NODE_ID:0:12}"
  local host; host="$(hostname -s 2>/dev/null || echo node)"
  printf '\n'
  printf '%s╭──────────────────────────────────────────────────────────────╮%s\n' "$C_BLUE" "$C_RESET"
  printf '%s│%s  %sGRVPN%s  %s· node bootstrapper%s                                  %s│%s\n' \
    "$C_BLUE" "$C_RESET" "$C_BOLD$C_ACCENT" "$C_RESET" "$C_MUTE" "$C_RESET" "$C_BLUE" "$C_RESET"
  printf '%s│%s  %snode%s   %s%-48s%s %s│%s\n' \
    "$C_BLUE" "$C_RESET" "$C_MUTE" "$C_RESET" "$C_CYAN" "$short_id" "$C_RESET" "$C_BLUE" "$C_RESET"
  printf '%s│%s  %smaster%s %s%-48s%s %s│%s\n' \
    "$C_BLUE" "$C_RESET" "$C_MUTE" "$C_RESET" "$C_CYAN" "${MASTER:0:48}" "$C_RESET" "$C_BLUE" "$C_RESET"
  printf '%s│%s  %shost%s   %s%-48s%s %s│%s\n' \
    "$C_BLUE" "$C_RESET" "$C_MUTE" "$C_RESET" "$C_CYAN" "$host" "$C_RESET" "$C_BLUE" "$C_RESET"
  printf '%s╰──────────────────────────────────────────────────────────────╯%s\n\n' "$C_BLUE" "$C_RESET"
}

INSTALL_RUN_ID="$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
INSTALL_FINISHED=0
_json_str() {
  printf '%s' "$1" | sed -e 's/\x1b\[[0-9;]*m//g' -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037'
}
report_progress() {
  [ -n "${INSTALL_KEY:-}" ] && [ -n "${MASTER:-}" ] || return 0
  local status="$1" label="${2:-}" line="${3:-}" err="${4:-}"
  local lines="[]"
  [ -n "$line" ] && lines="[\"$(_json_str "$line")\"]"
  local body
  body="$(printf '{"runId":"%s","status":"%s","step":%d,"total":%d,"label":"%s","lines":%s,"error":"%s"}' \
    "$INSTALL_RUN_ID" "$status" "$STEP_NUM" "$STEP_TOTAL" "$(_json_str "$label")" "$lines" "$(_json_str "$err")")"
  curl -fsS --proto '=https' --max-time 4 -o /dev/null \
    -X POST "${MASTER%/}/api/public/node-install-progress/${NODE_ID}" \
    -H 'Content-Type: application/json' -H "X-Install-Key: ${INSTALL_KEY}" \
    --data "$body" >/dev/null 2>&1 || true
}
CURRENT_STEP_LABEL=""
step() {
  if [ "$STEP_STARTED_AT" -gt 0 ]; then
    local dt=$(( $(date +%s) - STEP_STARTED_AT ))
    printf '   %s✓ done%s %s(%ds)%s\n\n' "$C_GREEN" "$C_RESET" "$C_MUTE" "$dt" "$C_RESET"
  fi
  STEP_NUM=$((STEP_NUM + 1))
  STEP_STARTED_AT=$(date +%s)
  CURRENT_STEP_LABEL="$1"
  printf '%s┃%s %s[%d/%d]%s %s%s%s\n' \
    "$C_BLUE" "$C_RESET" "$C_DIM" "$STEP_NUM" "$STEP_TOTAL" "$C_RESET" "$C_BOLD" "$1" "$C_RESET"
  report_progress installing "$1" "[$STEP_NUM/$STEP_TOTAL] $1"
}

info()  { printf '   %s·%s %s\n' "$C_MUTE" "$C_RESET" "$1"; report_progress installing "$CURRENT_STEP_LABEL" "· $1"; }
warn()  { printf '   %s!%s %s\n' "$C_YELLOW" "$C_RESET" "$1" >&2; report_progress installing "$CURRENT_STEP_LABEL" "! $1"; }
fail()  { printf '\n   %s✗ %s%s\n' "$C_RED" "$1" "$C_RESET" >&2; report_progress installing "$CURRENT_STEP_LABEL" "✗ $1"; }
if ! declare -F die >/dev/null 2>&1; then
  die() { fail "$1"; exit 1; }
fi
_install_exit_trap() {
  local rc=$?
  if [ -n "${INSTALL_WORK_DIR:-}" ]; then
    rm -rf -- "$INSTALL_WORK_DIR"
  fi
  if [ -n "${NODE_ENV_TMP:-}" ]; then
    rm -f -- "$NODE_ENV_TMP"
  fi
  if [ "$INSTALL_FINISHED" -eq 0 ]; then
    if [ "$rc" -eq 0 ]; then
      report_progress success "$CURRENT_STEP_LABEL" "installer finished"
    else
      report_progress failed "$CURRENT_STEP_LABEL" "installer exited with code $rc" "step '$CURRENT_STEP_LABEL' failed (exit $rc)"
    fi
  fi
}
trap _install_exit_trap EXIT
report_progress installing "Starting installer" "installer started on $(hostname -s 2>/dev/null || echo node)"
close_last_step() {
  if [ "$STEP_STARTED_AT" -gt 0 ]; then
    local dt=$(( $(date +%s) - STEP_STARTED_AT ))
    printf '   %s✓ done%s %s(%ds)%s\n\n' "$C_GREEN" "$C_RESET" "$C_MUTE" "$dt" "$C_RESET"
    STEP_STARTED_AT=0
  fi
}

# Silence noisy tools but keep a fallback if something breaks.
run_quiet() {
  local logf; logf="$(mktemp)"
  if ! "$@" >"$logf" 2>&1; then
    printf '\n' >&2
    fail "command failed: $*"
    printf '%s' "$C_DIM" >&2; tail -n 40 "$logf" >&2; printf '%s\n' "$C_RESET" >&2
    while IFS= read -r _l; do report_progress installing "$CURRENT_STEP_LABEL" "  $_l"; done < <(tail -n 15 "$logf")
    rm -f "$logf"
    exit 1
  fi
  rm -f "$logf"
}

banner

# ─── phase 0 · domain wizard ─────────────────────────────────────────────────
# Domains are per-node now (the panel no longer holds a global VPN domain), so
# when they were not passed as env vars we ask for them interactively. Works
# under `curl … | bash` because we read from /dev/tty, and silently skips when
# no terminal is attached (unattended installs must pass the env vars).
_valid_host() { printf '%s' "$1" | grep -Eq '^(\*\.)?([a-zA-Z0-9]([-a-zA-Z0-9]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$'; }

# Re-runs (panel "Update" / reinstall) usually pass no VPN_DOMAIN/PANEL_DOMAIN.
# That made the node re-render every config against the raw IP and rewrite
# install-complete.json with empty domains, so the panel lost the domain for
# every remote node after an update. Recover what this box already knows
# before asking (or dying) — explicitly passed env vars still win.
if [ -z "${VPN_DOMAIN:-}" ] || [ -z "${PANEL_DOMAIN:-}" ]; then
  _prev_env_get() { sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" /etc/default/autoscript-node 2>/dev/null | tail -n1 || true; }
  _prev_json_get() { sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" /var/lib/autoscript-node/install-complete.json 2>/dev/null | tail -n1; }
  [ -n "${VPN_DOMAIN:-}" ]   || VPN_DOMAIN="$(_prev_env_get VPN_DOMAIN)"
  [ -n "${PANEL_DOMAIN:-}" ] || PANEL_DOMAIN="$(_prev_env_get PANEL_DOMAIN)"
  [ -n "${VPN_DOMAIN:-}" ]   || VPN_DOMAIN="$(_prev_json_get vpnDomain)"
  [ -n "${PANEL_DOMAIN:-}" ] || PANEL_DOMAIN="$(_prev_json_get panelDomain)"
  if [ -n "${VPN_DOMAIN:-}" ] || [ -n "${PANEL_DOMAIN:-}" ]; then
    printf '%s  reusing domains from the previous install (vpn=%s panel=%s)%s\n' \
      "$C_MUTE" "${VPN_DOMAIN:-none}" "${PANEL_DOMAIN:-none}" "$C_RESET"
  fi
fi

if [ -z "$PANEL_DOMAIN" ] || [ -z "$VPN_DOMAIN" ]; then
  if [ -e /dev/tty ]; then
    printf '%s  Domain setup%s %s(A records must already point to this server)%s\n\n' \
      "$C_BOLD$C_CYAN" "$C_RESET" "$C_MUTE" "$C_RESET"

    while [ -z "$PANEL_DOMAIN" ]; do
      printf '   %s1)%s Node panel domain %s(single host, e.g. it-mil01.node-example.net)%s\n' \
        "$C_BLUE" "$C_RESET" "$C_MUTE" "$C_RESET"
      printf '      %s> %s' "$C_CYAN" "$C_RESET"
      read -r PANEL_DOMAIN </dev/tty || true
      PANEL_DOMAIN="$(printf '%s' "${PANEL_DOMAIN:-}" | tr -d ' \t' | tr 'A-Z' 'a-z')"
      case "$PANEL_DOMAIN" in \*.*) printf '      %s! wildcard not allowed for the panel domain%s\n' "$C_YELLOW" "$C_RESET"; PANEL_DOMAIN="" ;; esac
      if [ -n "$PANEL_DOMAIN" ] && ! _valid_host "$PANEL_DOMAIN"; then
        printf '      %s! not a valid hostname%s\n' "$C_YELLOW" "$C_RESET"; PANEL_DOMAIN=""
      fi
    done

    if [ -z "$VPN_DOMAIN" ]; then
      printf '\n   %s2)%s Serve VPN traffic on the same domain (%s)? %s[Y/n]%s ' \
        "$C_BLUE" "$C_RESET" "$PANEL_DOMAIN" "$C_MUTE" "$C_RESET"
      read -r _same </dev/tty || true
      case "${_same:-y}" in
        [Nn]*)
          printf '\n      %sVPN domain format%s\n' "$C_BOLD" "$C_RESET"
          printf '      %s· single   it-mil01.edge-example.com%s\n' "$C_MUTE" "$C_RESET"
          printf '      %s· wildcard *.edge-example.com  (needs DNS-01 + acme.sh DNS API keys)%s\n' "$C_MUTE" "$C_RESET"
          while [ -z "$VPN_DOMAIN" ]; do
            printf '      %s> %s' "$C_CYAN" "$C_RESET"
            read -r VPN_DOMAIN </dev/tty || true
            VPN_DOMAIN="$(printf '%s' "${VPN_DOMAIN:-}" | tr -d ' \t' | tr 'A-Z' 'a-z')"
            if [ -n "$VPN_DOMAIN" ] && ! _valid_host "$VPN_DOMAIN"; then
              printf '      %s! use host.example.com or *.example.com%s\n' "$C_YELLOW" "$C_RESET"; VPN_DOMAIN=""
            fi
          done
          ;;
        *)
          # "Yes, same domain" MUST mean exactly that. Re-asking for a hostname
          # here (and then being handed the panel domain again) is what made the
          # wizard look like it was looping over the same two questions.
          VPN_DOMAIN="$PANEL_DOMAIN"
          printf '      %susing %s for VPN traffic as well%s\n' "$C_MUTE" "$VPN_DOMAIN" "$C_RESET"
          ;;
      esac
    fi
    printf '\n   %spanel%s %s%s%s   %svpn%s %s%s%s\n\n' \
      "$C_MUTE" "$C_RESET" "$C_CYAN" "$PANEL_DOMAIN" "$C_RESET" \
      "$C_MUTE" "$C_RESET" "$C_CYAN" "$VPN_DOMAIN" "$C_RESET"
  fi
fi
[ -z "$PANEL_DOMAIN" ] && die "PANEL_DOMAIN is required; refusing to replace it with another hostname"
[ -z "$VPN_DOMAIN" ] && die "VPN_DOMAIN is required; refusing to replace it with the panel hostname"

# A wildcard VPN domain can only be validated over DNS-01; remember that and
# keep a concrete hostname around for nginx server_name / config generation.
VPN_WILDCARD=0
case "$VPN_DOMAIN" in
  # Stay inside the VPN zone: the panel domain is the RPC/API host and must
  # never become the VPN hostname or the TLS cert subject.
  \*.*) VPN_WILDCARD=1; VPN_HOST="${PANEL_DOMAIN%%.*}.${VPN_DOMAIN#\*.}" ;;
  *)    VPN_HOST="$VPN_DOMAIN" ;;

esac
export VPN_DOMAIN PANEL_DOMAIN VPN_HOST VPN_WILDCARD



# ─── phase 1 · identity check ────────────────────────────────────────────────
step "Verifying server identity"
if [ -n "$EXPECTED_IP" ]; then
  info "expected public IP  ${C_CYAN}${EXPECTED_IP}${C_RESET}"
  DETECTED_IP=""
  for url in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
    DETECTED_IP="$(curl -4 -fsS --max-time 5 "$url" 2>/dev/null | tr -d '[:space:]' || true)"
    [ -n "$DETECTED_IP" ] && break
  done
  if [ -z "$DETECTED_IP" ] && command -v ip >/dev/null 2>&1; then
    if ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -qx "$EXPECTED_IP"; then
      DETECTED_IP="$EXPECTED_IP"
    fi
  fi
  if [ -z "$DETECTED_IP" ]; then
    fail "could not determine this server's public IP — refusing to install."
    warn "check outbound network, or unset EXPECTED_IP to override."
    exit 4
  fi
  info "this server        ${C_CYAN}${DETECTED_IP}${C_RESET}"
  if [ "$DETECTED_IP" != "$EXPECTED_IP" ]; then
    printf '\n'
    printf '   %s╭─ WRONG SERVER ──────────────────────────────────────────╮%s\n' "$C_RED" "$C_RESET"
    printf '   %s│%s  expected  %s%s%s\n' "$C_RED" "$C_RESET" "$C_BOLD" "$EXPECTED_IP" "$C_RESET"
    printf '   %s│%s  detected  %s%s%s\n' "$C_RED" "$C_RESET" "$C_BOLD" "$DETECTED_IP" "$C_RESET"
    printf '   %s╰─────────────────────────────────────────────────────────╯%s\n' "$C_RED" "$C_RESET"
    warn "you pasted the install command onto the wrong machine."
    warn "cleaning up any partial files — nothing has been installed."
    rm -f /tmp/agent.tgz /etc/default/autoscript-node 2>/dev/null || true
    rm -rf /opt/autoscript-node 2>/dev/null || true
    rm -f /etc/systemd/system/autoscript-node.service \
          /etc/systemd/system/autoscript-node-logclean.service \
          /etc/systemd/system/autoscript-node-logclean.timer 2>/dev/null || true
    systemctl daemon-reload 2>/dev/null || true
    printf '\n   %sSSH into %s%s%s and run the command there instead.%s\n\n' \
      "$C_YELLOW" "$C_BOLD" "$EXPECTED_IP" "$C_RESET$C_YELLOW" "$C_RESET"
    exit 5
  fi
  info "identity verified ${C_GREEN}✓${C_RESET}"
else
  info "no expected IP pinned — skipping identity check"
fi

# ─── phase 2 · agent port ────────────────────────────────────────────────────
step "Selecting agent port"
REQUESTED_AGENT_PORT="$AGENT_PORT"
EXISTING_AGENT_PORT=""
if [ -f /etc/default/autoscript-node ]; then
  EXISTING_AGENT_PORT="$(grep -E '^AGENT_PORT=' /etc/default/autoscript-node | tail -n1 | cut -d= -f2- || true)"
fi
valid_port() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
PORT_SOURCE=""
if valid_port "$REQUESTED_AGENT_PORT"; then AGENT_PORT="$REQUESTED_AGENT_PORT"; PORT_SOURCE="panel"
elif valid_port "$EXISTING_AGENT_PORT";  then AGENT_PORT="$EXISTING_AGENT_PORT";  PORT_SOURCE="existing config"
else AGENT_PORT="4001"; PORT_SOURCE="default"; fi
info "agent port         ${C_CYAN}:${AGENT_PORT}${C_RESET} ${C_MUTE}(${PORT_SOURCE})${C_RESET}"

# Pre-flight: verify the panel-chosen port is actually free on THIS box. The
# panel's registry only knows about ports it handed out — an unrelated service
# (another panel, a docker publish, a customer daemon) can already own it, and
# the agent would then fail to bind with a bare "address already in use".
port_listener() {
  # Prints the process holding tcp/$1, empty when free. Ignores our own agent.
  if command -v ss >/dev/null 2>&1; then
    ss -ltnpH 2>/dev/null | awk -v p=":$1\$" '$4 ~ p { print $NF }' | head -n1
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN -Fc 2>/dev/null | grep '^c' | head -n1 | cut -c2-
  fi
}
HOLDER="$(port_listener "$AGENT_PORT")"
case "$HOLDER" in
  *autoscript-node*|*grvpn*) HOLDER="" ;;  # our own agent from a previous run
esac
if [ -n "$HOLDER" ]; then
  warn "port ${AGENT_PORT} is already in use by: ${HOLDER}"
  # Reuse the panel's allocation band so the fallback stays inside a range the
  # panel considers valid, and report it back on handshake/heartbeat.
  FALLBACK=""
  i=0
  while [ "$i" -lt 60 ]; do
    CAND=$(( 20000 + (RANDOM % 40000) ))
    case "$CAND" in 8443|8880|8080|2053|2083|2087|2096) i=$((i+1)); continue ;; esac
    if [ -z "$(port_listener "$CAND")" ]; then FALLBACK="$CAND"; break; fi
    i=$((i+1))
  done
  if [ -z "$FALLBACK" ]; then
    warn "could not find a free agent port on this box — free ${AGENT_PORT} and re-run"
    exit 6
  fi
  AGENT_PORT="$FALLBACK"
  PORT_SOURCE="auto (panel port busy)"
  warn "falling back to port ${AGENT_PORT} — the panel is updated on handshake"
fi

# gRPC control plane port. The panel derives it as AGENT_PORT+1 (see
# grpcPortFor in the panel), so this is a convention, not a negotiation: keep
# the two in lockstep. When that port is taken the agent still starts, it just
# never binds gRPC and every call stays on HTTPS.
GRPC_PORT=$(( AGENT_PORT + 1 ))
if [ -n "$(port_listener "$GRPC_PORT")" ]; then
  case "$(port_listener "$GRPC_PORT")" in
    *autoscript-node*|*grvpn*|*python*) : ;;                # our own listener
    *) warn "port ${GRPC_PORT} is busy — heavy RPC will stay on HTTPS" ;;
  esac
fi
info "grpc port          ${C_CYAN}:${GRPC_PORT}${C_RESET} ${C_MUTE}(HTTP/2 + gzip, panel IPs only)${C_RESET}"


# ─── phase 3 · reset previous agent ─────────────────────────────────────────
step "Resetting previous agent (if any)"
systemctl stop autoscript-node autoscript-node-ssh-ws autoscript-node-logclean.timer 2>/dev/null || true
systemctl reset-failed autoscript-node 2>/dev/null || true
# Drop any previous completion marker: the node counts as "installing" again
# until this run finishes every phase.
rm -f /var/lib/autoscript-node/install-complete.json 2>/dev/null || true
info "clean slate"

# ─── phase 4 · OS dependencies ───────────────────────────────────────────────
step "Installing OS packages"
info "platform ${OS_NAME:-linux} (${OS_FAMILY}/${PKG}) on ${ARCH} · virtualization ${VIRT}"

# ─── cloud / distro compatibility (AWS, Google Cloud, Oracle, Azure, …) ────
# Stock cloud images differ in ways that silently break a VPN install:
#   * RHEL-family images (Oracle Linux, Rocky, Alma, CentOS Stream, RHEL,
#     Amazon Linux) ship without EPEL, so stunnel/fail2ban/etc. are missing;
#   * SELinux in enforcing mode blocks nginx/xray/stunnel on custom ports;
#   * raw iptables rules are lost on reboot where netfilter-persistent does
#     not exist (everything that is not Debian/Ubuntu);
#   * the provider's own firewall (security group / VCN list / VPC rule) is
#     outside the VM, so the operator must open ports there too.
_cc_say() { if declare -F info >/dev/null; then info "$1"; else say "$1"; fi; }
CLOUD_PROVIDER="generic"
cloud_detect() {
  local v=""; v="$(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name /sys/class/dmi/id/chassis_asset_tag /sys/class/dmi/id/bios_vendor 2>/dev/null | tr '[:upper:]' '[:lower:]')"
  case "$v" in
    *amazon*|*ec2*)              CLOUD_PROVIDER="aws" ;;
    *google*)                    CLOUD_PROVIDER="gcp" ;;
    *oraclecloud*|*oracle*)      CLOUD_PROVIDER="oracle" ;;
    *microsoft*)                 CLOUD_PROVIDER="azure" ;;
    *digitalocean*)              CLOUD_PROVIDER="digitalocean" ;;
    *hetzner*)                   CLOUD_PROVIDER="hetzner" ;;
    *vultr*)                     CLOUD_PROVIDER="vultr" ;;
    *linode*|*akamai*)           CLOUD_PROVIDER="linode" ;;
    *alibaba*|*aliyun*)          CLOUD_PROVIDER="alibaba" ;;
  esac
}
cloud_compat() {
  cloud_detect
  local major="${OS_VERSION%%.*}"
  if [ "${OS_FAMILY:-}" = "rhel" ]; then
    case "${OS_ID:-}" in
      amzn) : ;;  # Amazon Linux 2023 has no EPEL; its own repos carry what we need
      ol)
        pkg_install "oracle-epel-release-el${major}" >/dev/null 2>&1 || pkg_install epel-release >/dev/null 2>&1 || true
        command -v dnf >/dev/null 2>&1 && dnf config-manager --set-enabled "ol${major}_codeready_builder" >/dev/null 2>&1 || true ;;
      rhel)
        command -v subscription-manager >/dev/null 2>&1 && subscription-manager repos --enable "codeready-builder-for-rhel-${major}-$(uname -m)-rpms" >/dev/null 2>&1 || true
        rpm -q epel-release >/dev/null 2>&1 || dnf install -y "https://dl.fedoraproject.org/pub/epel/epel-release-latest-${major}.noarch.rpm" >/dev/null 2>&1 || true ;;
      fedora) : ;;
      *)
        pkg_install epel-release >/dev/null 2>&1 || true
        command -v dnf >/dev/null 2>&1 && { dnf config-manager --set-enabled crb >/dev/null 2>&1 || dnf config-manager --set-enabled powertools >/dev/null 2>&1 || true; } ;;
    esac
    _cc_say "extra package repositories enabled for ${OS_ID:-rhel} ${OS_VERSION}"
  fi
  # SELinux: allow proxying, then go permissive — xray/stunnel/agent bind
  # operator-chosen ports that no stock policy labels.
  if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce 2>/dev/null)" = "Enforcing" ]; then
    setsebool -P httpd_can_network_connect 1 >/dev/null 2>&1 || true
    setsebool -P httpd_can_network_relay 1 >/dev/null 2>&1 || true
    setenforce 0 >/dev/null 2>&1 || true
    [ -f /etc/selinux/config ] && sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config
    _cc_say "SELinux set to permissive (custom VPN ports are not in the stock policy)"
  fi
  # Ensure a ping binary exists (latency probes) and iptables is present.
  command -v ping >/dev/null 2>&1 || pkg_install iputils-ping >/dev/null 2>&1 || pkg_install iputils >/dev/null 2>&1 || true
  command -v iptables >/dev/null 2>&1 || pkg_install iptables >/dev/null 2>&1 || pkg_install iptables-nft >/dev/null 2>&1 || true
  case "$CLOUD_PROVIDER" in
    aws)    _cc_say "AWS detected — also open the VPN ports in the instance Security Group" ;;
    gcp)    _cc_say "Google Cloud detected — also allow the VPN ports in a VPC firewall rule" ;;
    oracle) _cc_say "Oracle Cloud detected — also add ingress rules to the VCN Security List / NSG" ;;
    azure)  _cc_say "Azure detected — also allow the VPN ports in the Network Security Group" ;;
    alibaba) _cc_say "Alibaba Cloud detected — also allow the VPN ports in the Security Group" ;;
  esac
}
# Boot-time restore for raw iptables rules on distros without
# netfilter-persistent (RHEL family, Amazon Linux, SUSE, Arch, …).
iptables_persist_unit() {
  [ -d /run/systemd/system ] || return 0
  systemctl list-unit-files netfilter-persistent.service >/dev/null 2>&1 && \
    systemctl list-unit-files netfilter-persistent.service 2>/dev/null | grep -q netfilter-persistent && return 0
  local rs; rs="$(command -v iptables-restore || echo /usr/sbin/iptables-restore)"
  local rs6; rs6="$(command -v ip6tables-restore || echo /usr/sbin/ip6tables-restore)"
  cat > /etc/systemd/system/grvpn-iptables-restore.service <<UNIT
[Unit]
Description=Restore GRVPN iptables rules
Before=network-pre.target
Wants=network-pre.target
After=firewalld.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c '[ -s /etc/iptables/rules.v4 ] && ${rs} -n /etc/iptables/rules.v4 || true'
ExecStart=/bin/sh -c '[ -s /etc/iptables/rules.v6 ] && ${rs6} -n /etc/iptables/rules.v6 || true'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable grvpn-iptables-restore.service >/dev/null 2>&1 || true
}
cloud_compat
iptables_persist_unit
[ "$VIRT_CONTAINER" = "1" ] && warn "container virtualization (${VIRT}) — kernel shaping/BBR may be limited by the host"
info "refreshing package index"
run_quiet pkg_update
info "installing curl jq socat cron nginx stunnel4 python3 python3-venv python3-pip iptables iproute2 openssl wireguard-tools iputils-ping ca-certificates"
# iputils-ping is required by the agent's net.probe RPC (latency / jitter /
# loss). Minimal cloud images ship without it, which made every quality probe
# return "ping binary not installed" and the node look degraded.
run_quiet pkg_install \
  curl jq socat cron nginx stunnel4 python3 python3-venv python3-pip iptables iproute2 openssl \
  wireguard-tools iputils-ping ca-certificates


# ─── phase 4b · clock sync (NTP) ─────────────────────────────────────────────
# Bug 3: every panel->node RPC is HMAC-signed with a +/-5 minute timestamp
# window. A fresh VPS without NTP drifts enough to 401 EVERY request, which
# looks exactly like "the node RPC API never responds". Time sync is therefore
# a hard install step, not an optional nicety.
step "Synchronising clock (NTP)"
ntp_ok=0
if command -v timedatectl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^systemd-timesyncd'; then
  systemctl enable --now systemd-timesyncd >/dev/null 2>&1 || true
  timedatectl set-ntp true >/dev/null 2>&1 || true
  systemctl is-active --quiet systemd-timesyncd && ntp_ok=1
fi
if [ "$ntp_ok" != "1" ]; then
  run_quiet pkg_install chrony || true
  for unit in chrony chronyd; do
    systemctl enable --now "$unit" >/dev/null 2>&1 || true
    systemctl is-active --quiet "$unit" && ntp_ok=1 && break
  done
fi
if [ "$ntp_ok" = "1" ]; then
  # Give the daemon a moment to make the first correction before we sign
  # anything (pairing below is itself an HMAC-signed request).
  for _ in 1 2 3 4 5; do
    timedatectl status 2>/dev/null | grep -qiE 'System clock synchronized: yes|NTP synchronized: yes' && break
    sleep 1
  done
  info "time sync active ($(date -u '+%Y-%m-%d %H:%M:%SZ') UTC)"
else
  warn "no NTP client active — signed panel RPC will fail if this clock drifts >5 min"
  warn "fix with: apt-get install -y chrony && systemctl enable --now chronyd"
fi
close_last_step


# ─── phase 5 · layout + agent code ───────────────────────────────────────────
step "Fetching agent code"
install -d -m 0755 /opt/autoscript-node
install -d -m 0700 /etc/autoscript/mtls
install -d -m 0755 /var/log/autoscript
info "downloading agent tarball"
# CDN-proof download: cache-busted + no-cache, payload validated as a real
# gzip tar, and retried at the origin when the edge answers with a challenge /
# login page or a stale cached copy. Same logic as scripts/fetch-release.sh
# (inlined because the installer runs before the release exists on the box).
INSTALL_WORK_DIR="$(mktemp -d)"
_is_release() {
  [ -s "$1" ] || return 1
  [ "$(head -c 2 "$1" | od -An -tx1 | tr -d ' \n')" = "1f8b" ] || return 1
  tar -tzf "$1" >/dev/null 2>&1
}
_dl_release() {
  _host="$(printf '%s' "$MASTER" | sed -E 's#^[a-z]+://##i; s#[:/].*$##')"
  for _base in "${MASTER%/}" ${MASTER_DIRECT:+"${MASTER_DIRECT%/}"}; do
    _n=0
    while [ "$_n" -lt 3 ]; do
      _n=$((_n + 1))
      rm -f -- "$INSTALL_WORK_DIR/agent.tgz"
      set --
      if [ -n "${PANEL_ORIGIN_IP:-}" ] && [ "$_n" -eq 3 ] && [ -n "$_host" ]; then
        set -- --resolve "${_host}:443:${PANEL_ORIGIN_IP}" --resolve "${_host}:80:${PANEL_ORIGIN_IP}"
        info "retrying download directly at origin ${PANEL_ORIGIN_IP} (CDN bypassed)"
      fi
      curl --proto '=https' --proto-redir '=https' -fsSL --max-time 300 --max-filesize 50000000 --connect-timeout 20 "$@" \
        -H 'Cache-Control: no-cache, no-store, max-age=0' -H 'Pragma: no-cache' \
        -H 'Accept: application/gzip, application/octet-stream' \
        -H 'User-Agent: reignovax-node-installer' \
        "${_base}/api/public/node-agent.tar.gz?nocache=$(date +%s)-$$-${_n}" -o "$INSTALL_WORK_DIR/agent.tgz" || true
      _is_release "$INSTALL_WORK_DIR/agent.tgz" && return 0
      warn "release payload from ${_base} was not a valid archive (CDN page, login screen or stale cache) — attempt ${_n}/3"
      sleep 3
    done
  done
  return 1
}
_dl_release || die "could not download the agent release from $MASTER — if the panel is behind a CDN or a login screen, set MASTER_DIRECT=https://<origin-host> or PANEL_ORIGIN_IP=<origin ip> and re-run"
mkdir -m 0700 "$INSTALL_WORK_DIR/src"
python3 - "$INSTALL_WORK_DIR/agent.tgz" "$INSTALL_WORK_DIR/src" <<'PY'
import pathlib
import sys
import tarfile

with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    if len(members) > 3000 or sum(m.size for m in members) > 50_000_000:
        sys.exit("Agent bundle exceeds the size limit")
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts or "\\" in member.name:
            sys.exit("Invalid path in agent bundle")
        if not (member.isfile() or member.isdir()):
            sys.exit("Unsupported file type in agent bundle")
        member.mode &= 0o755
        member.uid = member.gid = 0
        member.uname = member.gname = ""
    options = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
    archive.extractall(sys.argv[2], members=members, **options)
PY
AGENT_SRC="$INSTALL_WORK_DIR/src"
[ -f "$AGENT_SRC/agent/main.py" ] && [ -f "$AGENT_SRC/VERSION" ] || die "Agent bundle is incomplete"
cp -a "$AGENT_SRC/." /opt/autoscript-node/
info "extracted to /opt/autoscript-node (version $(cat /opt/autoscript-node/VERSION))"

# ─── phase 5b · self-signed TLS cert for the agent listener ─────────────────
# Panel↔node RPC MUST be encrypted on the wire. We generate a self-signed
# cert here (no public CA involved) and post its SHA-256 fingerprint to the
# panel via handshake — the panel pins that fingerprint and refuses to talk
# to any cert that doesn't match. Effectively equivalent to mTLS-style
# pinning without CA plumbing.
CERT_PATH="/etc/autoscript/mtls/server.crt"
KEY_PATH="/etc/autoscript/mtls/server.key"
if [ ! -s "$CERT_PATH" ] || [ ! -s "$KEY_PATH" ]; then
  info "generating self-signed TLS cert for the agent"
  # RSA-4096/SHA-512 works across OpenSSL and gRPC/BoringSSL. Preserve
  # existing pins; do not replace certificates during upgrades.
  openssl req -x509 -nodes -sha512 -newkey rsa:4096 \
    -keyout "$KEY_PATH" -out "$CERT_PATH" -days 3650 \
    -subj "/CN=grvpn-node-${NODE_ID}" \
    -addext "subjectAltName=DNS:grvpn-node,IP:127.0.0.1" \
    >/dev/null 2>&1
else
  info "reusing existing TLS cert"
fi
chmod 600 "$KEY_PATH"; chmod 644 "$CERT_PATH"
FINGERPRINT="$(openssl dgst -sha256 -hex < "$CERT_PATH" | awk '{print $NF}')"
info "server cert fingerprint ${C_CYAN}${FINGERPRINT:0:24}…${C_RESET}"


# ─── phase 6 · python runtime ────────────────────────────────────────────────
step "Preparing Python runtime"
if [ ! -x /opt/autoscript-node/venv/bin/python ]; then
  rm -rf /opt/autoscript-node/venv
  python3 -m venv /opt/autoscript-node/venv
fi
if [ ! -x /opt/autoscript-node/venv/bin/python ]; then
  fail "failed to create /opt/autoscript-node/venv/bin/python"
  exit 3
fi
info "venv ready at /opt/autoscript-node/venv"
/opt/autoscript-node/venv/bin/python -m ensurepip --upgrade >/dev/null 2>&1 || true
run_quiet /opt/autoscript-node/venv/bin/python -m pip install --upgrade pip
if [ -f /opt/autoscript-node/requirements.txt ]; then
  info "installing pinned requirements"
  run_quiet /opt/autoscript-node/venv/bin/python -m pip install -r /opt/autoscript-node/requirements.txt
else
  info "installing baseline requirements"
  run_quiet /opt/autoscript-node/venv/bin/python -m pip install \
    'fastapi>=0.110' 'uvicorn[standard]>=0.29' 'httpx>=0.27' 'psutil>=5.9' 'pydantic>=2.6' 'websockets>=12' 'grpcio>=1.60' 'cryptography>=42'
fi

# ─── phase 6b · VPN services (Xray + ZIVPN + SSH) ───────────────────────────
# The whole point of pairing a node is that it actually terminates user
# traffic. Install the three data-plane services here so the agent has
# something to reconcile against as soon as the panel pushes users.
#   · SSH      — already native, we just harden sshd_config a bit
#   · Xray     — official installer, systemd unit `xray`
#   · ZIVPN    — upstream binary + systemd unit `zivpn`
# All are idempotent: re-running the installer will not reinstall or
# clobber configs that already exist.
step "Installing VPN services (SSH · Xray · ZIVPN · WireGuard)"

# --- SSH: ensure sshd is running and allows password logins for provisioned
#     accounts. We don't touch key-only setups the operator has hardened.
# NOTE: `set -o pipefail` + a pipe reader that exits early (grep -q / awk exit)
# makes `systemctl` die on SIGPIPE and takes the whole script down under
# `set -e`. Buffer the unit list once, then match against the variable.
UNIT_FILES="$(systemctl list-unit-files 2>/dev/null || true)"
SSH_UNIT="$(printf '%s\n' "$UNIT_FILES" | awk '/^(ssh|sshd)\.service/ {print $1}' | sed -n 1p || true)"
if [ -n "$SSH_UNIT" ]; then
  systemctl enable --now "$SSH_UNIT" >/dev/null 2>&1 || true
  info "ssh          ${C_GREEN}ok${C_RESET} ${C_MUTE}(${SSH_UNIT})${C_RESET}"
else
  run_quiet pkg_install openssh-server
  systemctl enable --now ssh >/dev/null 2>&1 || true
  info "ssh          ${C_GREEN}installed${C_RESET}"
fi

# --- Xray: install via the official script if missing. The agent writes
#     /usr/local/etc/xray/config.json on user sync, so we only need the
#     binary + systemd unit here.
if command -v xray >/dev/null 2>&1; then
  info "xray         ${C_GREEN}already installed${C_RESET} ${C_MUTE}($(xray version 2>/dev/null | awk 'NR==1{print $2}'))${C_RESET}"
else
  info "xray         downloading official installer"
  if run_quiet bash -c 'curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh | bash -s -- install'; then
    info "xray         ${C_GREEN}installed${C_RESET}"
  else
    warn "xray install failed — agent will retry on demand"
  fi
fi

# A present binary does NOT imply a present unit: a manually installed xray, a
# masked unit, or an official installer that only dropped the binary all end up
# as "xray version" working while systemd says
# "Unit xray.service could not be found" — the service is then simply never
# started and the panel reports it down. Own the base unit here; the tuning
# drop-in below layers on top of it.
systemctl unmask xray >/dev/null 2>&1 || true
if command -v xray >/dev/null 2>&1 && [ ! -f /etc/systemd/system/xray.service ] \
   && [ ! -f /lib/systemd/system/xray.service ] && [ ! -f /usr/lib/systemd/system/xray.service ]; then
  cat >/etc/systemd/system/xray.service <<'XUNIT'
[Unit]
Description=Xray Service
Documentation=https://github.com/xtls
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
  systemctl daemon-reload >/dev/null 2>&1 || true
  info "xray unit    ${C_GREEN}created${C_RESET} ${C_MUTE}(systemd unit was missing)${C_RESET}"
fi
systemctl enable xray >/dev/null 2>&1 || true
# Refresh the cached unit list — it was captured before xray was installed, so
# the tuning drop-in below would otherwise be skipped on every fresh install.
UNIT_FILES="$(systemctl list-unit-files 2>/dev/null || true)"


# Xray with no readable config file does NOT fail loudly: it falls back to
# "Using config from STDIN" and then sits there with an empty/invalid config,
# so every inbound is dead while systemd still reports the unit as running.
# That happened on re-installs, because the seed config was only written on the
# fresh-install branch above. Always guarantee a valid config exists.
install -d -m 0755 /usr/local/etc/xray
if [ ! -s /usr/local/etc/xray/config.json ] || ! (command -v xray >/dev/null 2>&1 && xray run -test -config /usr/local/etc/xray/config.json >/dev/null 2>&1); then
  printf '%s\n' '{"log":{"loglevel":"warning","access":"/var/log/xray/access.log","error":"/var/log/xray/error.log"},"inbounds":[],"outbounds":[{"protocol":"freedom","tag":"direct"}]}' \
    > /usr/local/etc/xray/config.json
  chmod 0644 /usr/local/etc/xray/config.json
  info "xray config  ${C_GREEN}seeded${C_RESET} ${C_MUTE}(agent will overwrite on first user sync)${C_RESET}"
fi


# --- ZIVPN: upstream releases a static binary. Install it once + register a
#     systemd unit that reads /etc/zivpn/config.json (agent-managed).
if [ ! -x /usr/local/bin/zivpn ]; then
  info "zivpn        downloading binary"
  ARCH="$(uname -m)"; case "$ARCH" in x86_64|amd64) ZARCH=amd64 ;; aarch64|arm64) ZARCH=arm64 ;; *) ZARCH="" ;; esac
  # Upstream has renamed the release asset several times; try every known name
  # (and the hysteria-based build ZIVPN ships) instead of giving up on the first 404.
  zivpn_fetch() {
    for url in \
      "https://github.com/zahidbd2/udp-zivpn/releases/latest/download/udp-zivpn-linux-${ZARCH}" \
      "https://github.com/zahidbd2/udp-zivpn/releases/download/udp-zivpn_1.4.9/udp-zivpn-linux-${ZARCH}" \
      "https://github.com/zahidbd2/zi-vpn/releases/latest/download/zivpn-linux-${ZARCH}" \
      "https://github.com/zahidbd2/zivpn/releases/latest/download/zivpn-linux-${ZARCH}" \
      "https://raw.githubusercontent.com/zahidbd2/udp-zivpn/main/zivpn-linux-${ZARCH}"
    do
      if curl -fsSL --connect-timeout 10 --max-time 120 "$url" -o /usr/local/bin/zivpn 2>/dev/null \
         && [ -s /usr/local/bin/zivpn ] && head -c 4 /usr/local/bin/zivpn | grep -q ELF; then
        chmod +x /usr/local/bin/zivpn
        return 0
      fi
      rm -f /usr/local/bin/zivpn
    done
    return 1
  }
  if [ -z "$ZARCH" ] || ! zivpn_fetch; then
    warn "zivpn download failed for arch ${ARCH:-unknown} — skipping"
  fi
fi
if [ -x /usr/local/bin/zivpn ]; then
    install -d -m 0755 /etc/zivpn
  if [ ! -f /etc/zivpn/config.json ]; then
    zivpn_unused="__grvpn_disabled_$(openssl rand -hex 24)"
    (umask 077; cat >/etc/zivpn/config.json <<ZCFG
{ "listen": ":5667", "cert": "/etc/zivpn/zivpn.crt", "key": "/etc/zivpn/zivpn.key", "obfs": "zivpn", "auth": { "mode": "passwords", "config": ["$zivpn_unused", "$zivpn_unused"] } }
ZCFG
    )
  fi
    if [ ! -f /etc/zivpn/zivpn.crt ]; then
      openssl req -x509 -nodes -sha384 -newkey ec:<(openssl ecparam -name secp384r1) \
        -keyout /etc/zivpn/zivpn.key -out /etc/zivpn/zivpn.crt -days 3650 \
        -subj "/CN=zivpn-${NODE_ID}" >/dev/null 2>&1 || true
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
    # ZIVPN is UDP-only. A default-deny firewall previously opened only TCP,
    # leaving a healthy daemon unreachable from every client. The app dials the
    # whole 6000-19999 UDP range, so open it and redirect that range to the
    # listener immediately instead of waiting for the first agent account push.
    fw_allow 5667 udp "zivpn UDP"
    fw_allow_zivpn "zivpn UDP"
    zivpn_hop_rules "$(zivpn_listen_port)"
    systemctl daemon-reload
    systemctl enable zivpn >/dev/null 2>&1 || true
    info "zivpn        ${C_GREEN}installed${C_RESET}"
fi

# --- WireGuard / AmneziaWG --------------------------------------------------
#     The panel's local node installs both automatically; customer protocol
#     and server assignment stay in the web panel. Remote nodes retain choices.
#     Unattended remote runs use INSTALL_WIREGUARD /
#     INSTALL_AMNEZIAWG (1/0); re-runs (panel "Update") reuse the previous
#     choice saved in /etc/default/autoscript-node, so updates never prompt.
#     Server keys and AmneziaWG obfuscation values are generated ONCE and kept
#     across reinstalls, so customers' configs keep working. The agent adds and
#     removes peers live; this block only creates the interface.
_wg_prev() { sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" /etc/default/autoscript-node 2>/dev/null | tail -n1 || true; }
[ -n "${INSTALL_WIREGUARD:-}" ] || INSTALL_WIREGUARD="$(_wg_prev INSTALL_WIREGUARD)"
[ -n "${INSTALL_AMNEZIAWG:-}" ] || INSTALL_AMNEZIAWG="$(_wg_prev INSTALL_AMNEZIAWG)"
[ -n "${WG_PORT:-}" ]  || WG_PORT="$(_wg_prev WG_PORT)"
[ -n "${AWG_PORT:-}" ] || AWG_PORT="$(_wg_prev AWG_PORT)"
WG_PORT="${WG_PORT:-51820}"
AWG_PORT="${AWG_PORT:-51821}"
_wg_ask() { # _wg_ask <question> <default 1|0>  -> prints 1 or 0
  local ans="" hint="[Y/n]"
  [ "$2" = "1" ] || hint="[y/N]"
  printf '   %s?%s %s %s%s%s ' "$C_CYAN" "$C_RESET" "$1" "$C_MUTE" "$hint" "$C_RESET" >/dev/tty 2>/dev/null || true
  read -r ans </dev/tty 2>/dev/null || ans=""
  case "${ans:-}" in
    [Yy]*) echo 1 ;;
    [Nn]*) echo 0 ;;
    *)     echo "$2" ;;
  esac
}
# A real terminal, not just a /dev/tty node: panel-triggered updates run
# without one and must never install a new VPN type on their own.
_wg_has_tty() { ( : </dev/tty ) 2>/dev/null; }
# Local installs also override previously saved opt-outs, so retrying an older
# local installation makes both customer account types available without prompts.
if [ "${AUTOSCRIPT_LOCAL_NODE:-0}" = "1" ] || [ "${NODE_ID:-}" = "local-01" ]; then
  INSTALL_WIREGUARD=1
  INSTALL_AMNEZIAWG=1
fi
if [ -z "${INSTALL_WIREGUARD:-}" ]; then
  if _wg_has_tty; then
    printf '\n   %sWireGuard / AmneziaWG%s %s(customers connect with the WireGuard or Amnezia app)%s\n' \
      "$C_BOLD$C_CYAN" "$C_RESET" "$C_MUTE" "$C_RESET" >/dev/tty 2>/dev/null || true
    INSTALL_WIREGUARD="$(_wg_ask "Install WireGuard on this server?" 1)"
  else
    INSTALL_WIREGUARD=0
  fi
fi
if [ -z "${INSTALL_AMNEZIAWG:-}" ]; then
  if _wg_has_tty; then
    INSTALL_AMNEZIAWG="$(_wg_ask "Install AmneziaWG (WireGuard that is harder to block) on this server?" 1)"
  else
    INSTALL_AMNEZIAWG=0
  fi
fi

_wg_rand() { # _wg_rand <min> <max>
  local lo="$1" hi="$2" r
  r="$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')"
  echo $(( lo + r % (hi - lo + 1) ))
}

wg_iface_setup() { # wg_iface_setup <tool> <iface> <conf> <port> <net> <unit> <label> <is_awg>
  local tool="$1" iface="$2" conf="$3" port="$4" net="$5" unit="$6" label="$7" is_awg="$8"
  if ! command -v "$tool" >/dev/null 2>&1; then
    warn "$(printf '%-12s' "$label") ${tool} tool missing — skipping"
    return 0
  fi
  install -d -m 0700 "$(dirname "$conf")"
  if [ ! -s "$conf" ]; then
    local priv extra=""
    priv="$("$tool" genkey 2>/dev/null || true)"
    if [ -z "$priv" ]; then
      warn "$(printf '%-12s' "$label") could not generate a server key — skipping"
      return 0
    fi
    if [ "$is_awg" = "1" ]; then
      local s1 s2 h1 h2 h3 h4
      s1="$(_wg_rand 15 120)"; s2="$(_wg_rand 15 120)"
      [ $((s1 + 56)) -ne "$s2" ] || s2=$((s2 + 1))
      h1="$(_wg_rand 5 2147483647)"; h2="$(_wg_rand 5 2147483647)"
      h3="$(_wg_rand 5 2147483647)"; h4="$(_wg_rand 5 2147483647)"
      extra="Jc = $(_wg_rand 4 8)
Jmin = 40
Jmax = 70
S1 = $s1
S2 = $s2
H1 = $h1
H2 = $h2
H3 = $h3
H4 = $h4"
    fi
    umask 077
    cat >"$conf" <<WGCONF
# Managed by the GRVPN node installer. Peers are added live by the node agent.
[Interface]
PrivateKey = $priv
Address = ${net}.0.1/16
ListenPort = $port
MTU = 1420
$extra
PostUp = WAN=\$(ip route show default | awk '{print \$5; exit}'); iptables -t nat -A POSTROUTING -s ${net}.0.0/16 -o "\$WAN" -j MASQUERADE; iptables -I FORWARD -i %i -j ACCEPT; iptables -I FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t mangle -A FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
PostDown = WAN=\$(ip route show default | awk '{print \$5; exit}'); iptables -t nat -D POSTROUTING -s ${net}.0.0/16 -o "\$WAN" -j MASQUERADE; iptables -D FORWARD -i %i -j ACCEPT; iptables -D FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t mangle -D FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
WGCONF
    chmod 600 "$conf"
    umask 022
  else
    # Keep the existing keys; only follow a changed listen port.
    sed -i "s/^ListenPort *=.*/ListenPort = $port/" "$conf" 2>/dev/null || true
  fi
  fw_allow "$port" udp "$label"
  systemctl enable "$unit" >/dev/null 2>&1 || true
  systemctl restart "$unit" >/dev/null 2>&1 || true
  if [ -e "/sys/class/net/$iface" ]; then
    info "$(printf '%-12s' "$label")${C_GREEN}active${C_RESET} ${C_MUTE}(udp ${port})${C_RESET}"
  else
    warn "$(printf '%-12s' "$label")interface did not come up — recent log:"
    printf '%s' "$C_DIM"; journalctl -u "$unit" -n 8 --no-pager 2>/dev/null || true; printf '%s\n' "$C_RESET"
  fi
}

wg_iface_off() { # wg_iface_off <unit> <label>
  if systemctl is-enabled --quiet "$1" 2>/dev/null || systemctl is-active --quiet "$1" 2>/dev/null; then
    systemctl disable --now "$1" >/dev/null 2>&1 || true
    info "$(printf '%-12s' "$2")${C_MUTE}turned off (not selected)${C_RESET}"
  fi
}

if [ "$INSTALL_WIREGUARD" = "1" ] || [ "$INSTALL_AMNEZIAWG" = "1" ]; then
  mkdir -p /etc/sysctl.d 2>/dev/null || true
  printf 'net.ipv4.ip_forward = 1\n' >/etc/sysctl.d/99-grvpn-wireguard.conf 2>/dev/null || true
  sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
fi

if [ "$INSTALL_WIREGUARD" = "1" ]; then
  command -v wg >/dev/null 2>&1 || pkg_install wireguard-tools >/dev/null 2>&1 || true
  modprobe wireguard >/dev/null 2>&1 || true
  wg_iface_setup wg grvpn-wg /etc/wireguard/grvpn-wg.conf "$WG_PORT" 10.66 \
    wg-quick@grvpn-wg "wireguard" 0
else
  wg_iface_off wg-quick@grvpn-wg "wireguard"
fi

if [ "$INSTALL_AMNEZIAWG" = "1" ]; then
  if ! command -v awg >/dev/null 2>&1; then
    if [ "$PKG" = "apt" ]; then
      info "amneziawg    installing (builds a kernel module, can take a few minutes)"
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        software-properties-common gnupg ca-certificates "linux-headers-$(uname -r)" >/dev/null 2>&1 || true
      if [ "${OS_ID:-}" = "ubuntu" ] && command -v add-apt-repository >/dev/null 2>&1; then
        add-apt-repository -y ppa:amnezia/ppa >/dev/null 2>&1 || true
      else
        # Debian: Amnezia's Ubuntu PPA (focal series) with its signing key.
        install -d -m 0755 /etc/apt/keyrings
        if gpg --batch --no-default-keyring --keyring /etc/apt/keyrings/amnezia.gpg \
             --keyserver hkps://keyserver.ubuntu.com --recv-keys 57290828 >/dev/null 2>&1; then
          printf 'deb [signed-by=/etc/apt/keyrings/amnezia.gpg] https://ppa.launchpadcontent.net/amnezia/ppa/ubuntu focal main\n' \
            >/etc/apt/sources.list.d/amnezia.list
        fi
      fi
      DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null 2>&1 || true
      DEBIAN_FRONTEND=noninteractive apt-get install -y amneziawg >/dev/null 2>&1 \
        || DEBIAN_FRONTEND=noninteractive apt-get install -y amneziawg-dkms amneziawg-tools >/dev/null 2>&1 || true
    else
      warn "amneziawg    automatic install is only available on Ubuntu/Debian — skipping"
    fi
  fi
  modprobe amneziawg >/dev/null 2>&1 || true
  wg_iface_setup awg grvpn-awg /etc/amnezia/amneziawg/grvpn-awg.conf "$AWG_PORT" 10.67 \
    awg-quick@grvpn-awg "amneziawg" 1
else
  wg_iface_off awg-quick@grvpn-awg "amneziawg"
fi

# --- Telegram MTProto proxy (optional, chosen per server) ---------------------
#     Same rules as WireGuard: INSTALL_MTPROTO=1/0 for unattended runs, the
#     previous choice is reused by updates. The node agent owns the config
#     (users, port, fake-TLS domain, ad tag) from the panel; this block only
#     creates the service user, the unit and a first safe config.
[ -n "${INSTALL_MTPROTO:-}" ] || INSTALL_MTPROTO="$(_wg_prev INSTALL_MTPROTO)"
[ -n "${MTPROTO_PORT:-}" ]    || MTPROTO_PORT="$(_wg_prev MTPROTO_PORT)"
MTPROTO_PORT="${MTPROTO_PORT:-9443}"
if [ -z "${INSTALL_MTPROTO:-}" ]; then
  if [ "${AUTOSCRIPT_LOCAL_NODE:-0}" = "1" ] || [ "${NODE_ID:-}" = "local-01" ]; then
    INSTALL_MTPROTO=1
  elif _wg_has_tty; then
    printf '\n   %sTelegram MTProto proxy%s %s(customers connect straight from the Telegram app)%s\n' \
      "$C_BOLD$C_CYAN" "$C_RESET" "$C_MUTE" "$C_RESET" >/dev/tty 2>/dev/null || true
    INSTALL_MTPROTO="$(_wg_ask "Install Telegram MTProto proxy on this server?" 1)"
  else
    INSTALL_MTPROTO=0
  fi
fi
if [ "$INSTALL_MTPROTO" = "1" ]; then
  if [ ! -f /opt/autoscript-node/mtproto/mtprotoproxy.py ]; then
    warn "mtproto      proxy files missing from this release — skipping"
    INSTALL_MTPROTO=0
  fi
fi
if [ "$INSTALL_MTPROTO" = "1" ]; then
  getent group grvpn-mtproto >/dev/null 2>&1 || groupadd --system grvpn-mtproto >/dev/null 2>&1 || true
  id -u grvpn-mtproto >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin -g grvpn-mtproto grvpn-mtproto >/dev/null 2>&1 || true
  install -d -m 0750 -o root -g grvpn-mtproto /etc/grvpn-mtproto
  if [ ! -s /etc/grvpn-mtproto/config.py ]; then
    # No customers yet: one unguessable placeholder user, never shown anywhere.
    cat >/etc/grvpn-mtproto/config.py <<MTPCONF
# Managed by the GRVPN node agent. Do not edit; the panel rewrites it.
PORT = ${MTPROTO_PORT}
USERS = {'_idle': '$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')'}
MODES = {'classic': False, 'secure': False, 'tls': True}
TLS_DOMAIN = 'www.google.com'
METRICS_PORT = 9785
METRICS_LISTEN_ADDR_IPV4 = '127.0.0.1'
METRICS_LISTEN_ADDR_IPV6 = None
METRICS_WHITELIST = ['127.0.0.1']
STATS_PRINT_PERIOD = 86400
MTPCONF
  else
    sed -i "s/^PORT = .*/PORT = ${MTPROTO_PORT}/" /etc/grvpn-mtproto/config.py 2>/dev/null || true
  fi
  chown root:grvpn-mtproto /etc/grvpn-mtproto/config.py 2>/dev/null || true
  chmod 0640 /etc/grvpn-mtproto/config.py 2>/dev/null || true
  touch /etc/grvpn-mtproto/enabled
  # The proxy runs unprivileged: it must traverse the tree and read code + venv.
  chmod 0755 /opt/autoscript-node 2>/dev/null || true
  chmod -R u+rwX,go+rX /opt/autoscript-node/mtproto /opt/autoscript-node/venv 2>/dev/null || true
  install -m 0644 /opt/autoscript-node/systemd/autoscript-mtproto.service /etc/systemd/system/
  fw_allow "$MTPROTO_PORT" tcp "mtproto"
  systemctl daemon-reload
  systemctl enable autoscript-mtproto >/dev/null 2>&1 || true
  systemctl restart autoscript-mtproto >/dev/null 2>&1 || true
  sleep 2
  if systemctl is-active --quiet autoscript-mtproto; then
    info "$(printf '%-12s' "mtproto")${C_GREEN}active${C_RESET} ${C_MUTE}(tcp ${MTPROTO_PORT})${C_RESET}"
  else
    warn "$(printf '%-12s' "mtproto")did not start — recent log:"
    printf '%s' "$C_DIM"; journalctl -u autoscript-mtproto -n 8 --no-pager 2>/dev/null || true; printf '%s\n' "$C_RESET"
  fi
else
  rm -f /etc/grvpn-mtproto/enabled 2>/dev/null || true
  if systemctl is-enabled --quiet autoscript-mtproto 2>/dev/null || systemctl is-active --quiet autoscript-mtproto 2>/dev/null; then
    systemctl disable --now autoscript-mtproto >/dev/null 2>&1 || true
    info "$(printf '%-12s' "mtproto")${C_MUTE}turned off (not selected)${C_RESET}"
  fi
fi


# ─── phase 6b-2 · kernel + service network tuning ───────────────────────────
# The same optimisation set we run on the panel, applied to every node so Xray
# and SSH behave the same everywhere. All writes are idempotent (single drop-in
# files overwritten on re-run) and never touch operator-owned sysctl files.
step "Applying network optimisations (BBR · fq · limits)"

# Containers (LXC/OpenVZ) and hardened images mount /etc/modules-load.d and
# /etc/sysctl.d read-only. Persisting the tuning there is a nice-to-have, not a
# requirement — runtime sysctl/tc still applies — so never abort or warn loudly.
RO_SKIPPED=""
write_conf() { # write_conf <path> <content>
  local p="$1" body="$2" dir
  dir="$(dirname "$p")"
  mkdir -p "$dir" 2>/dev/null || true
  if [ -w "$dir" ] && printf '%s' "$body" >"$p" 2>/dev/null; then
    return 0
  fi
  RO_SKIPPED="${RO_SKIPPED}${RO_SKIPPED:+, }$(basename "$p")"
  return 0
}

modprobe tcp_bbr >/dev/null 2>&1 || true
write_conf /etc/modules-load.d/autoscript-bbr.conf 'tcp_bbr
'

# Per-user limit enforcement needs the access log dir, tc/HTB and the IFB
# device (used to shape a client's uplink). All best effort + idempotent.
mkdir -p /var/log/xray /var/lib/autoscript-node
touch /var/log/xray/access.log /var/log/xray/error.log 2>/dev/null || true
chmod 0755 /var/log/xray 2>/dev/null || true
chmod 0600 /var/log/xray/access.log /var/log/xray/error.log 2>/dev/null || true
modprobe ifb numifbs=1 >/dev/null 2>&1 || true
modprobe sch_htb >/dev/null 2>&1 || true
modprobe act_mirred >/dev/null 2>&1 || true
# Identity-based shaping: cls_fw classifies by firewall mark, act_connmark
# restores the connection mark on ingress (tc ingress runs before netfilter),
# and xt_connmark/xt_owner let us tag SSH traffic by its Linux owner. Without
# these the per-account speed cap silently falls back to address matching,
# which never bites for CDN-fronted or IPv6 clients.
modprobe cls_fw >/dev/null 2>&1 || true
modprobe act_connmark >/dev/null 2>&1 || true
modprobe xt_connmark >/dev/null 2>&1 || true
modprobe xt_owner >/dev/null 2>&1 || true
modprobe sch_fq_codel >/dev/null 2>&1 || true
write_conf /etc/modules-load.d/autoscript-shaping.conf 'ifb
sch_htb
act_mirred
cls_fw
act_connmark
xt_connmark
xt_owner
sch_fq_codel
'



SYSCTL_BODY="$(cat <<'SYSCTL'

# managed by autoscript-node installer — changes are overwritten on re-run
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

net.core.rmem_max = 134217728
net.core.wmem_max = 134217728
net.core.rmem_default = 1048576
net.core.wmem_default = 1048576
net.core.optmem_max = 262144
net.ipv4.tcp_rmem = 4096 1048576 134217728
net.ipv4.tcp_wmem = 4096 1048576 134217728
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384

net.core.somaxconn = 65535
net.core.netdev_max_backlog = 250000
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_syncookies = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_max_tw_buckets = 1440000
net.ipv4.tcp_fastopen = 3
net.ipv4.tcp_mtu_probing = 1
net.ipv4.tcp_slow_start_after_idle = 0
# Don't cache per-destination congestion metrics: one bad sample otherwise
# makes every later connection start slow and ramp up again.
net.ipv4.tcp_no_metrics_save = 1
# Do not set tcp_notsent_lowat: low values throttle Xray/nginx upload streams.
# Keep the default advertised receive-window scale; negative values can
# under-advertise the receive window and cap client upload into nginx/Xray.
net.ipv4.tcp_adv_win_scale = 1
net.ipv4.tcp_moderate_rcvbuf = 1
net.ipv4.tcp_timestamps = 1
net.ipv4.tcp_sack = 1
net.ipv4.tcp_dsack = 1
net.ipv4.ip_local_port_range = 10240 65000

net.ipv4.tcp_keepalive_time = 120
net.ipv4.tcp_keepalive_intvl = 20
net.ipv4.tcp_keepalive_probes = 3

net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.netfilter.nf_conntrack_max = 1048576

fs.file-max = 1048576
fs.inotify.max_user_instances = 8192
SYSCTL
)"
write_conf /etc/sysctl.d/99-autoscript-node.conf "$SYSCTL_BODY
"


if command -v ip >/dev/null 2>&1; then
  while read -r route; do
    [ -n "$route" ] || continue
    echo "$route" | grep -q ' initcwnd ' && continue
    ip route change $route initcwnd "${SHAPE_INITCWND:-40}" initrwnd "${SHAPE_INITCWND:-40}" >/dev/null 2>&1 || true
  done <<EOFROUTES
$(ip route show default 2>/dev/null)
EOFROUTES
fi

# When /etc/sysctl.d was read-only the drop-in never landed, so `sysctl
# --system` would not see our keys. Apply them from a tmp copy instead: the
# tuning is live for this boot even if it cannot be persisted.
if [ -n "$RO_SKIPPED" ]; then
  printf '%s\n' "$SYSCTL_BODY" >/tmp/autoscript-node-sysctl.conf 2>/dev/null || true
  sysctl -p /tmp/autoscript-node-sysctl.conf >/dev/null 2>&1 || true
fi

if sysctl --system >/dev/null 2>&1; then
  CC_NOW="$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo unknown)"
  info "sysctl       ${C_GREEN}applied${C_RESET} ${C_MUTE}(cc=${CC_NOW})${C_RESET}"
else
  warn "sysctl apply reported errors — some keys unsupported on this kernel"
fi
if [ -n "$RO_SKIPPED" ]; then
  info "persistence  ${C_MUTE}skipped (read-only /etc): ${RO_SKIPPED} — tuning active until reboot${C_RESET}"
fi


# Larger initial congestion/receive window on the default route: without it
# every connection starts at ~10 packets and doubles each RTT, which is the
# "speed slowly climbs to the plan rate" effect. The agent re-applies this on
# start because route attributes are not persistent across reboots.
DEF_ROUTE="$(ip route show default 2>/dev/null | head -n1)"
if [ -n "$DEF_ROUTE" ] && ! printf '%s' "$DEF_ROUTE" | grep -q initcwnd; then
  if ip route change $DEF_ROUTE initcwnd 40 initrwnd 40 >/dev/null 2>&1; then
    info "initcwnd     ${C_GREEN}40${C_RESET} ${C_MUTE}(default route)${C_RESET}"
  else
    warn "initcwnd tuning skipped — kernel refused route change"
  fi
fi

cat >/etc/security/limits.d/99-autoscript-node.conf <<'LIMITS'
*    soft nofile 1048576
*    hard nofile 1048576
root soft nofile 1048576
root hard nofile 1048576
*    soft nproc  65535
*    hard nproc  65535
LIMITS
install -d -m 0755 /etc/systemd/system.conf.d
cat >/etc/systemd/system.conf.d/99-autoscript-limits.conf <<'SDLIM'
[Manager]
DefaultLimitNOFILE=1048576
DefaultLimitNPROC=65535
SDLIM

if printf '%s\n' "$UNIT_FILES" | grep -q '^xray\.service'; then
  install -d -m 0755 /etc/systemd/system/xray.service.d
  cat >/etc/systemd/system/xray.service.d/99-autoscript-tuning.conf <<'XOVR'
[Service]
LimitNOFILE=1048576
LimitNPROC=65535
Restart=always
RestartSec=2
# Speed limits depend on Xray stamping SO_MARK on the sockets it opens for a
# capped account (see node/agent/services/xray_config.py). Setting SO_MARK
# requires CAP_NET_ADMIN, and the upstream xray unit runs as `nobody` with only
# CAP_NET_BIND_SERVICE — so the mark was silently dropped, tc never matched the
# user's traffic, and a "2 Mbps" account speed-tested at line rate. Run as root
# with CAP_NET_ADMIN so the mark (and therefore the shaper) actually applies.
User=root
Group=root
UMask=0022
LogsDirectory=xray
LogsDirectoryMode=0755
ExecStartPre=+/usr/bin/install -d -m 0755 /var/log/xray
ExecStartPre=+/usr/bin/touch /var/log/xray/access.log /var/log/xray/error.log
ExecStartPre=+/usr/bin/chmod 0600 /var/log/xray/access.log /var/log/xray/error.log
ReadWritePaths=/var/log/xray
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
NoNewPrivileges=false
# Never let xray fall back to "Using config from STDIN": pin the config path
# explicitly and close stdin, so a missing/renamed config fails the unit loudly
# instead of starting a silent no-inbound instance.
StandardInput=null
ExecStartPre=/usr/local/bin/xray run -test -config /usr/local/etc/xray/config.json
ExecStart=
ExecStart=/usr/local/bin/xray run -config /usr/local/etc/xray/config.json

XOVR
  info "xray tuning  ${C_GREEN}applied${C_RESET}"
fi


SSHD_TUNE=/etc/ssh/sshd_config.d/99-autoscript-node.conf
if [ -d /etc/ssh/sshd_config.d ] && grep -qs 'sshd_config.d' /etc/ssh/sshd_config; then
  # OpenSSH keeps the FIRST value seen for a keyword and reads drop-ins in
  # lexical order, so a cloud image's 50-cloud-init.conf ("PasswordAuthentication
  # no") beats our 99-* file and every panel account is refused despite a
  # correct password. Comment those out before writing our tuning.
  for f in /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf; do
    [ -f "$f" ] || continue
    case "$f" in *grvpn*|*autoscript*) continue;; esac
    sed -i -E 's/^[[:space:]]*(PasswordAuthentication|KbdInteractiveAuthentication|ChallengeResponseAuthentication|UsePAM)[[:space:]]+([Nn][Oo])[[:space:]]*$/# disabled by autoscript-node installer: \1 \2/' "$f"
  done
  cat >"$SSHD_TUNE" <<'SSHTUNE'
# managed by autoscript-node installer
# Every node MUST answer SSH on 22 — the panel hands out :22 for direct SSH and
# every fronted port (nginx WS/TLS, stunnel) proxies back into 127.0.0.1:22.
Port 22
AddressFamily any
ListenAddress 0.0.0.0
ListenAddress ::
UseDNS no
GSSAPIAuthentication no
TCPKeepAlive yes
ClientAliveInterval 30
ClientAliveCountMax 4
Compression no
MaxStartups 256:30:1024
MaxSessions 128
AllowTcpForwarding yes
PermitTunnel yes
# Tunnel/injector apps (HTTP Injector, HTTP Custom, OpenVPN-over-SSH proxy,
# NapsternetV, …) open a plain SSH session and then only ask for a SOCKS/port
# forward. Keep both forwarding modes and no forced command so the payload can
# ride the session, and give slow mobile handshakes time to finish.
GatewayPorts yes
PermitOpen any
PermitTTY yes
LoginGraceTime 120
MaxAuthTries 6
PasswordAuthentication yes
KbdInteractiveAuthentication yes
PermitRootLogin prohibit-password
IPQoS lowdelay throughput
SSHTUNE
  if sshd -t >/dev/null 2>&1; then
    systemctl reload "${SSH_UNIT:-ssh}" >/dev/null 2>&1 || systemctl restart "${SSH_UNIT:-ssh}" >/dev/null 2>&1 || true
    info "ssh tuning   ${C_GREEN}applied${C_RESET}"
  else
    rm -f "$SSHD_TUNE"
    warn "sshd rejected tuning drop-in — reverted, ssh left untouched"
  fi
else
  warn "sshd_config.d not honoured — skipping ssh tuning"
fi

systemctl daemon-reload >/dev/null 2>&1 || true
# `restart` on a disabled/never-started unit leaves it stopped after the next
# reboot, and silently does nothing when the unit is missing. Enable + start,
# then say so loudly if it did not come up.
systemctl enable --now xray >/dev/null 2>&1 || true
systemctl restart xray >/dev/null 2>&1 || true
if ! systemctl is-active --quiet xray; then
  warn "xray is not running — see: journalctl -u xray -n 50 --no-pager"
fi


# ─── phase 6c · public TLS certificate for this node (nginx + Let's Encrypt) ──
# Every node terminates its own user traffic, so every node needs its OWN cert
# for its OWN hostname — the panel's cert is useless here. nginx serves the
# ACME http-01 webroot on :80 and acme.sh issues/renews the cert. The result is
# installed to a stable path that Xray and ZIVPN both read.
step "Issuing public TLS certificate"
TLS_DIR="/etc/autoscript/tls"
install -d -m 0755 "$TLS_DIR"
CERT_LOG="/var/log/autoscript/cert.log"
: >"$CERT_LOG"
CERT_DOMAIN="$VPN_DOMAIN"
# Never fall back to PANEL_DOMAIN: that is the RPC/API hostname, so issuing the
# VPN cert for it silently served clients a cert for the wrong name.

# Wildcard certs need DNS-01. Without acme.sh DNS API credentials we cannot
# validate one over nginx/http-01, so fall back to this node's concrete host.
if [ "${VPN_WILDCARD:-0}" = "1" ] && [ -z "${DNS_API:-}" ]; then
  warn "wildcard ${CERT_DOMAIN} needs DNS-01 (set DNS_API=dns_cf + provider keys) — issuing for ${VPN_HOST} instead"
  CERT_DOMAIN="$VPN_HOST"
fi


# Extra VPN hostnames this node must also terminate TLS for — per-protocol /
# per-transport domain overrides configured in the panel. Comma or space
# separated, e.g. EXTRA_DOMAINS="ws.sg.example.com,grpc.sg.example.com".
SAN_DOMAINS="$CERT_DOMAIN"
# Do NOT automatically add PANEL_DOMAIN here. That is the node API/RPC hostname,
# not the customer VPN hostname. Adding it to the ACME order makes wildcard VPN
# certs fail when the API domain lives in a different DNS zone. The RPC listener
# is already protected by its own self-signed cert + panel pinning.
for d in $(printf '%s' "${EXTRA_DOMAINS:-}" | tr ',;' '  '); do
  case " $SAN_DOMAINS " in *" $d "*) ;; *) SAN_DOMAINS="$SAN_DOMAINS $d" ;; esac
done
SAN_DOMAINS="$(printf '%s' "$SAN_DOMAINS" | xargs || true)"
ACME_D_ARGS=""
for d in $SAN_DOMAINS; do ACME_D_ARGS="$ACME_D_ARGS -d $d"; done
[ -n "${EXTRA_DOMAINS:-}" ] && info "extra SAN hosts ${C_CYAN}${SAN_DOMAINS}${C_RESET}"

if [ -z "$CERT_DOMAIN" ]; then
  warn "no VPN_DOMAIN passed — falling back to a self-signed cert for TLS transports"
else
  info "certificate domain ${C_CYAN}${CERT_DOMAIN}${C_RESET}"
fi

# --- nginx: ACME webroot + a harmless default page so port 80 is never blank.
# If ANY other vhost on this box already owns the default server, do NOT claim
# `default_server` again — nginx refuses to start with a duplicate default on
# 0.0.0.0:80. Checking only the panel file missed renamed/extra vhosts, which is
# exactly what broke local-node installs.
_defsrv_taken() {
  local f
  for f in /etc/nginx/nginx.conf /etc/nginx/conf.d/*.conf /etc/nginx/sites-enabled/*; do
    [ -f "$f" ] || continue
    case "$f" in */grvpn-node.conf|*/sites-enabled/default) continue ;; esac
    grep -Eq '^[[:space:]]*listen[^;#]*default_server' "$f" && return 0
  done
  return 1
}
rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true
if _defsrv_taken; then NODE_DEFSRV=""; else NODE_DEFSRV=" default_server"; fi
export NODE_DEFSRV

install -d -m 0755 /var/www/acme
cat >/etc/nginx/conf.d/grvpn-node.conf <<NGX
server {
    listen 80${NODE_DEFSRV};
    listen [::]:80${NODE_DEFSRV};
    server_name ${SAN_DOMAINS:-_};


    # ACME http-01 challenge (used by acme.sh for issue + auto-renew).
    location /.well-known/acme-challenge/ {
        root /var/www/acme;
        default_type text/plain;
    }

    # Anything else looks like a plain site to scanners.
    location / {
        return 200 'ok';
        add_header Content-Type text/plain;
    }
    access_log /var/log/nginx/grvpn-node.access.log;
    error_log  /var/log/nginx/grvpn-node.error.log crit;
}
NGX
rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true
if ! nginx -t >>"$CERT_LOG" 2>&1 && [ -n "$NODE_DEFSRV" ] &&
   grep -qi 'duplicate default server' "$CERT_LOG"; then
  warn "another vhost already owns default_server — rewriting the node vhost without it"
  NODE_DEFSRV=""; export NODE_DEFSRV
  sed -i -E 's/^([[:space:]]*listen[[:space:]]+(\[::\]:)?80) default_server;/\1;/' \
    /etc/nginx/conf.d/grvpn-node.conf
fi
if nginx -t >>"$CERT_LOG" 2>&1; then
  systemctl enable nginx >/dev/null 2>&1 || true
  systemctl restart nginx >/dev/null 2>&1 || true
  info "nginx        ${C_GREEN}config ok${C_RESET} ${C_MUTE}(:80 acme webroot)${C_RESET}"
else
  warn "nginx config test failed — see ${CERT_LOG}"
  printf '%s' "$C_DIM"; tail -n 12 "$CERT_LOG"; printf '%s\n' "$C_RESET"
fi


FULLCHAIN="$TLS_DIR/fullchain.pem"
CERTKEY="$TLS_DIR/privkey.pem"
CERT_KIND="self-signed"

if [ -n "$CERT_DOMAIN" ]; then
  # Install acme.sh once (tiny shell client, no python deps, auto cron renew).
  if [ ! -x /root/.acme.sh/acme.sh ]; then
    info "acme.sh      installing client"
    if curl -fsSL https://get.acme.sh 2>>"$CERT_LOG" | sh -s email="${ACME_EMAIL:-admin@${CERT_DOMAIN}}" >>"$CERT_LOG" 2>&1; then
      info "acme.sh      ${C_GREEN}installed${C_RESET}"
    else
      warn "acme.sh install failed — see ${CERT_LOG}"
    fi
  else
    info "acme.sh      ${C_GREEN}already installed${C_RESET}"
  fi

  if [ -x /root/.acme.sh/acme.sh ]; then
    /root/.acme.sh/acme.sh --set-default-ca --server letsencrypt >>"$CERT_LOG" 2>&1 || true
    # Reuse an existing cert when acme.sh already holds one for this domain
    # that is valid for more than 30 days — no point asking the CA again
    # (and it keeps us far away from Let's Encrypt rate limits on reinstalls).
    EXISTING_CER=""
    for p in "/root/.acme.sh/${CERT_DOMAIN}_ecc/fullchain.cer" "/root/.acme.sh/${CERT_DOMAIN}/fullchain.cer"; do
      [ -s "$p" ] && { EXISTING_CER="$p"; break; }
    done
    if [ -n "$EXISTING_CER" ] && openssl x509 -in "$EXISTING_CER" -checkend 2592000 >/dev/null 2>&1; then
      info "certificate  ${C_GREEN}existing cert is still valid${C_RESET} ${C_MUTE}(reusing, no new request)${C_RESET}"
    else
      if [ "${VPN_WILDCARD:-0}" = "1" ]; then
        ISSUE_ARGS="--dns ${DNS_API} $ACME_D_ARGS"
        ISSUE_DESC="dns-01 via ${DNS_API}"
      else
        ISSUE_ARGS="$ACME_D_ARGS -w /var/www/acme"
        ISSUE_DESC="http-01 via nginx"
      fi
      info "requesting certificate for ${C_CYAN}${CERT_DOMAIN}${C_RESET} ${C_MUTE}(${ISSUE_DESC})${C_RESET}"
      if /root/.acme.sh/acme.sh --issue $ISSUE_ARGS --keylength ec-384 >>"$CERT_LOG" 2>&1; then
        info "issue        ${C_GREEN}success${C_RESET}"
      else
        # A previous run that crashed mid-way leaves the domain registered in
        # acme.sh, so a plain --issue exits with "domain already exists / skip,
        # next renewal is ...". If the VPS has no usable cert on disk for this
        # domain, that skip is wrong — force a fresh order exactly once.
        HAVE_CER=""
        for p in "/root/.acme.sh/${CERT_DOMAIN}_ecc/fullchain.cer" "/root/.acme.sh/${CERT_DOMAIN}/fullchain.cer"; do
          [ -s "$p" ] && openssl x509 -in "$p" -checkend 86400 >/dev/null 2>&1 && { HAVE_CER="$p"; break; }
        done
        if [ -z "$HAVE_CER" ]; then
          info "issue        ${C_MUTE}no cert on this VPS — retrying with --force${C_RESET}"
          if /root/.acme.sh/acme.sh --issue --force $ISSUE_ARGS --keylength ec-384 >>"$CERT_LOG" 2>&1; then
            info "issue        ${C_GREEN}success (forced)${C_RESET}"
          else
            warn "issue did not complete (domain may not point here yet) — see logs below"
          fi
        else
          info "issue        ${C_GREEN}cert already present${C_RESET} ${C_MUTE}(skip re-order)${C_RESET}"
        fi
      fi
    fi


    # Install/renew hook works for both a fresh issue and an existing cert.
    # NOTE: acme.sh returns non-zero when the reload command fails (e.g. zivpn
    # is not installed), even though the cert files were written fine — so the
    # reload cmd always ends with `true` and we judge success by inspecting the
    # installed certificate instead of the exit code.
    /root/.acme.sh/acme.sh --install-cert -d "$CERT_DOMAIN" --ecc \
         --fullchain-file "$FULLCHAIN" \
         --key-file "$CERTKEY" \
         --reloadcmd "nginx -t >/dev/null 2>&1 && systemctl reload nginx >/dev/null 2>&1 || true; systemctl restart xray >/dev/null 2>&1 || true; systemctl restart zivpn >/dev/null 2>&1 || true; true" \
         >>"$CERT_LOG" 2>&1 || true
    SUBJ_CN="$(openssl x509 -in "$FULLCHAIN" -noout -subject 2>/dev/null | sed 's/.*CN *= *//;s/,.*//')"
    ISSUER_CN="$(openssl x509 -in "$FULLCHAIN" -noout -issuer 2>/dev/null | sed 's/.*CN *= *//;s/,.*//')"
    if [ -s "$FULLCHAIN" ] && [ -s "$CERTKEY" ] && [ -n "$ISSUER_CN" ] \
       && [ "$ISSUER_CN" != "$SUBJ_CN" ]; then
      CERT_KIND="letsencrypt"
      info "cert         ${C_GREEN}installed${C_RESET} ${C_MUTE}(CA: ${ISSUER_CN})${C_RESET}"
    else
      warn "could not install a CA cert for ${CERT_DOMAIN} — using self-signed"
    fi

  fi
fi

# Guarantee TLS transports have *something* valid to load.
if [ ! -s "$FULLCHAIN" ] || [ ! -s "$CERTKEY" ]; then
  openssl req -x509 -nodes -sha384 -newkey ec:<(openssl ecparam -name secp384r1) \
    -keyout "$CERTKEY" -out "$FULLCHAIN" -days 3650 \
    -subj "/CN=${CERT_DOMAIN:-grvpn-node-$NODE_ID}" >>"$CERT_LOG" 2>&1 || true
  CERT_KIND="self-signed"
  info "cert         ${C_YELLOW}self-signed fallback${C_RESET}"
fi
chmod 644 "$FULLCHAIN" 2>/dev/null || true
chmod 600 "$CERTKEY" 2>/dev/null || true

# Pure TLS SSH (SSL/TLS "SSL-SSH" mode) for clients that do not speak
# WebSocket. These ports are kept separate from nginx's Cloudflare HTTP ports
# and forward straight into sshd on 22. Installed on EVERY node.
install -d -m 0755 /etc/stunnel
cat >/etc/stunnel/grvpn-ssh.conf <<STUNNEL
foreground = yes
pid =
cert = ${FULLCHAIN}
key = ${CERTKEY}
socket = l:TCP_NODELAY=1
socket = r:TCP_NODELAY=1
[ssh]
accept = 0.0.0.0:445
connect = 127.0.0.1:22
TIMEOUTidle = 86400
[ssh-alt]
accept = 0.0.0.0:447
connect = 127.0.0.1:22
TIMEOUTidle = 86400
[ssh-alt2]
accept = 0.0.0.0:777
connect = 127.0.0.1:22
TIMEOUTidle = 86400
STUNNEL
cat >/etc/systemd/system/autoscript-node-stunnel.service <<'UNIT'
[Unit]
Description=GRVPN node SSH over TLS (stunnel 445 / 447 / 777)
After=network-online.target ssh.service sshd.service
[Service]
Type=simple
ExecStart=/usr/bin/stunnel4 /etc/stunnel/grvpn-ssh.conf
Restart=on-failure
RestartSec=2
[Install]
WantedBy=multi-user.target
UNIT

# ─── phase 6d · promote the CA cert onto the agent RPC listener ──────────────
# Only do this when the operator explicitly included the node API/RPC hostname
# in EXTRA_DOMAINS. The default keeps VPN certificates scoped to the root VPN
# domain and keeps the RPC listener on self-signed + pinned TLS.
if [ "$CERT_KIND" = "letsencrypt" ] && [ -n "${PANEL_DOMAIN:-}" ] \
   && openssl x509 -in "$FULLCHAIN" -noout -text 2>/dev/null | grep -qF "$PANEL_DOMAIN"; then
  # LEAF ONLY. The panel pins sha256 over the certificate FILE and verifies it
  # against the single leaf certificate the TLS handshake presents, so promoting
  # the whole chain (2+ PEM blocks) produced a fingerprint the panel can never
  # reproduce: every RPC failed "fingerprint mismatch" and no heartbeat/handshake
  # ever settled. This is the case that got hit whenever the VPN domain and the
  # node panel domain are the same hostname.
  _leaf="$(mktemp)"
  if openssl x509 -in "$FULLCHAIN" -outform PEM >"$_leaf" 2>/dev/null && [ -s "$_leaf" ]; then
    install -m 644 "$_leaf" "$CERT_PATH"
  else
    install -m 644 "$FULLCHAIN" "$CERT_PATH"
  fi
  rm -f "$_leaf"
  install -m 600 "$CERTKEY"   "$KEY_PATH"
  FINGERPRINT="$(openssl dgst -sha256 -hex < "$CERT_PATH" | awk '{print $NF}')"
  info "agent tls    ${C_GREEN}CA cert${C_RESET} ${C_MUTE}(${PANEL_DOMAIN}, pinned ${FINGERPRINT:0:16}…)${C_RESET}"
else
  info "agent tls    ${C_CYAN}self-signed + pinned${C_RESET}"
fi

# Xray runs as its own user on official installs — let it read the key.
if id nobody >/dev/null 2>&1; then chgrp nogroup "$CERTKEY" 2>/dev/null || true; fi
chmod 640 "$CERTKEY" 2>/dev/null || true
install -d -m 0755 /usr/local/etc/xray
ln -sf "$FULLCHAIN" /usr/local/etc/xray/fullchain.pem
ln -sf "$CERTKEY"   /usr/local/etc/xray/privkey.pem

# Point ZIVPN at the same material so its UDP TLS matches the node hostname.
if [ -f /etc/zivpn/config.json ] && command -v jq >/dev/null 2>&1; then
  ZIVPN_HOST="${VPN_DOMAIN:-}"
  case "$ZIVPN_HOST" in ''|\*.*) ZIVPN_HOST="${PANEL_DOMAIN:-}" ;; esac
  if [ "$CERT_KIND" = letsencrypt ] && [ -n "$ZIVPN_HOST" ] &&
     openssl x509 -in "$FULLCHAIN" -noout -checkhost "$ZIVPN_HOST" 2>>"$CERT_LOG" | grep -Fq 'does match certificate'; then
    tmpz="$(mktemp /etc/zivpn/.config.XXXXXX)"
    if jq --arg c "$FULLCHAIN" --arg k "$CERTKEY" '.cert=$c | .key=$k' /etc/zivpn/config.json >"$tmpz" 2>>"$CERT_LOG"; then
      mv "$tmpz" /etc/zivpn/config.json
      info "zivpn        ${C_GREEN}using node cert${C_RESET}"
    else
      rm -f "$tmpz"
    fi
  fi
fi

if [ -s "$FULLCHAIN" ]; then
  CERT_EXP="$(openssl x509 -in "$FULLCHAIN" -noout -enddate 2>/dev/null | cut -d= -f2 || true)"
  CERT_CN="$(openssl x509 -in "$FULLCHAIN" -noout -subject 2>/dev/null | sed -E 's#.*CN ?= ?##' || true)"
  info "tls          ${C_CYAN}${CERT_KIND}${C_RESET} ${C_MUTE}CN=${CERT_CN:-?} until ${CERT_EXP:-?}${C_RESET}"
fi

# ─── phase 6c-2 · Xray inbounds + Cloudflare port fronting ──────────────────
# Re-render managed Xray + nginx configs from the shared node script. Keeping
# the path table in node/render-config.sh prevents installer vs resync drift.
step "Publishing Xray on Cloudflare ports"

export CF_TLS_PORTS="443 2053 2083 2087 2096 8443"
export CF_PLAIN_PORTS="80 8080 8880 2052 2082 2086 2095"
export H2_DIRECTIVE="" H2_LISTEN=""
if bash /opt/autoscript-node/render-config.sh >>"$CERT_LOG" 2>&1; then
  info "xray config  ${C_GREEN}rendered${C_RESET} ${C_MUTE}(ws · xhttp · httpupgrade × vmess/vless/trojan)${C_RESET}"
else
  warn "could not render node configs — see ${CERT_LOG}"
fi

# nginx must be able to read the key it now serves on the TLS ports.
chmod 644 "$FULLCHAIN" 2>/dev/null || true
chmod 640 "$CERTKEY" 2>/dev/null || true
if id www-data >/dev/null 2>&1; then chgrp www-data "$CERTKEY" 2>/dev/null || true; fi

rm -f /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf 2>/dev/null || true
if nginx -t >>"$CERT_LOG" 2>&1; then
  systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1 || true
  info "cf ports     ${C_GREEN}tls${C_RESET} ${C_MUTE}$(printf '%s' "$CF_TLS_PORTS" | xargs)${C_RESET}"
  info "cf ports     ${C_GREEN}plain${C_RESET} ${C_MUTE}$(printf '%s' "$CF_PLAIN_PORTS" | xargs)${C_RESET}"
else
  warn "nginx rejected the Cloudflare-port config — retrying without HTTP/2"
  sed -i 's/ ssl http2;/ ssl;/; /^    http2 on;$/d' /etc/nginx/conf.d/grvpn-node.conf
  if nginx -t >>"$CERT_LOG" 2>&1; then
    systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1 || true
    info "cf ports     ${C_GREEN}tls${C_RESET} ${C_MUTE}$(printf '%s' "$CF_TLS_PORTS" | xargs) (http/1.1)${C_RESET}"
    info "cf ports     ${C_GREEN}plain${C_RESET} ${C_MUTE}$(printf '%s' "$CF_PLAIN_PORTS" | xargs)${C_RESET}"
  else
    # NEVER fall back to a plain "ok" page: that vhost answers the client's
    # xHTTP/WS request with HTTP text, which xray reports as
    # "unexpected response version. Expecting 0 but actually 111". Retry with
    # the SAME path routing on the plain Cloudflare ports only — identical
    # result for non-TLS profiles — and fail loudly if even that is rejected.
    warn "nginx still rejects the TLS vhost — re-rendering with plain Cloudflare ports only (path routing preserved)"
    printf '%s' "$C_DIM"; tail -n 20 "$CERT_LOG"; printf '%s\n' "$C_RESET"
    CF_TLS_PORTS="" bash /opt/autoscript-node/render-config.sh >>"$CERT_LOG" 2>&1 || true
    if nginx -t >>"$CERT_LOG" 2>&1; then
      systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1 || true
      warn "TLS ports are DOWN on this node until a valid certificate exists — NTLS profiles work, TLS profiles will not"
    else
      fail "nginx rejected the node config — Xray path routing is NOT active on this node. Fix the errors in ${CERT_LOG} and re-run the installer; no placeholder vhost was installed on purpose."
    fi
  fi
fi



# ─── phase 6d · bring the full VPN stack up ─────────────────────────────────
step "Starting VPN stack (SSH · Xray · ZIVPN · nginx)"
UNIT_FILES="$(systemctl list-unit-files 2>/dev/null || true)"
for unit in ssh sshd xray zivpn nginx; do
  case "$UNIT_FILES" in *"${unit}.service"*) ;; *) continue ;; esac
  systemctl enable "$unit" >/dev/null 2>&1 || true
  systemctl restart "$unit" >/dev/null 2>&1 || true
  if systemctl is-active --quiet "$unit"; then
    info "$(printf '%-12s' "$unit")${C_GREEN}active${C_RESET}"
  else
    warn "$(printf '%-12s' "$unit")not active — recent log:"
    printf '%s' "$C_DIM"; journalctl -u "$unit" -n 8 --no-pager 2>/dev/null || true; printf '%s\n' "$C_RESET"
  fi
done


# ─── phase 7 · systemd units + config ────────────────────────────────────────
step "Configuring systemd + environment"
install -m 0644 /opt/autoscript-node/systemd/autoscript-node.service /etc/systemd/system/
install -m 0644 /opt/autoscript-node/systemd/autoscript-node-ssh-ws.service /etc/systemd/system/
# Stable node identity. Minted once here (or supplied by the panel via
# NODE_UUID) and persisted so a REINSTALL that reuses the same node label is
# still recognised as the same box — and a recycled label never inherits
# another node's ledger. The agent re-reads/creates this file too.
mkdir -p /var/lib/autoscript-node
if [ -z "${NODE_UUID:-}" ] && [ -s /var/lib/autoscript-node/node-uuid ]; then
  NODE_UUID="$(tr -d '\r\n' </var/lib/autoscript-node/node-uuid)"
fi
if [ -z "${NODE_UUID:-}" ]; then
  NODE_UUID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || openssl rand -hex 16)"
fi
printf '%s\n' "$NODE_UUID" >/var/lib/autoscript-node/node-uuid
chmod 600 /var/lib/autoscript-node/node-uuid

NODE_ENV_TMP="$(mktemp /etc/default/.autoscript-node.XXXXXXXX)"
cat >"$NODE_ENV_TMP" <<ENV
NODE_ID=$NODE_ID
NODE_UUID=$NODE_UUID
MASTER=$MASTER
AGENT_PORT=$AGENT_PORT
GRPC_PORT=$GRPC_PORT
BEARER=$BEARER
SHARED_SECRET=$SHARED_SECRET
# Domain + cert facts so panel-triggered config resyncs render the SAME VPN
# hostname and certificate the installer used, instead of guessing (and
# previously falling back to the panel domain).
PANEL_DOMAIN="${PANEL_DOMAIN:-}"
VPN_DOMAIN="${VPN_DOMAIN:-}"
VPN_HOST="${VPN_HOST:-}"
VPN_WILDCARD=${VPN_WILDCARD:-0}
SAN_DOMAINS="${SAN_DOMAINS:-}"
FULLCHAIN="${FULLCHAIN:-}"
CERTKEY="${CERTKEY:-}"
# Optional netbench throttle for abuse-prone/free-tier environments. Off by
# default so existing nodes keep their benchmark behavior.
NETBENCH_THROTTLE="${NETBENCH_THROTTLE:-0}"
NETBENCH_MAX_BYTES="${NETBENCH_MAX_BYTES:-5000000}"
NETBENCH_MIN_INTERVAL_SEC="${NETBENCH_MIN_INTERVAL_SEC:-900}"
# CDN escape hatches for updates. When the panel URL is fronted by a CDN that
# can answer with a cached copy or a login/challenge page, the updater falls
# back to these: a direct origin URL, or the origin IP for the MASTER host.
MASTER_DIRECT="${MASTER_DIRECT:-}"
PANEL_ORIGIN_IP="${PANEL_ORIGIN_IP:-}"
# WireGuard / AmneziaWG choice made at install time (reused by updates).
INSTALL_WIREGUARD="${INSTALL_WIREGUARD:-0}"
INSTALL_AMNEZIAWG="${INSTALL_AMNEZIAWG:-0}"
WG_PORT="${WG_PORT:-51820}"
AWG_PORT="${AWG_PORT:-51821}"
# Telegram MTProto proxy choice (the panel may move the port later).
INSTALL_MTPROTO="${INSTALL_MTPROTO:-0}"
MTPROTO_PORT="${MTPROTO_PORT:-9443}"
ENV

chmod 600 "$NODE_ENV_TMP"
mv -f -- "$NODE_ENV_TMP" /etc/default/autoscript-node
NODE_ENV_TMP=""
info "wrote /etc/default/autoscript-node ${C_MUTE}(0600, secret redacted)${C_RESET}"
info "node domains written: panel=${PANEL_DOMAIN:-<none>} vpn=${VPN_DOMAIN:-<none>}"

# The updater is shipped with the release (node/scripts/node-update.sh) so the
# update logic is never frozen at install time. Install it verbatim: it does a
# clean rebuild of /opt/autoscript-node from the newest published code, deletes
# anything the current release no longer ships, re-renders every managed config
# and restarts the data plane on the SAME ports.
if [ -f /opt/autoscript-node/scripts/node-update.sh ]; then
  install -m 0755 /opt/autoscript-node/scripts/node-update.sh /usr/local/bin/autoscript-node-update
  info "installed /usr/local/bin/autoscript-node-update (clean-rebuild updater)"
else
  warn "release has no scripts/node-update.sh — panel-triggered updates will bootstrap from MASTER"
fi


cat >/etc/systemd/system/autoscript-node-logclean.service <<'UNIT'
[Unit]
Description=GRVPN node log janitor
[Service]
Type=oneshot
ExecStart=/bin/bash -c 'journalctl --vacuum-time=10m --unit=autoscript-node >/dev/null 2>&1 || true; find /var/log/autoscript -type f -mmin +10 ! -name install.log ! -name cert.log -delete 2>/dev/null || true'
UNIT
cat >/etc/systemd/system/autoscript-node-logclean.timer <<'UNIT'
[Unit]
Description=Run GRVPN node log janitor every 10 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=10min
Unit=autoscript-node-logclean.service
[Install]
WantedBy=timers.target
UNIT
info "installed log-janitor timer ${C_MUTE}(10-min prune)${C_RESET}"

# ─── phase 8b · firewall the agent port ─────────────────────────────────────
# The agent port carries panel↔node RPC only. We resolve the panel host from
# $MASTER and allow just those IPs (v4 + v6) to hit the agent port. Combined
# with bearer + HMAC auth this makes the port invisible to random scanners.
#
# UDP is denied outright on the agent port (agent is HTTP/TCP only). Your
# user-facing services (Xray, ZIVPN, SSH) are on different ports and are
# NOT firewalled here — they still accept traffic from anywhere.
step "Locking down agent port ${AGENT_PORT}/tcp"
PANEL_HOST="$(printf '%s' "$MASTER" | sed -E 's#^[a-zA-Z]+://##; s#[/:].*$##')"
# MASTER commonly resolves to a CDN/reverse-proxy address, while panel→node
# RPC leaves from the panel origin. Allowlisting the DNS result therefore
# drops the real RPC packets and makes the final ping time out. Only lock the
# port when the operator supplied the panel's actual egress IP(s); an empty
# list deliberately leaves the bearer+HMAC authenticated endpoint reachable.
PANEL_IPS4="$(printf '%s' "$ALLOWED_PANEL_IPS" | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$' | sort -u || true)"
PANEL_IPS6="$(printf '%s' "$ALLOWED_PANEL_IPS" | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | grep ':' | sort -u || true)"
if [ -n "$PANEL_IPS4$PANEL_IPS6" ]; then
  N4=$(printf '%s\n' "$PANEL_IPS4" | grep -c . || true)
  N6=$(printf '%s\n' "$PANEL_IPS6" | grep -c . || true)
  info "resolved panel ${C_CYAN}${PANEL_HOST}${C_RESET} → ${C_CYAN}${N4}${C_RESET} v4 + ${C_CYAN}${N6}${C_RESET} v6"

  # Clear any prior rules for this port so re-runs stay idempotent.
  while iptables  -C INPUT -p tcp --dport "$AGENT_PORT" -j DROP 2>/dev/null; do iptables  -D INPUT -p tcp --dport "$AGENT_PORT" -j DROP; done
  while ip6tables -C INPUT -p tcp --dport "$AGENT_PORT" -j DROP 2>/dev/null; do ip6tables -D INPUT -p tcp --dport "$AGENT_PORT" -j DROP; done
  iptables  -F GRVPN_AGENT 2>/dev/null || iptables  -N GRVPN_AGENT
  ip6tables -F GRVPN_AGENT 2>/dev/null || ip6tables -N GRVPN_AGENT

  # Always accept from loopback (agent talks to xray/nginx over lo).
  iptables  -A GRVPN_AGENT -i lo -j ACCEPT
  ip6tables -A GRVPN_AGENT -i lo -j ACCEPT
  # Keep already-established sessions open (heartbeat reply traffic).
  iptables  -A GRVPN_AGENT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  ip6tables -A GRVPN_AGENT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  printf '%s\n' "$PANEL_IPS4" | while read -r ip; do [ -n "$ip" ] && iptables  -A GRVPN_AGENT -s "$ip" -j ACCEPT; done
  printf '%s\n' "$PANEL_IPS6" | while read -r ip; do [ -n "$ip" ] && ip6tables -A GRVPN_AGENT -s "$ip" -j ACCEPT; done
  iptables  -A GRVPN_AGENT -j DROP
  ip6tables -A GRVPN_AGENT -j DROP

  # Route all TCP hits on the agent port through our allow-list chain, and
  # nuke all UDP on that port outright — the agent is TCP only.
  iptables  -C INPUT -p tcp --dport "$AGENT_PORT" -j GRVPN_AGENT 2>/dev/null || \
    iptables  -I INPUT -p tcp --dport "$AGENT_PORT" -j GRVPN_AGENT
  ip6tables -C INPUT -p tcp --dport "$AGENT_PORT" -j GRVPN_AGENT 2>/dev/null || \
    ip6tables -I INPUT -p tcp --dport "$AGENT_PORT" -j GRVPN_AGENT
  iptables  -C INPUT -p udp --dport "$AGENT_PORT" -j DROP 2>/dev/null || \
    iptables  -I INPUT -p udp --dport "$AGENT_PORT" -j DROP
  ip6tables -C INPUT -p udp --dport "$AGENT_PORT" -j DROP 2>/dev/null || \
    ip6tables -I INPUT -p udp --dport "$AGENT_PORT" -j DROP

  # The gRPC control plane (heavy panel calls: account pushes, log tails,
  # backups) listens on AGENT_PORT+1 and serves the SAME cert + HMAC auth, so
  # it goes through the SAME panel-only allow-list chain. Without this rule the
  # panel silently falls back to HTTPS and the whole speed-up is invisible.
  while iptables  -C INPUT -p tcp --dport "$GRPC_PORT" -j DROP 2>/dev/null; do iptables  -D INPUT -p tcp --dport "$GRPC_PORT" -j DROP; done
  while ip6tables -C INPUT -p tcp --dport "$GRPC_PORT" -j DROP 2>/dev/null; do ip6tables -D INPUT -p tcp --dport "$GRPC_PORT" -j DROP; done
  iptables  -C INPUT -p tcp --dport "$GRPC_PORT" -j GRVPN_AGENT 2>/dev/null || \
    iptables  -I INPUT -p tcp --dport "$GRPC_PORT" -j GRVPN_AGENT
  ip6tables -C INPUT -p tcp --dport "$GRPC_PORT" -j GRVPN_AGENT 2>/dev/null || \
    ip6tables -I INPUT -p tcp --dport "$GRPC_PORT" -j GRVPN_AGENT
  iptables  -C INPUT -p udp --dport "$GRPC_PORT" -j DROP 2>/dev/null || \
    iptables  -I INPUT -p udp --dport "$GRPC_PORT" -j DROP
  ip6tables -C INPUT -p udp --dport "$GRPC_PORT" -j DROP 2>/dev/null || \
    ip6tables -I INPUT -p udp --dport "$GRPC_PORT" -j DROP

  # Persist rules across reboots.
  pkg_install iptables-persistent >/dev/null 2>&1 || true
  mkdir -p /etc/iptables
  { iptables-save  > /etc/iptables/rules.v4; } 2>/dev/null || true
  { ip6tables-save > /etc/iptables/rules.v6; } 2>/dev/null || true
  info "port ${C_CYAN}${AGENT_PORT}${C_RESET} locked to panel IPs only ${C_GREEN}✓${C_RESET}"
else
  info "no panel egress IP allowlist supplied — agent port remains open with bearer + HMAC authentication"
fi


# ─── phase 8b.1 · tame inbound SSH connection storms ───────────────────────
# This is deliberately separate from GRVPN_AGENT: it governs only NEW public
# SSH handshakes, never the agent RPC port.  Established/related and loopback
# traffic do not enter this chain, so an existing admin or tunnel session is
# never interrupted.
if [ "$VIRT_CONTAINER" != "1" ] && command -v iptables >/dev/null 2>&1 && command -v ip6tables >/dev/null 2>&1; then
  step "Rate-limiting new SSH handshakes per source"
  for IPT in iptables ip6tables; do
    $IPT -F GRVPN_SSH_RATE 2>/dev/null || $IPT -N GRVPN_SSH_RATE
    $IPT -A GRVPN_SSH_RATE -m hashlimit --hashlimit-upto 20/minute --hashlimit-burst 10 --hashlimit-mode srcip --hashlimit-name grvpn-ssh-new -j RETURN
    $IPT -A GRVPN_SSH_RATE -j DROP
    # Send only inbound, non-loopback, NEW port-22 packets through the rate
    # chain. Check-before-insert keeps installer re-runs idempotent.
    $IPT -C INPUT ! -i lo -p tcp --dport 22 -m conntrack --ctstate NEW -j GRVPN_SSH_RATE 2>/dev/null || \
      $IPT -I INPUT 1 ! -i lo -p tcp --dport 22 -m conntrack --ctstate NEW -j GRVPN_SSH_RATE
  done
  # Persist this independent chain with the rest of the firewall rules. The
  # folder only exists when iptables-persistent was installed earlier, and a
  # missing target makes bash print "No such file or directory" before the
  # 2>/dev/null applies — so create it and silence the whole group.
  pkg_install iptables-persistent >/dev/null 2>&1 || true
  mkdir -p /etc/iptables
  { iptables-save  > /etc/iptables/rules.v4; } 2>/dev/null || true
  { ip6tables-save > /etc/iptables/rules.v6; } 2>/dev/null || true
  info "new SSH handshakes limited to 20/min/source (burst 10) ${C_GREEN}✓${C_RESET}"
else
  info "skipping SSH handshake rate limit in container/no-iptables environment"
fi

# ─── phase 8c · pair with panel (post TLS fingerprint) ──────────────────────
step "Pairing with panel (TLS fingerprint)"
info "The agent will enroll over HTTPS with mutual TLS on first boot."
# Bug 1: the legacy per-UID shaper (backend/scripts/tc_limit.sh, shipped as the
# autoscript-ip-limit units) and the new per-IP shaper both claim the WAN root
# qdisc, so they destroy each other's tc state. This used to abort the install
# and leave the operator stuck. Now we migrate automatically: stop, disable and
# mask the legacy units, then clear the tc/ipset state they left behind so the
# agent starts from a clean root qdisc.
if systemctl list-unit-files 'autoscript-ip-limit.*' 2>/dev/null | grep -q autoscript-ip-limit \
   || systemctl is-enabled autoscript-ip-limit.timer   >/dev/null 2>&1 \
   || systemctl is-enabled autoscript-ip-limit.service >/dev/null 2>&1; then
  step "Migrating legacy per-UID shaper"
  systemctl disable --now autoscript-ip-limit.timer   >/dev/null 2>&1 || true
  systemctl disable --now autoscript-ip-limit.service >/dev/null 2>&1 || true
  # Mask so a leftover cron/apt hook cannot resurrect it behind the agent.
  systemctl mask autoscript-ip-limit.timer   >/dev/null 2>&1 || true
  systemctl mask autoscript-ip-limit.service >/dev/null 2>&1 || true
  systemctl reset-failed autoscript-ip-limit.timer autoscript-ip-limit.service >/dev/null 2>&1 || true

  # Drop the legacy shaper's leftovers: root qdisc on every real NIC plus the
  # cgroup/ipset classifiers it installed. The agent rebuilds what it needs.
  LEGACY_NICS="$(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | cut -d@ -f1 | grep -Ev '^(lo|docker|veth|br-|tun|tap|wg)' || true)"
  for nic in $LEGACY_NICS; do
    tc qdisc del dev "$nic" root    >/dev/null 2>&1 || true
    tc qdisc del dev "$nic" ingress >/dev/null 2>&1 || true
  done
  rm -f /etc/cron.d/autoscript-ip-limit /usr/local/bin/tc_limit.sh >/dev/null 2>&1 || true
  info "legacy shaper removed — tc state reset ${C_GREEN}✓${C_RESET}"
fi

systemctl daemon-reload
systemctl enable --now autoscript-node-logclean.timer >/dev/null 2>&1
systemctl reset-failed autoscript-node >/dev/null 2>&1 || true
systemctl enable autoscript-node >/dev/null 2>&1
systemctl restart autoscript-node
# Never run the distribution's stunnel alongside the node-owned unit: both
# bind 445/447/777 and whichever starts second fails with "Address in use".
for legacy_stunnel in stunnel4 stunnel; do
  if systemctl cat "$legacy_stunnel.service" >/dev/null 2>&1; then
    systemctl stop "$legacy_stunnel.service" >/dev/null 2>&1 || true
    systemctl disable "$legacy_stunnel.service" >/dev/null 2>&1 || true
    systemctl reset-failed "$legacy_stunnel.service" >/dev/null 2>&1 || true
  fi
  systemctl mask "$legacy_stunnel.service" >/dev/null 2>&1 || true
done
systemctl enable --now autoscript-node-ssh-ws.service autoscript-node-stunnel.service >/dev/null 2>&1 || true



# small readiness probe
READY=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if systemctl is-active --quiet autoscript-node; then READY=1; break; fi
  sleep 1
done
if [ "$READY" -eq 1 ]; then
  info "systemd unit is ${C_GREEN}active${C_RESET}"
else
  warn "unit is not active yet — logs below may show why"
fi

close_last_step

# ─── phase 10 · mark install complete ───────────────────────────────────────
# The agent reports `installed:true` only once this marker exists, so the panel
# shows the node as "Installing" until every service (nginx · Xray · SSH ·
# ZIVPN · certs · agent) has actually been provisioned.
step "Marking node as started"
mkdir -p /var/lib/autoscript-node
cat >/var/lib/autoscript-node/install-complete.json <<EOF
{"nodeId":"${NODE_ID}","nodeUuid":"${NODE_UUID}","completedAt":$(date +%s),"agentPort":${AGENT_PORT},"vpnDomain":"${VPN_DOMAIN:-}","panelDomain":"${PANEL_DOMAIN:-}"}
EOF
# Bounce the agent so the very next beat carries the started flag.
systemctl restart autoscript-node >/dev/null 2>&1 || true
info "node marked ${C_GREEN}started${C_RESET} — panel will flip to Online on the next beat"
close_last_step
INSTALL_FINISHED=1
report_progress success "Node ready" "node ready — install finished"

# ─── summary ────────────────────────────────────────────────────────────────
# Logs are intentionally NOT streamed at the end of an install: the operator
# wants the panel URL, not a journal tail. Use the hint lines below to reopen
# logs on demand.
TOTAL_DT=$(( $(date +%s) - INSTALL_STARTED_AT ))
PANEL_URL="${MASTER%/}"
printf '\n%s╭─ node ready ────────────────────────────────────────────────╮%s\n' "$C_GREEN" "$C_RESET"
printf '%s│%s  node id       %s%-44s%s %s│%s\n' "$C_GREEN" "$C_RESET" "$C_BOLD" "${NODE_ID:0:44}" "$C_RESET" "$C_GREEN" "$C_RESET"
printf '%s│%s  listening on  %s%-44s%s %s│%s\n' "$C_GREEN" "$C_RESET" "$C_CYAN" ":${AGENT_PORT}" "$C_RESET" "$C_GREEN" "$C_RESET"
printf '%s│%s  panel url     %s%-44s%s %s│%s\n' "$C_GREEN" "$C_RESET" "$C_CYAN" "${PANEL_URL:0:44}" "$C_RESET" "$C_GREEN" "$C_RESET"
printf '%s│%s  install time  %s%-44s%s %s│%s\n' "$C_GREEN" "$C_RESET" "$C_CYAN" "${TOTAL_DT}s" "$C_RESET" "$C_GREEN" "$C_RESET"
printf '%s╰─────────────────────────────────────────────────────────────╯%s\n\n' "$C_GREEN" "$C_RESET"

printf '  %sopen your panel:%s        %s%s%s\n' "$C_MUTE" "$C_RESET" "$C_BOLD$C_CYAN" "$PANEL_URL" "$C_RESET"
printf '  %sview logs if needed:%s    %sjournalctl -u autoscript-node -f -o cat%s\n' \
  "$C_MUTE" "$C_RESET" "$C_CYAN" "$C_RESET"
printf '  %srestart service:%s        %ssystemctl restart autoscript-node%s\n\n' \
  "$C_MUTE" "$C_RESET" "$C_CYAN" "$C_RESET"
exit 0

