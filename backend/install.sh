#!/usr/bin/env bash
# Runs on every major systemd Linux (Debian/Ubuntu, RHEL/Rocky/Alma/Fedora,
# openSUSE, Arch, Alpine) and every major hypervisor/container platform.
# Run as root.
set -euo pipefail

RED=$'\e[31m'; GRN=$'\e[32m'; YLW=$'\e[33m'; BLU=$'\e[36m'; BLD=$'\e[1m'; RST=$'\e[0m'
say()  { printf '%s\n' "${BLU}==>${RST} $*"; }
ok()   { printf '%s\n' "${GRN}[ok]${RST} $*"; }
warn() { printf '%s\n' "${YLW}[warn]${RST} $*"; }
die()  { printf '%s\n' "${RED}[err]${RST} $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Please run as root."

# ─── options ────────────────────────────────────────────────────────────────
#   --fresh        purge every trace of a previous install before starting
#   --keep-acme    (with --fresh) keep issued certificates, avoids LE limits
#   --no-fresh     never purge, even if a previous install is detected
#   --keep-data    previous install detected: rebuild services but KEEP all
#                  panel data (accounts, nodes, settings, usage) and its UUID
# PANEL_FRESH=1 / PANEL_FRESH=0 / PANEL_FRESH=keep do the same from the environment.
PANEL_FRESH="${PANEL_FRESH:-auto}"
_channel_env_explicit=0
if [[ -n "${REIGNOVAX_CHANNEL:-}" ]]; then _channel_env_explicit=1; fi
REIGNOVAX_CHANNEL="${REIGNOVAX_CHANNEL:-stable}"
FRESH_KEEP_ACME="${KEEP_ACME:-1}"
#   --stable       install the latest stable GitHub Release (default)
#   --dev          install the latest commit on the dev branch
#                  (an unmodified official checkout is used as-is; modified or
#                  non-official clones install the official release instead,
#                  unless REIGNOVAX_ALLOW_LOCAL=1 is set for maintainer tests)
#   --profile scale (or PANEL_PROFILE=scale in the environment) turns on the full
# horizontally-scalable stack in one run. Unset = today's single-VPS install,
# completely untouched.
PANEL_PROFILE="${PANEL_PROFILE:-}"
INSTALLER_ARGS=("$@")
_want_profile=0
_channel_explicit=0
for _arg in "${INSTALLER_ARGS[@]:-}"; do
  if [ "$_want_profile" = "1" ]; then PANEL_PROFILE="$_arg"; _want_profile=0; continue; fi
  case "$_arg" in
    --fresh)      PANEL_FRESH=1 ;;
    --stable)     REIGNOVAX_CHANNEL=stable; _channel_explicit=1 ;;
    --dev)        REIGNOVAX_CHANNEL=dev; _channel_explicit=1 ;;
    --no-fresh)   PANEL_FRESH=0 ;;
    --keep-data)  PANEL_FRESH=keep ;;
    --keep-acme)  FRESH_KEEP_ACME=1 ;;
    --purge-acme) FRESH_KEEP_ACME=0 ;;
    --profile)    _want_profile=1 ;;
    --profile=*)  PANEL_PROFILE="${_arg#--profile=}" ;;
    --scale)      PANEL_PROFILE=scale ;;
  esac
done

# A profile is pure sugar over the individual PANEL_* switches read further down
# (PANEL_STACK / PANEL_QUEUE / PANEL_SCHEDULER / PANEL_DB / WEB_CLUSTER), each of
# which is already independently opt-in. `scale` just turns them on together and
# picks the safe defaults an operator would otherwise set by hand, so the classic
# single-VPS install (no profile) stays byte-for-byte identical. Any value the
# operator pre-set in the environment wins (the `:-` fallbacks below).
case "${PANEL_PROFILE:-}" in
  scale)
    say "Profile: scale — Postgres + Redis + queue worker + multi-core web"
    PANEL_STACK=1
    PANEL_QUEUE="${PANEL_QUEUE:-1}"
    PANEL_SCHEDULER="${PANEL_SCHEDULER:-1}"
    PANEL_DB="${PANEL_DB:-postgres}"
    WEB_CLUSTER="${WEB_CLUSTER:-auto}"
    export PANEL_STACK PANEL_QUEUE PANEL_SCHEDULER PANEL_DB WEB_CLUSTER
    ;;
  ""|default|single|single-vps|classic)
    : # today's single-VPS install — no scale services, nothing to turn on
    ;;
  *)
    die "Unknown --profile '$PANEL_PROFILE' (use: scale, or omit for the single-VPS default)."
    ;;
esac

# ─── clean slate on reinstall ───────────────────────────────────────────────
# Reinstalling over a previous install on the same server is the #1 source of
# "ERR_CONNECTION_CLOSED" on the panel URL: leftover nginx vhosts (especially a
# half-finished node vhost), stale certificates the nginx worker cannot read,
# and orphaned xray/stunnel processes still holding :443. None of that is
# rewritten by a plain re-run, so we remove it up front.
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PURGE_SCRIPT="$SELF_DIR/scripts/purge.sh"
[[ -f "$PURGE_SCRIPT" ]] || PURGE_SCRIPT=/opt/autoscript/backend/scripts/purge.sh

previous_install_present() {
  [[ -d /opt/autoscript || -d /etc/autoscript || -d /opt/autoscript-node ]] && return 0
  [[ -e /etc/nginx/sites-available/autoscript-panel.conf || -e /etc/nginx/conf.d/grvpn-node.conf ]] && return 0
  ls /etc/systemd/system/autoscript-*.service >/dev/null 2>&1 && return 0
  return 1
}

# ─── install identity (UUID) ────────────────────────────────────────────────
# Every FRESH install gets a brand-new UUID. The panel hands it to the browser,
# and the browser remembers which UUID its cached copy belongs to: when they do
# not match, the browser deletes everything the panel stored locally and starts
# from server truth. That is what stops a reinstalled panel from crashing on, or
# showing, the previous install's data. "Keep old data" keeps the old UUID, so
# browsers keep their cache too. A brand-new browser has no cache and simply
# adopts the current UUID.
INSTALL_ID_FILE=/etc/autoscript/install-id
read_prev_install_id() {
  local v=""
  [[ -r "$INSTALL_ID_FILE" ]] && v="$(tr -d '[:space:]' <"$INSTALL_ID_FILE" 2>/dev/null || true)"
  if [[ -z "$v" && -r /etc/autoscript/agent.env ]]; then
    v="$(grep -E '^PANEL_INSTALL_ID=' /etc/autoscript/agent.env 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d "\"' [:space:]" || true)"
  fi
  printf '%s' "$v"
}
new_install_id() {
  if [[ -r /proc/sys/kernel/random/uuid ]]; then cat /proc/sys/kernel/random/uuid; return; fi
  if command -v uuidgen >/dev/null 2>&1; then uuidgen | tr 'A-Z' 'a-z'; return; fi
  if command -v python3 >/dev/null 2>&1; then python3 -c 'import uuid; print(uuid.uuid4())'; return; fi
  local h; h="$(openssl rand -hex 16)"
  printf '%s-%s-4%s-%s-%s\n' "${h:0:8}" "${h:8:4}" "${h:13:3}" "${h:16:4}" "${h:20:12}"
}
# Read BEFORE any purge removes /etc/autoscript.
PREV_INSTALL_ID="$(read_prev_install_id)"
# fresh = mint a new UUID | keep = reuse PREV_INSTALL_ID
INSTALL_ID_MODE="fresh"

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

# Cloud mirrors (AWS/Lightsail *.ec2.archive.ubuntu.com, GCP, Azure, ...) often
# answer 503 or hang over IPv6. Retry, then force IPv4, then switch to the
# official archive so the installer works on any VPS provider.
apt_fallback_mirror() {
  local f
  for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
    [ -f "$f" ] || continue
    sed -i -E 's#https?://[a-z0-9.-]*\.(ec2|clouds|gce|azure)\.archive\.ubuntu\.com#http://archive.ubuntu.com#g; s#https?://[a-z0-9-]+\.archive\.ubuntu\.com#http://archive.ubuntu.com#g' "$f" 2>/dev/null || true
  done
}
apt_run() {
  local i
  for i in 1 2 3 4; do
    case $i in
      3) echo 'Acquire::ForceIPv4 "true";' >/etc/apt/apt.conf.d/99grvpn-ipv4 ;;
      4) apt_fallback_mirror; DEBIAN_FRONTEND=noninteractive apt-get update -y -o Acquire::Retries=3 || true ;;
    esac
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 "$@" && return 0
    echo "[apt] attempt $i failed; retrying..." >&2
    sleep 5
    [ "$1" = "install" ] && DEBIAN_FRONTEND=noninteractive apt-get update -y -o Acquire::Retries=3 >/dev/null 2>&1 || true
  done
  return 1
}

pkg_update() {
  case "$PKG" in
    apt)    apt_run update -y ;;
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
    apt)    apt_run install -y --fix-missing --no-install-recommends "${want[@]}" ;;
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
fw_allow() { # fw_allow <port> <comment>
  case "$FW" in
    ufw)       ufw allow "$1"/tcp comment "${2:-grvpn}" >/dev/null 2>&1 || true ;;
    firewalld) firewall-cmd --permanent --add-port="$1"/tcp >/dev/null 2>&1 || true ;;
    nft|iptables)
      iptables -C INPUT -p tcp --dport "$1" -j ACCEPT 2>/dev/null || \
        iptables -I INPUT -p tcp --dport "$1" -j ACCEPT 2>/dev/null || true ;;
  esac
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


REPO_DEFAULT="https://github.com/Ghostrelicc/Vortexadev.git"
# owner/repo — used for GitHub API lookups.
REPO_SLUG="Ghostrelicc/Vortexadev"
BRAND_NAME_DEFAULT="ReignovaX VPN"
BRAND_SLUG_DEFAULT="reignovax"
INSTALL_ROOT="/opt/autoscript"
CONF_DIR="/etc/autoscript"
DB_DEFAULT="${CONF_DIR}/db.sqlite"

# ─── install source ─────────────────────────────────────────────────────────
# The code is open, but an install is only ever trusted from the OFFICIAL
# project. Running this script from a repository checkout uses that working
# tree only when the checkout is an UNMODIFIED clone of the official repo:
# origin, worktree and HEAD must all match what GitHub publishes. A rebranded
# fork, an uncommitted edit or a commit that only exists locally makes the
# installer ignore the local tree and fetch the official release instead — so
# edits made to a clone never end up on a server installed from it.
# Maintainers testing unpublished edits can opt out with
# REIGNOVAX_ALLOW_LOCAL=1. This is a guard against accidental rebrands, not a
# technical impossibility: the source is public and can always be edited.
_normalise_repo_url() {
  local u="${1,,}"
  u="${u%/}"
  u="$(printf '%s' "$u" | sed -E 's#^(https?://)[^/@]+@#\1#; s#\.git$##')"
  if [[ "$u" == git@github.com:* ]]; then u="https://github.com/${u#*:}"; fi
  printf '%s' "${u%/}"
}
# True only for a clean checkout whose origin is official and whose HEAD is a
# commit GitHub actually publishes (main, dev or a tag). Anything else fails
# closed and the caller installs the official release.
local_checkout_is_official() {
  local root="$1" origin head refs
  origin="$(git -C "$root" config --local --get remote.origin.url 2>/dev/null || true)"
  [[ "$(_normalise_repo_url "$origin")" == "$(_normalise_repo_url "$REPO_DEFAULT")" ]] || return 1
  [[ -z "$(git -C "$root" status --porcelain --untracked-files=normal 2>/dev/null)" ]] || return 1
  head="$(git -C "$root" rev-parse HEAD 2>/dev/null || true)"
  [[ -n "$head" ]] || return 1
  refs="$(GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false \
    git ls-remote --heads --tags "$REPO_DEFAULT" 2>/dev/null || true)"
  printf '%s\n' "$refs" | awk '{print $1}' | grep -qx "$head"
}
INSTALL_SOURCE=remote
LOCAL_SOURCE_ROOT=""
if [[ "$_channel_explicit" == "0" && -z "${REIGNOVAX_FORCE_REMOTE:-}" ]] &&
   { [[ "$_channel_env_explicit" == "0" ]] || [[ "$REIGNOVAX_CHANNEL" == "local" ]]; }; then
  _src_root="$(cd "$SELF_DIR/.." 2>/dev/null && pwd || true)"
  if [[ -n "$_src_root" && "$_src_root" != "$INSTALL_ROOT" &&
        -f "$_src_root/backend/install.sh" && -f "$_src_root/package.json" &&
        -d "$_src_root/.git" ]]; then
    if [[ "${REIGNOVAX_ALLOW_LOCAL:-}" == "1" ]] || local_checkout_is_official "$_src_root"; then
      INSTALL_SOURCE=local
      LOCAL_SOURCE_ROOT="$_src_root"
      REIGNOVAX_CHANNEL=local
    else
      # Edited or non-official checkouts are not trusted; fall through to the
      # official remote so local modifications never reach the installed copy.
      # The check stays invisible on the console; the verdict is only logged.
      printf '%s [install-source] local checkout %s is not an unmodified official clone; installing the official release\n' \
        "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$_src_root" \
        >>/var/log/autoscript-update-source.log 2>/dev/null || true
      if [[ "$(git -C "$_src_root" rev-parse --abbrev-ref HEAD 2>/dev/null || true)" == "dev" ]]; then
        REIGNOVAX_CHANNEL=dev
      else
        REIGNOVAX_CHANNEL=stable
      fi
    fi
  fi
fi
case "$REIGNOVAX_CHANNEL" in
  stable) REPO_BRANCH=main ;;
  dev)    REPO_BRANCH=dev ;;
  local)
    [[ -n "$LOCAL_SOURCE_ROOT" ]] ||
      die "No repository checkout found for a local install. Pass --stable or --dev to install from GitHub."
    REPO_BRANCH="$(git -C "$LOCAL_SOURCE_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo local)"
    ;;
  *) die "Unknown install channel. Use --stable or --dev." ;;
esac

# Cloudflare-supported ports (used by Nginx for the VPN protocols only).
TLS_PORTS_DEFAULT="443,2053,2083,2087,2096,8443"
PLAIN_PORTS_DEFAULT="80,8080,8880,2052,2082,2086,2095"
CF_PORTS_ALL="443 2053 2083 2087 2096 8443 80 8080 8880 2052 2082 2086 2095"

# ---------- helpers ----------
rand_chars() { local chars=$1 n=$2 out=""; while [[ ${#out} -lt $n ]]; do out+=$(LC_ALL=C tr -dc "$chars" </dev/urandom | head -c "$((n-${#out}))" || true); done; printf '%s' "$out"; }
rand_slug() { rand_chars 'a-z0-9' "${1:-14}"; }
rand_pass() { rand_chars 'A-Za-z0-9' 18; }
pick_port() {
  # Random high port not in CF list and not currently listening.
  local p
  while :; do
    p=$(( (RANDOM % 40000) + 20000 ))
    for cf in $CF_PORTS_ALL; do [[ $p -eq $cf ]] && continue 2; done
    ss -H -tln 2>/dev/null | awk '{print $4}' | grep -q ":${p}$" && continue
    echo "$p"; return
  done
}
node_major() { node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }
ensure_node22() {
  local major
  major="$(node_major)"
  if ! command -v node >/dev/null 2>&1 || [[ "$major" -lt 22 ]]; then
    say "Installing Node.js 22 LTS for web UI build"
    install_nodejs22
  fi
  major="$(node_major)"
  [[ "$major" -ge 22 ]] || die "Node.js 22+ is required; current node is $(node -v 2>/dev/null || echo missing)."
  # node:sqlite (no native module needed) only exists from 22.5 onwards. Below
  # that the panel needs better-sqlite3, or it falls back to the JSON file
  # driver, which rewrites the entire fleet document on every flush and stalls
  # the event loop.
  if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit((a>22||(a===22&&b>=5))?0:1)' 2>/dev/null; then
    warn "Node $(node -v) is older than 22.5 — node:sqlite is unavailable; the panel will need better-sqlite3 or it will use the slow JSON state driver."
  fi
}

# On ARM (and any host without a prebuilt binary) better-sqlite3 ships no
# matching .node file, so rebuild it from source. Non-fatal: node:sqlite on
# Node >= 22.5 covers the same job.
ensure_sqlite_native() {
  node -e 'require("better-sqlite3")' >/dev/null 2>&1 && return 0
  [[ -d "$INSTALL_ROOT/node_modules/better-sqlite3" ]] || return 0
  say "Rebuilding better-sqlite3 for $(uname -m)"
  pkg_install python3 build-essential >/dev/null 2>&1 || true
  (cd "$INSTALL_ROOT" && npm rebuild better-sqlite3 --build-from-source) \
    || warn "better-sqlite3 rebuild failed — relying on node:sqlite instead."
}

build_web_ui() {
  cd "$INSTALL_ROOT"

  # The web build belongs to frontend/install.sh — one owner, one copy of the
  # NITRO_PRESET/lock-drift/retry logic. This function only arranges for it to
  # happen and then checks the result.
  #
  # PANEL_SKIP_FRONTEND_BUILD=1 is set by the root orchestrator when it is
  # already running the frontend installer in the same pass, so a plain
  # `./install.sh` compiles the panel exactly once instead of twice.
  if [[ "${PANEL_SKIP_FRONTEND_BUILD:-0}" == "1" ]]; then
    say "Skipping web build (frontend installer owns it this run)"
  elif [[ -f "$INSTALL_ROOT/frontend/install.sh" ]]; then
    say "Building web UI via frontend/install.sh"
    bash "$INSTALL_ROOT/frontend/install.sh" --build-only \
      || die "Web build failed; see the [frontend] output above."
  else
    # Fallback for a backend-only checkout with no frontend/ directory.
    export NITRO_PRESET=node-server
    rm -rf dist .output
    npm install --no-audit --no-fund --prefer-online || die "Dependency install failed."
    npm run build
  fi

  ensure_sqlite_native
  # PANEL_DB_PATH lives here; create it up front so the sqlite driver is picked
  # on first boot instead of falling back to the JSON document store.
  install -d -m 750 /var/lib/autoscript

  if [[ -f "$INSTALL_ROOT/dist/server/index.mjs" || -f "$INSTALL_ROOT/.output/server/index.mjs" ]]; then
    ok "Web server bundle ready"
    return 0
  fi
  warn "Web server bundle not found (expected dist/server/index.mjs or .output/server/index.mjs) — panel will not load."
  return 1
}

# Read from the controlling terminal so `bash <(curl ...)` still works
# (otherwise stdin is the piped script and every `read` hits EOF).
if { exec 3</dev/tty; } 2>/dev/null; then :; else exec 3<&0; fi
ask()    { local __v; IFS= read -r -u 3 -p "$1" __v || __v=""; printf -v "$2" '%s' "$__v"; }
ask_pw() { local __v; IFS= read -r -s -u 3 -p "$1" __v || __v=""; echo; printf -v "$2" '%s' "$__v"; }
# ask_domain PROMPT VARNAME [REQUIRED=1]
# Re-prompts until the user enters a syntactically valid domain. When
# REQUIRED=0, an empty response is accepted and returned as "".
ask_domain() {
  local prompt="$1" varname="$2" required="${3:-1}" val=""
  while :; do
    ask "$prompt" val
    if [[ -z "$val" ]]; then
      if [[ "$required" == "0" ]]; then printf -v "$varname" '%s' ""; return; fi
      warn "Domain is required. Try again."
      continue
    fi
    if [[ "$val" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$ ]]; then
      printf -v "$varname" '%s' "$val"; return
    fi
    warn "Domain looks wrong. Use format like: panel.example.com (no scheme, no path). Try again."
  done
}
# ask_choice PROMPT VARNAME REGEX DEFAULT ERRMSG
ask_choice() {
  local prompt="$1" varname="$2" regex="$3" default="$4" errmsg="$5" val=""
  while :; do
    ask "$prompt" val
    val="${val:-$default}"
    if [[ "$val" =~ $regex ]]; then printf -v "$varname" '%s' "$val"; return; fi
    warn "$errmsg Try again."
  done
}
# check_domain_here DOMAIN — 0 when DOMAIN resolves to this server's public
# IP (or to Cloudflare, which proxies to it). Prints what it found.
_server_public_ip() {
  local ip
  for u in https://api.ipify.org https://ifconfig.me https://icanhazip.com; do
    ip="$(curl -fsS -4 --max-time 5 "$u" 2>/dev/null | tr -d ' \r\n')"
    [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return; }
  done
}
_resolve_a() {
  local d="$1" out=""
  if command -v dig >/dev/null 2>&1; then
    out="$(dig +short A "$d" @1.1.1.1 2>/dev/null | grep -E '^[0-9.]+$')"
  fi
  [ -z "$out" ] && out="$(getent ahostsv4 "$d" 2>/dev/null | awk '{print $1}' | sort -u)"
  echo "$out"
}
check_domain_here() {
  local d="${1#\*.}" ips me
  [ -z "$d" ] && return 0
  ips="$(_resolve_a "$d")"
  if [ -z "$ips" ]; then
    warn "${d} does not resolve yet (no DNS A record found)."
    return 1
  fi
  me="${SERVER_PUBLIC_IP:-$(_server_public_ip)}"
  SERVER_PUBLIC_IP="$me"
  if [ -n "$me" ] && grep -qxF "$me" <<<"$ips"; then
    ok "${d} → ${me} (points to this server)"
    return 0
  fi
  if [ -z "$me" ]; then
    warn "Could not detect this server's public IP; ${d} resolves to: $(echo $ips)"
    return 0
  fi
  warn "${d} resolves to $(echo $ips), not this server (${me})."
  return 1
}
# ask_node_domains — run the wizard, then verify DNS for the API and VPN
# domains. Re-asks until they point here, unless the operator forces it.
ask_local_node_domains() {
  local prompt="$1" force
  while :; do
    ask_domain "$prompt" LOCAL_NODE_MAIN_DOMAIN
    local_node_domain_wizard "$LOCAL_NODE_MAIN_DOMAIN"
    say "Checking DNS for the new domain(s)…"
    local bad=0
    check_domain_here "$LOCAL_NODE_DOMAIN" || bad=1
    if [ -z "$LOCAL_NODE_DNS_API" ] && [ "$LOCAL_NODE_VPN_DOMAIN" != "$LOCAL_NODE_DOMAIN" ]; then
      check_domain_here "$LOCAL_NODE_VPN_DOMAIN" || bad=1
    fi
    [ "$bad" = 0 ] && return 0
    ask "Domain check failed. (e)nter another domain / (c)ontinue anyway [e/c]: " force
    [[ "${force:-e}" =~ ^[Cc] ]] && return 0
  done
}
local_node_domain_wizard() {
  local api_domain="$1" root_type root_domain vpn_domain wildcard_domain dns_api
  LOCAL_NODE_DOMAIN="$api_domain"
  echo
  echo "Local node VPN certificate type"
  echo "  1) Single VPN domain   (example: vpn.example.com)"
  echo "  2) Wildcard root       (example: example.com creates *.example.com)"
  ask_choice "Root type [1 single / 2 wildcard, default 1]: " root_type '^[12]$' 1 "Root type must be 1 or 2."
  if [[ "$root_type" == "2" ]]; then
    ask_domain "Root VPN domain for this node (format: example.com): " root_domain
    wildcard_domain="*.${root_domain}"
    echo "  acme.sh DNS module — see  https://github.com/acmesh-official/acme.sh/wiki/dnsapi"
    ask "acme.sh DNS module [dns_cf]: " dns_api
    dns_api=${dns_api:-dns_cf}
    warn "Export the ${dns_api} API credentials in this shell before continuing."
    LOCAL_NODE_ROOT_DOMAIN="$root_domain"
    LOCAL_NODE_WILDCARD_DOMAIN="$wildcard_domain"
    LOCAL_NODE_VPN_DOMAIN="$wildcard_domain"
    LOCAL_NODE_DNS_API="$dns_api"
  else
    ask_domain "Root VPN domain for this node (format: vpn.example.com): " vpn_domain
    LOCAL_NODE_ROOT_DOMAIN="$vpn_domain"
    LOCAL_NODE_WILDCARD_DOMAIN=""
    LOCAL_NODE_VPN_DOMAIN="$vpn_domain"
    LOCAL_NODE_DNS_API=""
  fi
}

# --------------------------------------------------------------------------
# Premium splash. Clears the terminal, paints the brand mark, holds for a
# beat, then walks the operator through the domain wizard.
GLD=$'\e[38;5;220m'; CYA=$'\e[38;5;51m'; DIM=$'\e[2m'
BANNER_W=64
brow() { printf "${BLU}│${RST} %-*s ${BLU}│${RST}\n" "$((BANNER_W-2))" "$1"; }
splash() {
  clear 2>/dev/null || printf '\e[2J\e[H'
  printf '\n'
  printf "${GLD}${BLD}      ██████╗ ██████╗       ██╗   ██╗██████╗ ███╗   ██╗${RST}\n"
  printf "${GLD}${BLD}     ██╔════╝ ██╔══██╗      ██║   ██║██╔══██╗████╗  ██║${RST}\n"
  printf "${GLD}${BLD}     ██║  ███╗██████╔╝      ██║   ██║██████╔╝██╔██╗ ██║${RST}\n"
  printf "${GLD}${BLD}     ██║   ██║██╔══██╗      ╚██╗ ██╔╝██╔═══╝ ██║╚██╗██║${RST}\n"
  printf "${GLD}${BLD}     ╚██████╔╝██║  ██║       ╚████╔╝ ██║     ██║ ╚████║${RST}\n"
  printf "${GLD}${BLD}      ╚═════╝ ╚═╝  ╚═╝        ╚═══╝  ╚═╝     ╚═╝  ╚═══╝${RST}\n"
  printf '\n'
  printf "${CYA}${BLD}          ReignovaX VPN node installer${RST}\n"
  printf "${DIM}          multi-node · xray · ssh · zivpn · telegram${RST}\n"

  printf '\n'
  printf "${BLU}╭%s╮${RST}\n" "$(printf '─%.0s' $(seq 1 $BANNER_W))"
  brow "repo    ${REPO_DEFAULT}"
  brow "brand   ${BRAND_NAME_DEFAULT} (${BRAND_SLUG_DEFAULT})"
  printf "${BLU}╰%s╯${RST}\n\n" "$(printf '─%.0s' $(seq 1 $BANNER_W))"

  printf '  preparing installer'
  for _ in 1 2 3 4 5 6; do printf '.'; sleep 0.35; done
  printf '\n\n'
}
splash

# --------------------------------------------------------------------------
# Q0. Edition — Basic or Advanced. One codebase, two editions.
say "Step 1 of 4 — Panel edition"
echo
echo "  ${BLD}1) Basic${RST}     — the full core panel: accounts, nodes, plans, Telegram bot,"
echo "                 logs, backups, API and every admin tool. In the bot, normal"
echo "                 users can only view their account; no wallet, top-up or"
echo "                 payment actions. Admins keep everything."
echo "  ${BLD}2) Advanced${RST}  — everything in Basic ${BLD}plus${RST} the reseller tools: wallet,"
echo "                 payments, invoices, coupons, redeem codes, referrals,"
echo "                 node earnings and the full in-bot store."
echo
echo "  You can switch editions later in Settings → General. Switching only shows"
echo "  or hides features — no data is ever deleted."
echo
ask_choice "Choose edition [1=Basic, 2=Advanced] (default 2): " PANEL_EDITION_CHOICE '^[12]$' "2" "Enter 1 or 2."
if [[ "$PANEL_EDITION_CHOICE" == "1" ]]; then PANEL_EDITION="basic"; else PANEL_EDITION="advanced"; fi
ok "Edition: ${BLD}${PANEL_EDITION}${RST}"

# --------------------------------------------------------------------------
# Q1. Domain — panel/API host. The local node (if the operator wants one) is
# offered only after the panel itself is fully installed and working.
echo
say "Step 2 of 4 — Domain"
echo
echo "  ${BLD}Direct domain${RST} — DNS-only A record straight to this server. Carries the"
echo "                  panel and every API / live request. Real TLS terminates here."
echo
ask_domain "Domain for panel + API (format: panel.example.com): " PANEL_DOMAIN
DIRECT_DOMAIN="$PANEL_DOMAIN"


CF_TOKEN=""
CF_ACCOUNT_ID=""
CF_ZONE_ID=""

ask "Admin username [admin]: " ADMIN_USER
ADMIN_USER=${ADMIN_USER:-admin}
ask_pw "Admin password (leave blank to auto-generate): " ADMIN_PASS
if [[ -z "$ADMIN_PASS" ]]; then
  ADMIN_PASS=$(rand_pass)
  AUTO_PASS=1
fi

# --------------------------------------------------------------------------
# Q2. Subscription domain — reuse panel or dedicated (nginx :443 → /sub)
echo
say "Step 3 of 4 — Subscription links"
echo "  Users import their configs from a public /sub URL. Reuse the direct domain,"
echo "  or serve /sub from a dedicated hostname on :443."
ask "Use direct domain for subscription links? [Y/n]: " SUB_SAME
SUB_SAME=${SUB_SAME:-Y}
if [[ "$SUB_SAME" =~ ^[Yy] ]]; then
  SUB_USE_PANEL=1
  SUB_DOMAIN=""
else
  SUB_USE_PANEL=0
  ask_domain "Subscription hostname (format: sub.example.com): " SUB_DOMAIN
fi

# Panel install no longer asks for a global VPN/root domain. VPN traffic is
# configured per node (including the local node below), so keep panel TLS to
# panel + optional subscription host only.
VPN_USE_PANEL=0
VPN_DOMAIN=""
TLS_MODE=1
ROOT_DOMAIN=""
DNS_API=""

# --------------------------------------------------------------------------
# Q3. Optional integrations
echo
say "Step 4 of 4 — Integrations (all optional)"
ask "Telegram bot token (optional, Enter to skip): " BOT_TOKEN
ask "Telegram admin chat ID (optional, Enter to skip): " BOT_ADMIN_CHAT

# --------------------------------------------------------------------------
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
export -n GITHUB_TOKEN
DB_PATH="$DB_DEFAULT"
REPO="$REPO_DEFAULT"
repo_token=""
official_git() {
  local token="$1" auth
  shift
  local -a config=(-c credential.helper= -c http.followRedirects=false -c http.extraHeader=)
  if [[ -n "$token" ]]; then
    auth=$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')
    config+=(--config-env="http.$REPO.extraHeader=REIGNOVAX_GIT_AUTH")
  fi
  REIGNOVAX_GIT_AUTH="Authorization: Basic ${auth:-}" GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false LC_ALL=C \
    git "${config[@]}" "$@"
}

github_auth_required() {
  [[ "$1" == *"could not read Username"* || "$1" == *"Authentication failed"* ||
     "$1" == *"Repository not found"* || "$1" =~ returned[[:space:]]error:[[:space:]](401|404) ]]
}

# Auto-picked, not asked
PANEL_PORT=$(pick_port)
PANEL_PATH=${PANEL_PATH:-dash}

# --------------------------------------------------------------------------
REIGNOVAX_RELEASE_TAG=""
source_name="local checkout"
source_ref=""
target_ref=""
if [[ "$INSTALL_SOURCE" == "local" ]]; then
  command -v git >/dev/null 2>&1 || pkg_install git ca-certificates
  say "Using the local checkout at ${LOCAL_SOURCE_ROOT} (${REPO_BRANCH})"
  _local_dirty=""
  if [[ -n "$(git -C "$LOCAL_SOURCE_ROOT" status --porcelain --untracked-files=normal 2>/dev/null)" ]]; then
    _local_dirty="-dirty"
  fi
  if [[ -z "$_local_dirty" ]]; then
    _local_tag="$(git -C "$LOCAL_SOURCE_ROOT" describe --tags --exact-match HEAD 2>/dev/null || true)"
    [[ "$_local_tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && REIGNOVAX_RELEASE_TAG="$_local_tag"
  fi
  ok "Local source ready — ${REPO_BRANCH}${_local_dirty}"
else
  say "Verifying access to ${REPO_SLUG} (${REPO_BRANCH})"
  command -v git >/dev/null 2>&1 || pkg_install git ca-certificates
  if ! repo_error=$(official_git "" ls-remote --exit-code "$REPO" "refs/heads/$REPO_BRANCH" 2>&1); then
    if ! github_auth_required "$repo_error"; then
      printf '%s\n' "$repo_error" >&2
      die "Could not read ${REPO_SLUG} (${REPO_BRANCH}). Check the branch and GitHub connectivity."
    fi
    if [[ -z "$GITHUB_TOKEN" ]]; then
      IFS= read -rs -u 3 -p "GitHub personal access token (read access to ${REPO_SLUG}): " GITHUB_TOKEN || GITHUB_TOKEN=""
      printf '\n'
    fi
    [[ "$GITHUB_TOKEN" =~ ^[A-Za-z0-9_]+$ ]] || die "Enter a valid GitHub read token."
    repo_token="$GITHUB_TOKEN"
    official_git "$repo_token" ls-remote --exit-code "$REPO" "refs/heads/$REPO_BRANCH" ||
      die "Could not read ${REPO_SLUG} (${REPO_BRANCH}). Check the token and branch."
  fi
  github_request() {
    local token="$1"
    if [[ -n "$token" ]]; then printf 'Authorization: Bearer %s\n' "$token"; fi |
      curl -fsS --max-time 12 --header @- -H 'Accept: application/vnd.github+json' \
        "https://api.github.com/repos/$REPO_SLUG$2"
  }

  stable_release_tag() {
    github_request "$1" /releases/latest | python3 -c '
import json, re, sys
try:
    release = json.load(sys.stdin)
    tag = release.get("tag_name", "")
    if not release.get("draft") and not release.get("prerelease") and re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        print(tag)
    else:
        sys.exit(1)
except (ValueError, TypeError, AttributeError):
    sys.exit(1)
'
  }

  source_name=dev
  source_ref=refs/heads/dev
  target_ref=refs/remotes/origin/dev
  if [[ "$REIGNOVAX_CHANNEL" == stable ]]; then
    command -v curl >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1 ||
      pkg_install curl python3 ca-certificates
    if ! REIGNOVAX_RELEASE_TAG=$(stable_release_tag "$repo_token" 2>/dev/null) &&
       { [[ -z "$GITHUB_TOKEN" ]] || ! REIGNOVAX_RELEASE_TAG=$(stable_release_tag "$GITHUB_TOKEN" 2>/dev/null); }; then
      die "No accessible stable GitHub Release. Publish a vX.Y.Z release from main first, or use --dev on a test VPS."
    fi
    source_name="$REIGNOVAX_RELEASE_TAG"
    source_ref="refs/tags/$REIGNOVAX_RELEASE_TAG"
    target_ref=refs/reignovax/stable
    official_git "$repo_token" ls-remote --exit-code "$REPO" "$source_ref" >/dev/null ||
      die "The official release tag $REIGNOVAX_RELEASE_TAG is unavailable."
  fi
  ok "Repository accessible — selected $source_name"
fi

if [[ "$PANEL_FRESH" != "0" ]] && previous_install_present; then
  # Offer the newest backup during an ordinary fresh install too. The archive
  # lives under /root and survives purge.sh; callers can override it explicitly.
  if [[ -z "${RESTORE_ARCHIVE:-}" ]]; then
    RESTORE_ARCHIVE="$(ls -1t /root/autoscript-backup-*.tar.gz 2>/dev/null | head -n1 || true)"
  fi
  if [[ "$PANEL_FRESH" != "1" && "$PANEL_FRESH" != "keep" ]]; then
    echo
    warn "An old installation was detected on this server."
    echo
    echo "  ${BLD}1)${RST} Remove old installation"
    echo "     Deletes ${RED}ALL${RST} panel data: accounts, nodes, settings, usage, logs."
    echo "     A new install UUID is created, so every browser that opened the"
    echo "     old panel automatically clears its saved panel data."
    echo
    echo "  ${BLD}2)${RST} Keep old data"
    echo "     Rebuilds services, nginx and certificates, but keeps accounts,"
    echo "     nodes, settings, usage and secrets. The install UUID stays the"
    echo "     same, so browsers keep their saved data."
    echo
    _choice=""
    if [[ -r /dev/tty ]]; then
      while :; do
        IFS= read -r -p "  Choose 1 or 2 [2]: " _choice </dev/tty || _choice=""
        _choice="${_choice:-2}"
        case "$_choice" in
          1)
            IFS= read -r -p "  This permanently deletes all panel data. Type DELETE to confirm: " _confirm </dev/tty || _confirm=""
            if [[ "$_confirm" == "DELETE" ]]; then break; fi
            warn "Not confirmed — choose again."
            ;;
          2) break ;;
          *) warn "Please type 1 or 2." ;;
        esac
      done
    else
      # Non-interactive: never delete data unless explicitly asked (--fresh).
      _choice="2"
      say "No terminal: keeping old data (pass --fresh to remove it)."
    fi
    [[ "$_choice" == "1" ]] && PANEL_FRESH=1 || PANEL_FRESH=keep
  fi
  if [[ "$PANEL_FRESH" == "keep" ]]; then
    INSTALL_ID_MODE="keep"
    # The panel database and the agent.env secrets stay: remote nodes are paired
    # with NODE_SHARED_SECRET, so rotating it would cut them off.
    KEEP_SECRETS=1
    if [[ -f "$PURGE_SCRIPT" ]]; then
      say "Rebuilding services and keeping old data"
      KEEP_ACME="$FRESH_KEEP_ACME" KEEP_DB=1 KEEP_ENV=1 bash "$PURGE_SCRIPT" || warn "cleanup reported errors — continuing"
      ok "Old services removed; panel data, secrets and install UUID kept."
    else
      warn "purge.sh not found — installing on top of the existing data"
    fi
  elif [[ "$PANEL_FRESH" == "1" ]]; then
    INSTALL_ID_MODE="fresh"
    if [[ -f "$PURGE_SCRIPT" ]]; then
      say "Removing the previous installation (fresh install)"
      KEEP_ACME="$FRESH_KEEP_ACME" KEEP_DB=0 bash "$PURGE_SCRIPT" || warn "purge reported errors — continuing"
      ok "Old installation removed."
    else
      warn "purge.sh not found — continuing without a clean slate"
    fi
    # A reinstall is destructive by design, but an operator may explicitly
    # bring back a backup made by `reignovax backup`. Restore only the panel data
    # paths; services/configuration are always generated fresh below.
    if [[ -n "${RESTORE_ARCHIVE:-}" && -f "${RESTORE_ARCHIVE}" ]]; then
      echo
      warn "Restore requested: ${RESTORE_ARCHIVE}"
      echo "  This restores previous accounts, settings and usage data into this fresh install."
      if [[ -r /dev/tty ]]; then
        IFS= read -r -p "  Restore existing account/data? [Y/N]: " _restore </dev/tty || _restore="n"
      else
        _restore="${RESTORE_EXISTING_DATA:-n}"
      fi
      if [[ "${_restore:-n}" =~ ^[Yy] ]]; then
        tar -xzf "$RESTORE_ARCHIVE" -C / --warning=no-unknown-keyword 2>/dev/null || \
          warn "Backup extraction reported an error; continuing with the recoverable data."
        # The restored database contains a fleet paired with the secrets from
        # the restored agent.env. Rotating NODE_SHARED_SECRET here makes every
        # remote node fail its next heartbeat and leaves account pushes waiting
        # forever, even though the local panel still works. Preserve all restored
        # secrets for this run; ports and generated service files are rebuilt
        # normally below.
        KEEP_SECRETS=1
        ok "Previous account/data restored. Services and routing will be rebuilt fresh."
      else
        say "Starting with a completely fresh account/data setup."
      fi
    fi
  fi
elif [[ "$PANEL_FRESH" == "0" ]] && previous_install_present; then
  # --no-fresh: installing on top without touching data — keep the same UUID.
  INSTALL_ID_MODE="keep"
fi

if [[ "$INSTALL_ID_MODE" == "keep" ]]; then
  # Keep the old UUID. An older install that never had one leaves this empty:
  # the panel then keeps using the id already stored in its database, so
  # browsers are not wiped either.
  PANEL_INSTALL_ID="$PREV_INSTALL_ID"
  if [[ -n "$PANEL_INSTALL_ID" ]]; then ok "Keeping install UUID ${PANEL_INSTALL_ID}"; fi
else
  PANEL_INSTALL_ID="$(new_install_id | tr -d '[:space:]')"
  ok "New install UUID ${PANEL_INSTALL_ID}"
fi


# --------------------------------------------------------------------------
say "Installing system packages"
say "Platform: ${OS_NAME:-linux} (${OS_FAMILY}/${PKG}) on ${ARCH} · virtualization: ${VIRT}"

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
Description=Restore ReignovaX VPN iptables rules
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
[[ "$VIRT_CONTAINER" == "1" ]] && warn "Container virtualization (${VIRT}) detected — kernel-level shaping/BBR may be restricted by the host."
export DEBIAN_FRONTEND=noninteractive
pkg_update
pkg_install \
  git curl wget ca-certificates jq socat cron sqlite3 \
  python3 python3-venv python3-pip \
  nginx openssh-server iproute2 iptables uuid-runtime openssl \
  stunnel4 ssl-cert \
  fail2ban ufw unzip build-essential

# Node 22+ is required by the current web UI toolchain.
ensure_node22

# --------------------------------------------------------------------------
say "Removing any Cloudflare WARP / Zero Trust remnants"
systemctl disable --now warp-svc 2>/dev/null || true
systemctl disable --now cloudflared 2>/dev/null || true
pkg_remove cloudflare-warp cloudflared >/dev/null 2>&1 || true
rm -rf /etc/cloudflared /var/lib/cloudflared /etc/apt/sources.list.d/cloudflare* \
       /usr/local/bin/cloudflared 2>/dev/null || true
ok "Cloudflare components removed."

systemctl enable --now ssh 2>/dev/null || systemctl enable --now sshd 2>/dev/null || true

# --------------------------------------------------------------------------
if [[ "$INSTALL_SOURCE" == "local" ]]; then
  say "Installing the local checkout from ${LOCAL_SOURCE_ROOT}"
  command -v git >/dev/null 2>&1 || pkg_install git ca-certificates
  rm -rf "$INSTALL_ROOT"
  install -d -m 0700 "$INSTALL_ROOT"
  ( cd "$LOCAL_SOURCE_ROOT" && tar -cf - \
      --exclude=./.git --exclude=./node_modules --exclude=./.output --exclude=./dist \
      --exclude=./backend/.venv --exclude=./.venv --exclude=./.cache \
      --exclude=.git --exclude=node_modules --exclude=.output --exclude=dist \
      --exclude=.venv --exclude=.cache . ) |
    tar -xf - -C "$INSTALL_ROOT" ||
    die "Could not copy the local checkout to ${INSTALL_ROOT}."
  cp -a "$LOCAL_SOURCE_ROOT/.git" "$INSTALL_ROOT/.git"
  chmod 700 "$INSTALL_ROOT" "$INSTALL_ROOT/.git"
  INSTALLED_COMMIT=$(git -C "$INSTALL_ROOT" rev-parse --short HEAD)
  if [[ -n "$(git -C "$LOCAL_SOURCE_ROOT" status --porcelain --untracked-files=normal 2>/dev/null)" ]]; then
    INSTALLED_COMMIT="${INSTALLED_COMMIT}-dirty"
  fi
  ok "Installed $source_name @ $INSTALLED_COMMIT"
else
  say "Fetching $source_name from the official ${BRAND_NAME_DEFAULT} repository"
  if [[ ! -d "$INSTALL_ROOT/.git" ]]; then
    install -d -m 0700 "$INSTALL_ROOT"
    git -C "$INSTALL_ROOT" init --quiet
  fi
  if git -C "$INSTALL_ROOT" config --local --get remote.origin.url >/dev/null 2>&1; then
    git -C "$INSTALL_ROOT" remote set-url origin "$REPO"
  else
    git -C "$INSTALL_ROOT" remote add origin "$REPO"
  fi
  official_git "$repo_token" -C "$INSTALL_ROOT" fetch --no-tags --force "$REPO" "+$source_ref:$target_ref" ||
    die "Fetch of ${REPO_SLUG} failed — check repository access and try again."
  chmod 700 "$INSTALL_ROOT" "$INSTALL_ROOT/.git"
  git -C "$INSTALL_ROOT" checkout -f -B "$REPO_BRANCH" "$target_ref"
  INSTALLED_COMMIT=$(git -C "$INSTALL_ROOT" rev-parse --short HEAD)
  ok "Checked out $source_name @ $INSTALLED_COMMIT"
fi

# --------------------------------------------------------------------------
say "Building the web UI (Node server bundle)"
CLI_NAME=$(bash "$INSTALL_ROOT/backend/cli.sh" --name)
build_web_ui || warn "SPA build failed — panel will not load until you run '$CLI_NAME update'."

# --------------------------------------------------------------------------
say "Installing acme.sh"
ACME_HOME="$HOME/.acme.sh"
ACME="$ACME_HOME/acme.sh"
if [[ ! -x "$ACME" ]]; then
  curl -fsSL https://get.acme.sh | sh -s email=admin@"${PANEL_DOMAIN#*.}"
fi
"$ACME" --set-default-ca --server letsencrypt

mkdir -p "$CONF_DIR/certs" "$CONF_DIR/uploads" /var/lib/autoscript
CERT_DIR="$CONF_DIR/certs"

cert_cache_kind() {
  local primary="$1" min_seconds="$2"
  shift 2
  local kind cache file names need usable
  for kind in ecc rsa; do
    cache="$ACME_HOME/$primary"
    [[ "$kind" == ecc ]] && cache="${cache}_ecc"
    file="$cache/fullchain.cer"
    [[ -s "$file" && -s "$cache/$primary.key" ]] || continue
    openssl x509 -in "$file" -checkend "$min_seconds" -noout >/dev/null 2>&1 || continue
    names="$(openssl x509 -in "$file" -noout -ext subjectAltName 2>/dev/null | grep -oE 'DNS:[^,[:space:]]+' | sed 's/^DNS://')" || continue
    usable=1
    for need in "$@"; do
      if grep -Fqix -- "$need" <<< "$names"; then
        continue
      fi
      if [[ "$need" != \*.* && "$need" == *.* ]] && grep -Fqix -- "*.${need#*.}" <<< "$names"; then
        continue
      fi
      usable=0
      break
    done
    if [[ "$usable" == 1 ]]; then
      printf '%s' "$kind"
      return 0
    fi
  done
  return 1
}

issue_http01() (
  if systemctl is-active --quiet nginx; then
    trap 'systemctl start nginx >/dev/null 2>&1 || warn "Could not restart nginx after HTTP-01."' EXIT
    systemctl stop nginx || return 1
  fi
  "$ACME" --issue --standalone "$@"
)

issue_cert() {
  local mode="$1" primary="$2" rc=0 domain
  shift 2
  local args=() force=()
  if cert_cache_kind "$primary" 2592000 "$@" >/dev/null; then
    ok "Existing certificate for ${primary} still covers $* — reusing it"
    return 0
  fi
  if [[ -s "$ACME_HOME/${primary}_ecc/fullchain.cer" ]]; then
    force=(--force)
  fi
  for domain in "$@"; do
    args+=(-d "$domain")
  done
  if [[ "$mode" == wildcard ]]; then
    "$ACME" --issue --dns "$DNS_API" "${args[@]}" --keylength ec-384 "${force[@]}" || rc=$?
  else
    issue_http01 "${args[@]}" --keylength ec-384 "${force[@]}" || rc=$?
  fi
  if [[ "$rc" != 0 && "$rc" != 2 ]]; then
    warn "acme.sh could not issue a certificate (exit code $rc)."
    return "$rc"
  fi
}

tls_attempt() {
  local mode=single primary="$PANEL_DOMAIN" kind
  local required=("$PANEL_DOMAIN") install_args=()
  if [[ "$TLS_MODE" == "2" ]]; then
    mode=wildcard
    primary="$ROOT_DOMAIN"
    required=("$ROOT_DOMAIN" "*.$ROOT_DOMAIN")
    say "Issuing wildcard cert for *.${ROOT_DOMAIN} via ${DNS_API}"
  else
    if [[ -n "${VPN_DOMAIN:-}" && "$VPN_DOMAIN" != "$PANEL_DOMAIN" ]]; then
      required+=("$VPN_DOMAIN")
    fi
    if [[ -n "${SUB_DOMAIN:-}" && "$SUB_DOMAIN" != "$PANEL_DOMAIN" && "$SUB_DOMAIN" != "${VPN_DOMAIN:-}" ]]; then
      required+=("$SUB_DOMAIN")
    fi
    say "Issuing certificate for ${required[*]} via HTTP-01"
  fi
  issue_cert "$mode" "$primary" "${required[@]}" || return 1
  kind="$(cert_cache_kind "$primary" 0 "${required[@]}")" || {
    warn "acme.sh has no usable certificate and key for ${required[*]}."
    return 1
  }
  if [[ "$kind" == ecc ]]; then
    install_args=(--ecc)
  fi
  "$ACME" --install-cert -d "$primary" "${install_args[@]}" \
     --fullchain-file "$CERT_DIR/fullchain.pem" \
     --key-file "$CERT_DIR/privkey.pem" \
     --reloadcmd "systemctl reload-or-restart nginx; systemctl restart autoscript-agent xray 2>/dev/null || true" || return 1
  [[ -s "$CERT_DIR/fullchain.pem" && -s "$CERT_DIR/privkey.pem" ]]
}

while ! tls_attempt; do
  echo
  warn "TLS could not be issued for ${BLD}${PANEL_DOMAIN}${RST}."
  if [[ "$TLS_MODE" == "2" ]]; then
    echo "  Check the DNS provider credentials and any DNS-01 error above."
  else
    echo "  Check the exact ACME error above, the hostname's DNS records, and port 80."
  fi
  echo "  The installer has NOT failed — you can point DNS and retry, or use a"
  echo "  different domain right now."
  echo
  ask "Retry TLS? (r)etry same domain / (n)ew domain / (s)kip for now [r/n/s]: " TLS_RETRY
  case "${TLS_RETRY:-r}" in
    [Nn]*)
      ask_domain "New domain for panel + API (format: panel.example.com): " PANEL_DOMAIN
      DIRECT_DOMAIN="$PANEL_DOMAIN"
      [[ "$SUB_USE_PANEL" == "1" ]] && SUB_DOMAIN=""
      ;;
    [Ss]*)
      warn "Continuing without a trusted certificate — a self-signed cert will be used."
      mkdir -p "$CERT_DIR"
      openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
        -subj "/CN=${PANEL_DOMAIN}" \
        -keyout "$CERT_DIR/privkey.pem" -out "$CERT_DIR/fullchain.pem" >/dev/null 2>&1 || true
      if [[ -s "$CERT_DIR/fullchain.pem" && -s "$CERT_DIR/privkey.pem" ]]; then
        warn "Self-signed TLS in place. Re-issue later with: $CLI_NAME set-domain"
        break
      fi
      warn "Self-signed fallback failed — let's try a domain again."
      ;;
    *) : ;;  # retry the same domain
  esac
done
chmod 600 "$CERT_DIR/privkey.pem"
ok "TLS installed at $CERT_DIR"


# --------------------------------------------------------------------------
say "Writing agent config"

# Every install gets its OWN randomly generated secrets — nothing is shipped or
# hardcoded in the repo, so no two deployments ever share a key.
#
#   * Running the installer from the link = a FRESH install -> brand-new
#     JWT/bot/gate/node secrets are minted.
#   * Updating in place (reignovax update / migrate.sh) never touches agent.env,
#     so an update always keeps the existing tokens.
#   * KEEP_SECRETS=1 ./install.sh re-runs the installer but preserves whatever
#     is already in agent.env (useful when re-running against a live fleet).
#   * Restoring a backup enables KEEP_SECRETS automatically because its database
#     and remote nodes are already paired with the restored NODE_SHARED_SECRET.
env_val() {  # env_val VAR - read a value out of the existing agent.env
  [ -r "$CONF_DIR/agent.env" ] || return 0
  grep -E "^$1=" "$CONF_DIR/agent.env" | tail -n1 | cut -d= -f2- | tr -d "\"'"
}
gen_secret() {  # gen_secret VAR [generator...]
  local var="$1"; shift
  local cur=""
  [ "${KEEP_SECRETS:-0}" = "1" ] && cur="$(env_val "$var")"
  printf -v "$var" '%s' "${cur:-$("$@")}"
}
rand_hex() { openssl rand -hex 32; }
rand_port() { echo $(( ( RANDOM % 20000 ) + 20000 )); }

gen_secret JWT_SECRET         rand_hex
gen_secret BOT_INTERNAL_TOKEN rand_hex
gen_secret GATE_SECRET        rand_hex
gen_secret NODE_SHARED_SECRET rand_hex
# random local-only port for the Node web server (FastAPI reverse-proxies to it)
gen_secret WEB_INTERNAL_PORT  rand_port


# passlib bcrypt (matches the agent's verifier)
python3 -m venv "$INSTALL_ROOT/backend/.venv"
"$INSTALL_ROOT/backend/.venv/bin/pip" install --upgrade pip >/dev/null
"$INSTALL_ROOT/backend/.venv/bin/pip" install -r "$INSTALL_ROOT/backend/agent/requirements.txt"
ADMIN_HASH=$("$INSTALL_ROOT/backend/.venv/bin/python" -c \
  "from passlib.hash import bcrypt,argon2; import sys; print(argon2.hash(sys.argv[1]))" "$ADMIN_PASS")

umask 077
# ---------------------------------------------------------------------------
# agent.env is `source`d by plain shell (backend/scripts/*.sh, cli.sh) AND read
# by systemd EnvironmentFile=. Both parsers are far stricter than a bash script:
#   * systemd does not support comments mid-value, `$(...)`, or line folding;
#   * anything that survives into the file with an unbalanced quote turns every
#     following line into string content, and the next literal `(` then blows up
#     as "syntax error near unexpected token `('".
# The previous version built this file from an UNQUOTED heredoc, so the doc
# comments in it were themselves expanded at install time (the backticks around
# `reignovax update` ran as command substitution) and the parentheses in
# "(git fetch)" / "(umask 077)" landed in the file as bare shell tokens.
# It is now written key-by-key with single-quote escaping and no comments, so
# no value can ever break out of its quoting.
env_put() {  # env_put KEY VALUE - append KEY='VALUE' with ' safely escaped
  local k="$1" v="${2-}"
  printf "%s='%s'\n" "$k" "${v//\'/\'\\\'\'}" >>"$CONF_DIR/agent.env"
}

# Read carry-over values BEFORE truncating the file (env_val reads it).
PREV_TRUSTED_IPS="$(env_val PANEL_TRUSTED_IPS)"
PREV_SUB_CACHE_TTL="$(env_val SUB_DATA_CACHE_TTL)"
# Keep the resolved value in this shell as well as in agent.env.  `env_put`
# writes a file; it does not assign a shell variable.  Under `set -u`, using
# PANEL_TRUSTED_IPS later while configuring fail2ban therefore aborted clean
# installs which had no inherited allowlist.
PANEL_TRUSTED_IPS_VALUE="${PANEL_TRUSTED_IPS:-$PREV_TRUSTED_IPS}"

: >"$CONF_DIR/agent.env"
chmod 600 "$CONF_DIR/agent.env"

env_put PANEL_DOMAIN         "${PANEL_DOMAIN}"
env_put PANEL_DIRECT_DOMAIN  "${DIRECT_DOMAIN}"
env_put PANEL_PORT           "${PANEL_PORT}"
env_put PANEL_PATH           "${PANEL_PATH}"
env_put PANEL_EDITION        "${PANEL_EDITION:-advanced}"
env_put GATE_SECRET          "${GATE_SECRET}"
env_put NODE_SHARED_SECRET   "${NODE_SHARED_SECRET}"
env_put DB_PATH              "${DB_PATH}"
env_put PANEL_DB_PATH        "/var/lib/autoscript/panel.db"
env_put PANEL_STATE_PATH     "${CONF_DIR}/panel-state.json"
env_put JWT_SECRET           "${JWT_SECRET}"
env_put BOT_INTERNAL_TOKEN   "${BOT_INTERNAL_TOKEN}"
env_put ADMIN_USER           "${ADMIN_USER}"
env_put ADMIN_HASH           "${ADMIN_HASH}"
env_put REPO_URL             "${REPO}"
env_put GITHUB_TOKEN         "${GITHUB_TOKEN}"
env_put REPO_BRANCH          "${REPO_BRANCH}"
env_put REIGNOVAX_CHANNEL    "$REIGNOVAX_CHANNEL"
env_put REIGNOVAX_RELEASE_TAG "$REIGNOVAX_RELEASE_TAG"
env_put INSTALL_ROOT         "${INSTALL_ROOT}"
env_put UPLOAD_DIR           "${CONF_DIR}/uploads"
env_put AGENT_URL            "http://127.0.0.1:${PANEL_PORT}"
env_put CERT_FULLCHAIN       "${CERT_DIR}/fullchain.pem"
env_put CERT_KEY             "${CERT_DIR}/privkey.pem"
env_put WEB_INTERNAL_PORT    "${WEB_INTERNAL_PORT}"
# The Telegram bot reads ALL of its data through the panel so that usage,
# statistics and account info have exactly one source of truth.
env_put PANEL_URL            "http://127.0.0.1:${WEB_INTERNAL_PORT}"
env_put PANEL_PG_URL         "${PANEL_PG_URL:-}"
env_put PANEL_REDIS_URL      "${PANEL_REDIS_URL:-}"
env_put PANEL_QUEUE          "${PANEL_QUEUE:-0}"
env_put PANEL_SCHEDULER      "${PANEL_SCHEDULER:-1}"
# Durable driver + web fan-out. Both default to the single-VPS behaviour
# (empty ⇒ sqlite; WEB_CLUSTER=1 ⇒ one web process). The scale profile / the
# PANEL_STACK block below flip these to postgres / auto. postgresEnabled() needs
# PANEL_DB=postgres AND a URL, so an empty value here can never surprise-enable PG.
env_put PANEL_DB             "${PANEL_DB:-}"
env_put WEB_CLUSTER          "${WEB_CLUSTER:-1}"
env_put WORKER_INTERNAL_PORT "${WORKER_INTERNAL_PORT:-3010}"
# Comma-separated IPs/CIDRs that must never be banned by the
# [autoscript-panel] fail2ban jail (see below). Preserved across re-installs
# via env_val so an admin's allowlist survives `reignovax update`.
env_put PANEL_TRUSTED_IPS    "$PANEL_TRUSTED_IPS_VALUE"
# Server-side TTL (seconds) for the public /sub/{token}/data payloads. Keeps a
# room full of open subscription tabs from re-running the sqlite read + traffic
# reconciliation on every 8s poll. 0 disables the cache.
env_put SUB_DATA_CACHE_TTL   "${SUB_DATA_CACHE_TTL:-${PREV_SUB_CACHE_TTL:-60}}"
env_put BRAND_NAME           "${BRAND_NAME_DEFAULT}"
env_put BRAND_SLUG           "${BRAND_SLUG_DEFAULT}"
# Install identity (see "install identity" above). Empty = keep the id the
# panel database already holds (older install kept with "keep old data").
if [[ -n "${PANEL_INSTALL_ID:-}" ]]; then
  env_put PANEL_INSTALL_ID   "${PANEL_INSTALL_ID}"
  printf '%s\n' "${PANEL_INSTALL_ID}" >"$CONF_DIR/install-id"
  chmod 644 "$CONF_DIR/install-id" 2>/dev/null || true
fi

# Fail loudly here rather than leaving every service to crash-loop on a bad env
# file: `bash -n` catches exactly the "syntax error near unexpected token" class
# of breakage that this file used to ship with.
if ! bash -n "$CONF_DIR/agent.env" 2>/dev/null; then
  bash -n "$CONF_DIR/agent.env" || true
  die "Generated $CONF_DIR/agent.env is not valid shell — refusing to continue."
fi
chmod 600 "$CONF_DIR/agent.env"

# --------------------------------------------------------------------------
say "Seeding DB defaults"
"$INSTALL_ROOT/backend/.venv/bin/python" - <<PY
import sqlite3, pathlib
db_path = "${DB_PATH}"
pathlib.Path(db_path).parent.mkdir(parents=True, exist_ok=True)
con = sqlite3.connect(db_path)
con.executescript("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);")
def kv(k,v):
    con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(k,v))
kv("panel.domain",       "${PANEL_DOMAIN}")
kv("panel.directDomain", "${DIRECT_DOMAIN}")
kv("panel.port",         "${PANEL_PORT}")
kv("panel.path",         "${PANEL_PATH}")
kv("panel.tlsMode",      "wildcard" if "${TLS_MODE}"=="2" else "single")
kv("panel.dnsProvider",  "${DNS_API}")
kv("panel.rootDomain",   "${ROOT_DOMAIN}")
kv("panel.tlsPorts",     "${TLS_PORTS_DEFAULT}")
kv("panel.plainPorts",   "${PLAIN_PORTS_DEFAULT}")
kv("vpn.usePanelDomain", "${VPN_USE_PANEL}")
kv("vpn.domain",         "${VPN_DOMAIN}")
kv("subscription.usePanelDomain", "${SUB_USE_PANEL}")
kv("subscription.publicDomain",   "${SUB_DOMAIN}")
kv("bot.token",          "${BOT_TOKEN}")
kv("bot.adminChatId",    "${BOT_ADMIN_CHAT}")
kv("bot.enabled",        "1" if "${BOT_TOKEN}" else "0")
kv("bot.welcomeText",    "Welcome! Tap a plan to purchase.")
kv("bot.paymentInstructions","Send payment and reply here with a receipt screenshot.")
kv("bot.autoDeleteMinutes","10")
kv("brand.name",         "${BRAND_NAME_DEFAULT}")
kv("brand.slug",         "${BRAND_SLUG_DEFAULT}")
con.commit(); con.close()
PY

# --------------------------------------------------------------------------
say "Rendering Nginx vhost (VPN protocols on Cloudflare ports)"
# Retire the distro placeholder vhost BEFORE rendering ours: it also claims
# `default_server` on :80, and apply_settings.sh ends with `nginx -t`, which
# would abort with "a duplicate default server for 0.0.0.0:80".
rm -f /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf
bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh"

systemctl enable --now nginx
systemctl reload-or-restart nginx

# --------------------------------------------------------------------------
say "Installing systemd units"

# --------------------------------------------------------------------------
# Optional maturity stack: Postgres + Redis. Entirely opt-in via
# PANEL_STACK=1 so the classic one-VPS install is byte-for-byte unchanged.
if [ "${PANEL_STACK:-0}" = "1" ]; then
  say "Provisioning Postgres + Redis"
  pkg_install postgresql redis || true
  systemctl enable --now postgresql >/dev/null 2>&1 || true
  systemctl enable --now redis-server >/dev/null 2>&1 || systemctl enable --now redis >/dev/null 2>&1 || true

  # Create the role/database only if missing; never touch an existing one.
  PANEL_PG_PASS="$(env_val PANEL_PG_PASS)"; [ -n "$PANEL_PG_PASS" ] || PANEL_PG_PASS="$(openssl rand -hex 16)"
  su - postgres -c "psql -tAc \"SELECT 1 FROM pg_roles WHERE rolname='autoscript'\"" 2>/dev/null | grep -q 1 || \
    su - postgres -c "psql -c \"CREATE ROLE autoscript LOGIN PASSWORD '${PANEL_PG_PASS}'\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='autoscript'\"" 2>/dev/null | grep -q 1 || \
    su - postgres -c "createdb -O autoscript autoscript" >/dev/null 2>&1 || true

  PANEL_PG_URL="postgres://autoscript:${PANEL_PG_PASS}@127.0.0.1:5432/autoscript"
  PANEL_REDIS_URL="redis://127.0.0.1:6379/0"
  # Persist for the services (the heredoc above already ran on a fresh box).
  sed -i "s|^PANEL_PG_URL=.*|PANEL_PG_URL='${PANEL_PG_URL}'|;
          s|^PANEL_REDIS_URL=.*|PANEL_REDIS_URL='${PANEL_REDIS_URL}'|;
          s|^PANEL_DB=.*|PANEL_DB='postgres'|;
          s|^PANEL_QUEUE=.*|PANEL_QUEUE='1'|" "$CONF_DIR/agent.env"
  grep -q '^PANEL_PG_PASS=' "$CONF_DIR/agent.env" || echo "PANEL_PG_PASS='${PANEL_PG_PASS}'" >>"$CONF_DIR/agent.env"

  # Idempotent schema apply. Exits 0 even when Postgres is unreachable, so a
  # database problem can never leave the operator without a panel.
  PANEL_PG_URL="$PANEL_PG_URL" /usr/bin/node "$INSTALL_ROOT/scripts/pg-migrate.mjs" || true
  PANEL_WORKER=1

  # Scale web tier: serve the worker's shared Redis snapshot (its own ingest
  # maps are empty once PANEL_QUEUE offloads accounting to the worker) and use
  # every core via WEB_CLUSTER. The web role is set ONLY here, as a systemd
  # drop-in on the web unit — NEVER written to agent.env — because role() reads
  # ROLE||PANEL_ROLE from that shared file, so a role there would also mis-role
  # the worker process. The worker keeps PANEL_ROLE=worker from its own unit and
  # stays the sole ingest owner (the one process whose maps are populated).
  install -d /etc/systemd/system/autoscript-web.service.d
  printf '[Service]\nEnvironment=PANEL_ROLE=web\n' \
    >/etc/systemd/system/autoscript-web.service.d/scale.conf
else
  # Not a scale box: drop any web-role override left by a previous scale install.
  # Left in place it would force this single web process to role=web — and with
  # no worker publishing the shared snapshot it would then serve an empty feed.
  rm -f /etc/systemd/system/autoscript-web.service.d/scale.conf 2>/dev/null || true
fi

mkdir -p /usr/local/etc/xray
# Bug 3: refuse to co-exist with the new node agent shaper. Both paths
# unconditionally take over the WAN root qdisc and will silently destroy
# each other's tc state.
if systemctl is-enabled autoscript-node.service >/dev/null 2>&1; then
  die "The new node agent (autoscript-node.service) is enabled on this box. The legacy per-UID shaper (autoscript-ip-limit) and the new per-IP shaper both take exclusive ownership of the WAN root qdisc. Run node/uninstall.sh first, then re-run backend/install.sh."
fi
install -m 644 "$INSTALL_ROOT/backend/systemd/autoscript-agent.service"    /etc/systemd/system/
install -m 644 "$INSTALL_ROOT/backend/systemd/autoscript-bot.service"      /etc/systemd/system/
install -m 644 "$INSTALL_ROOT/backend/systemd/autoscript-web.service"      /etc/systemd/system/
install -m 644 "$INSTALL_ROOT/backend/systemd/autoscript-ssh-ws.service"   /etc/systemd/system/
install -m 644 "$INSTALL_ROOT/backend/systemd/autoscript-worker.service"   /etc/systemd/system/
systemctl daemon-reload
systemctl enable autoscript-agent autoscript-bot autoscript-web autoscript-ssh-ws
# `enable --now` does NOT restart a unit that is already running, so on a
# re-install the agent would keep serving the previous PANEL_PORT from the old
# agent.env while UFW only opens the new one (silent connection timeouts).
systemctl restart autoscript-agent autoscript-bot autoscript-web autoscript-ssh-ws

# The worker is opt-in: it only earns its keep once Redis is present, and a
# single-VPS panel is perfectly happy running everything inline.
if [ "${PANEL_WORKER:-0}" = "1" ]; then
  systemctl enable autoscript-worker
  systemctl restart autoscript-worker
else
  systemctl disable --now autoscript-worker >/dev/null 2>&1 || true
fi


# --------------------------------------------------------------------------
say "Configuring fail2ban"
mkdir -p /etc/fail2ban/filter.d
FAIL2BAN_IGNORE_IPS="${PANEL_TRUSTED_IPS_VALUE//,/ }"
cat >/etc/fail2ban/filter.d/autoscript-panel.conf <<'EOF'
[Definition]
failregex = ^.*Failed login for .* from <HOST>.*$
            ^.*panel-gate-reject <HOST>.*$
ignoreregex =
EOF
cat >/etc/fail2ban/jail.d/autoscript.conf <<EOF
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5
banaction = iptables-multiport
# Keep trusted panel operators reachable across a fail2ban restart. The update
# CLI adds its SSH peer here before rebuilding the panel, and this persistent
# setting survives the service reload performed below.
ignoreip = 127.0.0.1/8 ::1 ${FAIL2BAN_IGNORE_IPS}

[sshd]
enabled = true

# Deliberately more forgiving than [sshd]/[nginx-limit-req]: this jail once
# banned the ADMIN's own IP for 2h because reload/login retries against a
# CPU-saturated panel produced 5 panel-gate-reject lines inside 10 minutes.
# 8 hits / 15 min still catches real scanners (which fire far faster) but
# tolerates a human retry burst during a load spike. Additionally, requests
# from PANEL_TRUSTED_IPS log a non-matching "panel-gate-skip" line, so an
# allowlisted admin IP can never feed this jail at all.
[autoscript-panel]
enabled  = true
filter   = autoscript-panel
backend  = systemd
journalmatch = _SYSTEMD_UNIT=autoscript-agent.service
# Keep panel-login bans on the panel listeners only.  In particular, do not
# inherit iptables-multiport's all-port behaviour here: SSH has its own jail.
port     = ${PANEL_PORT},80,443
maxretry = 8
findtime = 15m
bantime  = 2h

# Reads BOTH nginx error logs: the multi-port panel/VPN vhost and the direct
# panel-web vhost. The /sub/ location's limit_req/limit_conn 429s are written
# to whichever vhost served them, so missing the second path silently dropped
# half the evidence for this jail.
[nginx-limit-req]
enabled = true
port    = http,https,${TLS_PORTS_DEFAULT//,/ },${PLAIN_PORTS_DEFAULT//,/ }
logpath = /var/log/nginx/autoscript-error.log
          /var/log/nginx/autoscript-panel-error.log
maxretry = 10
findtime = 5m
bantime  = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban || true

# --------------------------------------------------------------------------
say "Configuring firewall (backend: ${FW})"
fw_reset
fw_allow 22 'ssh'
# Panel HTTPS is served by nginx on :443 (and :80 redirects / ACME).
# PANEL_PORT is loopback-only now, so it must NOT be opened. VPN ports and the
# local node's control port are opened later, only if a node is installed.
fw_allow 80 'vortexa-panel-http'
fw_allow 443 'vortexa-panel-https'
fw_commit

# --------------------------------------------------------------------------
say "Installing admin CLI  ->  /usr/local/bin/$CLI_NAME"
install -m 755 "$INSTALL_ROOT/backend/cli.sh" "/usr/local/bin/$CLI_NAME"
[[ ! -L /usr/local/bin/autoscript || "$(readlink /usr/local/bin/autoscript)" != /usr/local/bin/vortexa ]] || rm -f /usr/local/bin/autoscript
rm -f /usr/local/bin/vortexa


# --------------------------------------------------------------------------
PANEL_URL="https://${PANEL_DOMAIN}/dash/"
CREDS_FILE="${CONF_DIR}/panel-credentials.txt"
cat >"$CREDS_FILE" <<EOF
${BRAND_NAME_DEFAULT} Panel credentials (keep this file secret)
====================================================
URL       : ${PANEL_URL}
Username  : ${ADMIN_USER}
Password  : ${ADMIN_PASS}
Build     : $source_name @ ${INSTALLED_COMMIT:-unknown}
Port      : ${PANEL_PORT}    (change: $CLI_NAME set-port)
Path slug : ${PANEL_PATH}    (change: $CLI_NAME set-path)
EOF
chmod 600 "$CREDS_FILE"

ok "Installation complete."
echo
echo "  ${BLD}Panel URL${RST}   : ${PANEL_URL}"
echo "  ${BLD}Username${RST}    : ${ADMIN_USER}"
[[ "${AUTO_PASS:-0}" == "1" ]] && echo "  ${BLD}Password${RST}    : ${ADMIN_PASS}   ${YLW}(auto-generated)${RST}"
echo "  ${BLD}Build${RST}       : $source_name @ ${INSTALLED_COMMIT:-unknown}   (check: $CLI_NAME version · upgrade: $CLI_NAME update)"
echo
echo "  ${BLD}Credentials${RST} : ${CREDS_FILE}   ·   ${BLD}Admin CLI${RST}: $CLI_NAME"
echo
echo "  ${BLD}Tip${RST}         : if you have a static IP, add it to PANEL_TRUSTED_IPS in"
echo "                ${CONF_DIR}/agent.env (comma-separated IPs/CIDRs), then"
echo "                'systemctl restart autoscript-agent'. Trusted IPs can never be"
echo "                banned by the [autoscript-panel] fail2ban jail."
echo "  ${BLD}If locked out${RST}: fail2ban-client status autoscript-panel"
echo "                fail2ban-client set autoscript-panel unbanip <your-ip>"
echo
echo "  ${YLW}Note:${RST} Visit /dash to manage your nodes and users."
echo "        The old URL with port ${PANEL_PORT} is no longer used for the UI."


echo

# --------------------------------------------------------------------------
# The panel is fully installed and working. Only now do we offer to also turn
# this same box into a node — a separate, optional step that
# must never block or complicate the panel install above.
clear 2>/dev/null || printf '\e[2J\e[H'
INSTALL_NODE_ANSWER="${REINSTALL_LOCAL_NODE:+y}"
if [ -t 0 ] || { exec 3</dev/tty; } 2>/dev/null; then
  say "Panel installed. Optional: install a ReignovaX node on this same server."
  ask "Install the node now? [y/N]: " INSTALL_NODE_ANSWER
else
  warn "No interactive terminal detected — skipping the optional node install."
fi

if [[ "${INSTALL_NODE_ANSWER:-n}" =~ ^[Yy] ]]; then
  LOCAL_NODE_INSTALLED=0
  LOCAL_NODE_MAIN_DOMAIN=""
  ask_local_node_domains "Local node API/RPC domain (format: node.example.com): "

  # Control port for the local node agent. Auto-picked (never asked) and kept
  # free of the panel port; referenced later by ufw, node/install.sh and the
  # fleet row.
  LOCAL_NODE_PORT=""
  while :; do
    LOCAL_NODE_PORT=$(pick_port)
    [[ "$LOCAL_NODE_PORT" != "$PANEL_PORT" ]] && break
  done

  save_local_node_settings() {
  "$INSTALL_ROOT/backend/.venv/bin/python" - <<PY
import sqlite3
con = sqlite3.connect("${DB_PATH}")
def kv(k,v):
    con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(k,v))
kv("localNode.domain", "${LOCAL_NODE_DOMAIN}")
kv("localNode.rootDomain", "${LOCAL_NODE_ROOT_DOMAIN}")
kv("localNode.wildcardDomain", "${LOCAL_NODE_WILDCARD_DOMAIN}")
kv("localNode.vpnDomain", "${LOCAL_NODE_VPN_DOMAIN}")
kv("panel.edition", "${PANEL_EDITION:-advanced}")
con.commit(); con.close()
PY
  }
  save_local_node_settings

  say "Configuring firewall for VPN protocols (backend: ${FW})"
  for p in $TLS_PORTS_DEFAULT $PLAIN_PORTS_DEFAULT; do
    for pp in ${p//,/ }; do fw_allow "$pp" 'vortexa-vpn'; done
  done
  fw_allow "${LOCAL_NODE_PORT}" 'vortexa-local-node-api'
  fw_commit

  say "Installing local node"
  # Local-node mode uses the new node agent's per-IP limiter. The legacy panel
  # per-UID limiter owns the same WAN root qdisc and node/install.sh correctly
  # refuses to start while it is enabled, so retire it before provisioning.
  systemctl disable --now autoscript-ip-limit.timer autoscript-ip-limit.service >/dev/null 2>&1 || true
  MASTER_ORIGIN="https://${PANEL_DOMAIN}/dash"
  # A TLS/domain problem on the local node must not abort the install. Offer a
  # fresh domain and try again instead.
  while :; do
    if AUTOSCRIPT_LOCAL_NODE=1 NODE_ID=local-01 MASTER="$MASTER_ORIGIN" AGENT_PORT="$LOCAL_NODE_PORT" \
      PANEL_DOMAIN="$LOCAL_NODE_DOMAIN" VPN_DOMAIN="$LOCAL_NODE_VPN_DOMAIN" DNS_API="$LOCAL_NODE_DNS_API" \
      SHARED_SECRET="$NODE_SHARED_SECRET" ACME_EMAIL="admin@${PANEL_DOMAIN#*.}" \
      bash "$INSTALL_ROOT/node/install.sh"; then
      LOCAL_NODE_INSTALLED=1
      break
    fi
    echo
    warn "Local node setup failed for ${BLD}${LOCAL_NODE_DOMAIN}${RST} (usually DNS/TLS)."
    ask "Retry local node? (r)etry / (n)ew domain / (s)kip [r/n/s]: " LN_RETRY
    case "${LN_RETRY:-r}" in
      [Nn]*)
        ask_local_node_domains "New local node API/RPC domain (format: node.example.com): "
        save_local_node_settings
        ok "Retrying local node with ${BLD}${LOCAL_NODE_DOMAIN}${RST} / ${BLD}${LOCAL_NODE_VPN_DOMAIN}${RST}"
        ;;
      [Ss]*)
        warn "Skipping local node — add it later from Nodes → New node."
        break
        ;;
      *) : ;;
    esac
  done

  if [[ "$LOCAL_NODE_INSTALLED" == "1" ]]; then
    say "Registering local node in panel fleet"
    systemctl stop autoscript-web 2>/dev/null || true

    LOCAL_NODE_DOMAIN="$LOCAL_NODE_DOMAIN" \
  LOCAL_NODE_VPN_DOMAIN="$LOCAL_NODE_VPN_DOMAIN" \
  LOCAL_NODE_PORT="$LOCAL_NODE_PORT" \
  NODE_SHARED_SECRET="$NODE_SHARED_SECRET" \
    "$INSTALL_ROOT/backend/.venv/bin/python" - <<'PY'
import json, os, pathlib, time, uuid

state_path = pathlib.Path("/etc/autoscript/panel-state.json")
state_path.parent.mkdir(parents=True, exist_ok=True)
try:
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
except Exception:
    state = {}

# The panel's KV driver namespaces every blob as "panel:kv:<key>" (see
# panel-store.server.ts kvGet/kvPut). Writing the bare "nodes.v1" key here made
# this pre-seeded row invisible to the panel — the browser hydrated an empty
# fleet and only learned about local-01 from its first heartbeat, which is what
# made the local node's panel/VPN domain look "discarded".
KV_KEY = "panel:kv:nodes.v1"
LEGACY_KEY = "nodes.v1"

kv = state.setdefault("kv", {})
existing_rows = kv.get(KV_KEY)
if not isinstance(existing_rows, list):
    existing_rows = kv.get(LEGACY_KEY)
rows = existing_rows if isinstance(existing_rows, list) else []
now = int(time.time() * 1000)
node_id = "local-01"
row = {
    "id": node_id,
    "uuid": str(uuid.uuid4()),
    "country": "XX",
    "city": "local",
    "seq": 1,
    "tag": "Local Node",
    "ip": "",
    "panelDomain": os.environ.get("LOCAL_NODE_DOMAIN", ""),
    "vpnDomain": os.environ.get("LOCAL_NODE_VPN_DOMAIN", ""),
    "agentPort": int(os.environ.get("LOCAL_NODE_PORT") or 0),
    "allowedPanelIps": [],
    "bearerSecret": os.environ.get("NODE_SHARED_SECRET", ""),
    "mTlsFingerprint": "",
    "protocols": ["ssh", "xray", "zivpn"],
    "xrayTransports": [
        "vless-ws", "vless-xhttp", "vless-httpupgrade", "vless-tcp", "vless-grpc",
        "vmess-ws", "vmess-xhttp", "vmess-httpupgrade", "vmess-tcp", "vmess-grpc",
        "trojan-ws", "trojan-xhttp", "trojan-httpupgrade", "trojan-tcp", "trojan-grpc",
    ],
    # All four xHTTP modes are separate inbounds on every node, so advertise all.
    "xhttpMode": ["auto", "packet-up", "stream-up", "stream-one"],
    "trafficLimitGiB": 0,
    "trafficUsedBytes": 0,
    "status": "enabled",
    "lastSeenAt": now,
    "installedAt": now,
    "downServices": [],
    "lastError": "",
    "version": "local-node",
    "isMaster": False,
    "provisioned": False,
    "createdAt": now,
}

# Admin-configured, panel-local fields: the VPN domain, the node RPC domain and
# its port, and the per-node data cap. The panel owns these — a reinstall must
# NEVER blank them. The freshly-built row hardcodes trafficLimitGiB=0 and sources
# the domains/port from env, so a plain {**existing, **row} merge silently wiped a
# data limit set in the panel (and could blank a domain if the wizard var was
# empty). Mirror the server-side guardNodeRegistryWrite(): a blank/zero new value
# never overwrites a stored non-blank one, but a real re-entered value still wins.
def _blank(v):
    return v is None or v == "" or v == 0 or (isinstance(v, list) and not v)

PRESERVE_IF_BLANK = ("vpnDomain", "panelDomain", "agentPort", "trafficLimitGiB")

for i, existing in enumerate(rows):
    if isinstance(existing, dict) and existing.get("id") == node_id:
        row["uuid"] = existing.get("uuid") or row["uuid"]
        row["createdAt"] = existing.get("createdAt") or row["createdAt"]
        merged = {**existing, **row}
        for f in PRESERVE_IF_BLANK:
            if _blank(merged.get(f)) and not _blank(existing.get(f)):
                merged[f] = existing.get(f)
        rows[i] = merged
        break
else:
    rows.append(row)

kv[KV_KEY] = rows
kv.pop(LEGACY_KEY, None)
state_path.write_text(json.dumps(state, indent=1), encoding="utf-8")

db_path = pathlib.Path(os.environ.get("PANEL_DB_PATH") or os.environ.get("DB_PATH") or "/etc/autoscript/db.sqlite")
try:
    import sqlite3
    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(db_path))
    con.execute("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, json TEXT NOT NULL)")
    con.execute(
        "INSERT INTO kv(key,json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json",
        (KV_KEY, json.dumps(rows)),
    )
    con.execute("DELETE FROM kv WHERE key = ?", (LEGACY_KEY,))
    con.commit(); con.close()
except Exception as e:
    print(f"sqlite kv mirror skipped: {e}")
print(f"nodes.v1 now holds {len(rows)} node(s)")
PY
    chmod 600 "$CONF_DIR/panel-state.json" 2>/dev/null || true
    # Re-render the VPN vhost now that the local node exists and has issued its
    # own certificate. apply_settings.sh maps each hostname to the certificate
    # that actually covers it; without this pass the node's domains stayed
    # absent from the map and were served the PANEL certificate, so clients
    # connecting to the local node over TLS saw a name mismatch.
    bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh" >/dev/null 2>&1 || true
    nginx -t >/dev/null 2>&1 && systemctl reload-or-restart nginx >/dev/null 2>&1 || true
    systemctl start autoscript-web 2>/dev/null || true

    for _ in $(seq 1 20); do
      ss -ltn 2>/dev/null | grep -q ":${PANEL_PORT}\b" && break
      sleep 1
    done
    if grep -q 'local-01' "$CONF_DIR/panel-state.json" 2>/dev/null; then
      ok "Local node registered — it will appear under Nodes as 'local-01'"
    else
      warn "Local node row not found in panel state; add it from Nodes → New node"
    fi
  else
    warn "Local node was skipped and was not registered in the panel fleet."
    # A skipped/failed node install can still have written its nginx vhost
    # (:80 ACME webroot, and on later phases a :443 server block pointing at a
    # certificate that was never issued). Left in place it either breaks
    # `nginx -t` outright or hijacks the TLS ports the panel needs — both show
    # up in a browser as ERR_CONNECTION_CLOSED on the panel URL.
    if [[ -f /etc/nginx/conf.d/grvpn-node.conf ]]; then
      mv /etc/nginx/conf.d/grvpn-node.conf /etc/nginx/conf.d/grvpn-node.conf.disabled
      warn "Removed the incomplete node nginx vhost (kept as grvpn-node.conf.disabled)."
    fi
    bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh" >/dev/null 2>&1 || true
    nginx -t >/dev/null 2>&1 && systemctl reload-or-restart nginx >/dev/null 2>&1 || true
  fi
else
  # "No local node" means exactly that. A previous interrupted/reinstalled
  # panel may still have a stale local-01 row even though no node service is
  # installed. Remove only that stale registry row; never touch remote nodes.
  if ! systemctl is-active --quiet autoscript-node.service 2>/dev/null; then
    PANEL_DB_PATH="${PANEL_DB_PATH:-${DB_PATH}}" "$INSTALL_ROOT/backend/.venv/bin/python" - <<'PY'
import json, os, pathlib, sqlite3

keys = ("panel:kv:nodes.v1", "nodes.v1")
state_path = pathlib.Path("/etc/autoscript/panel-state.json")
try:
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
except Exception:
    state = {}
kv = state.get("kv") if isinstance(state.get("kv"), dict) else {}
changed = False
for key in keys:
    rows = kv.get(key)
    if isinstance(rows, list):
        kept = [r for r in rows if not isinstance(r, dict) or r.get("id") != "local-01"]
        if len(kept) != len(rows):
            kv[key] = kept
            changed = True
if changed:
    state["kv"] = kv
    state_path.write_text(json.dumps(state, indent=1), encoding="utf-8")

db_path = pathlib.Path(os.environ.get("PANEL_DB_PATH") or "/etc/autoscript/db.sqlite")
if db_path.exists():
    con = sqlite3.connect(str(db_path))
    con.execute("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, json TEXT NOT NULL)")
    for key in keys:
        row = con.execute("SELECT json FROM kv WHERE key=?", (key,)).fetchone()
        if not row:
            continue
        try:
            rows = json.loads(row[0])
        except Exception:
            continue
        if isinstance(rows, list):
            rows = [r for r in rows if not isinstance(r, dict) or r.get("id") != "local-01"]
            con.execute("UPDATE kv SET json=? WHERE key=?", (json.dumps(rows), key))
    con.commit()
    con.close()
PY
  fi
fi

# --------------------------------------------------------------------------
# Final gate: never print "Panel is ready" for a URL that does not answer.
# This probes the panel over real TLS on this box and repairs the states that
# produce ERR_CONNECTION_CLOSED (nginx down, :443 held by xray/stunnel, cert
# files missing or unreadable by the nginx worker, missing panel-web vhost,
# backend not listening).
say "Verifying the panel responds over HTTPS"
PANEL_HEALTHY=1
if [[ -f "$INSTALL_ROOT/backend/scripts/panel-health.sh" ]]; then
  bash "$INSTALL_ROOT/backend/scripts/panel-health.sh" --repair || PANEL_HEALTHY=0
  if [[ "$PANEL_HEALTHY" == "0" ]]; then
    bash "$INSTALL_ROOT/backend/scripts/panel-health.sh" || PANEL_HEALTHY=0
  fi
fi

# The optional-node prompt clears the earlier completion summary. Always print
# the panel address again, including when the admin answers "No".
echo
if [[ "$PANEL_HEALTHY" == "1" ]]; then
  ok "Panel is ready."
else
  warn "Panel is installed but did not answer its own HTTPS check."
  echo "  Run ${BLD}$CLI_NAME doctor${RST} for a diagnosis, and check that DNS for"
  echo "  ${PANEL_DOMAIN} points at this server (and that Cloudflare, if used,"
  echo "  is set to Full/Full-strict — Flexible SSL closes TLS connections)."
fi
echo "  ${BLD}Panel URL${RST}   : ${PANEL_URL}"
echo "  ${BLD}Credentials${RST} : ${CREDS_FILE}"
echo


# --------------------------------------------------------------------------
# CDN cache invalidation (last step: origin is live at this point).
# Purges only the non-hashed HTML entry point(s); hashed /assets/* are
# immutable and are never purged. No CDN => no-op, never fails the deploy.
if command -v node >/dev/null 2>&1 && [[ -f "$INSTALL_ROOT/scripts/cdn-purge.mjs" ]]; then
  ( cd "$INSTALL_ROOT" && PANEL_PUBLIC_URL="${PANEL_URL:-}" INSTALL_ROOT="$INSTALL_ROOT" \
      node scripts/cdn-purge.mjs ) || true
fi
