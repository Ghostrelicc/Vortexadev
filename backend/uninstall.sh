#!/usr/bin/env bash
# GRVPN Vortexa — complete uninstaller. Run as root.
#
#   ./backend/uninstall.sh              interactive, removes everything
#   ./backend/uninstall.sh --yes        no prompt (scripted / CI / reinstall)
#   ./backend/uninstall.sh --keep-acme  keep issued certificates
#   ./backend/uninstall.sh --keep-db    keep the panel database
#
# All removal logic lives in backend/scripts/purge.sh so that
# `install.sh --fresh` wipes exactly the same state.
set -uo pipefail

RED=$'\e[31m'; GRN=$'\e[32m'; YLW=$'\e[33m'; RST=$'\e[0m'
ok()  { printf '%s\n' "${GRN}[ok]${RST} $*"; }
die() { printf '%s\n' "${RED}[err]${RST} $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Please run as root."

ASSUME_YES=0
export KEEP_ACME="${KEEP_ACME:-0}" KEEP_DB="${KEEP_DB:-0}"
for arg in "$@"; do
  case "$arg" in
    -y|--yes|--force) ASSUME_YES=1 ;;
    --keep-acme) KEEP_ACME=1 ;;
    --keep-db)   KEEP_DB=1 ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PURGE="$HERE/scripts/purge.sh"
[ -f "$PURGE" ] || PURGE=/opt/autoscript/backend/scripts/purge.sh
[ -f "$PURGE" ] || die "missing backend/scripts/purge.sh"

BRAND_NAME_LOCAL="Panel"
[ -r /etc/autoscript/agent.env ] && . /etc/autoscript/agent.env 2>/dev/null || true
BRAND_NAME_LOCAL="${BRAND_NAME:-Panel}"

if [ "$ASSUME_YES" != "1" ]; then
  cat <<BANNER
${RED}This will REMOVE:${RST}
  - /opt/autoscript, /etc/autoscript, /opt/autoscript-node
  - every autoscript / node systemd unit, plus xray, zivpn and stunnel config
  - the nginx panel + node vhosts, snippets and shared includes
  - the panel's ACME certificates$([ "$KEEP_ACME" = "1" ] && printf ' (kept: --keep-acme)')
  - the panel database$([ "$KEEP_DB" = "1" ] && printf ' (kept: --keep-db)')
  - firewall rules, fail2ban jail, tc shaping and cron jobs created here

Type ${YLW}REMOVE${RST} to continue:
BANNER
  if [ -r /dev/tty ]; then IFS= read -r CONFIRM </dev/tty || CONFIRM=""; else IFS= read -r CONFIRM || CONFIRM=""; fi
  [ "$CONFIRM" = "REMOVE" ] || die "Aborted."
fi

KEEP_ACME="$KEEP_ACME" KEEP_DB="$KEEP_DB" bash "$PURGE"

ok "${BRAND_NAME_LOCAL} fully removed — this server is back to a clean state."
echo "Reinstall any time with the one-liner in the README (add --fresh to force a clean slate)."
