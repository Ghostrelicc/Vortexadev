#!/usr/bin/env bash
# Orchestrator uninstaller — removes the panel and the node agent from this
# host, in the right order, and leaves nginx in a valid, startable state.
#
#   ./uninstall.sh              interactive
#   ./uninstall.sh --yes        no prompt
#   ./uninstall.sh --keep-acme  keep issued TLS certificates
#   ./uninstall.sh --keep-db    keep the panel database
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "[err] Please run as root." >&2; exit 1; }

log() { printf '\033[1;36m[uninstall]\033[0m %s\n' "$*"; }

# The node agent owns the WAN qdisc and its own nginx vhost; remove it first so
# the panel purge can finish with a clean nginx test.
if [ -x "$ROOT/node/uninstall.sh" ] && { [ -d /opt/autoscript-node ] || [ -f /etc/nginx/conf.d/grvpn-node.conf ]; }; then
  log "removing node agent ..."
  PURGE_VPN=1 bash "$ROOT/node/uninstall.sh" "$@" || log "node uninstaller reported an error — continuing"
fi

log "removing panel ..."
bash "$ROOT/backend/uninstall.sh" "$@"

log "done."
