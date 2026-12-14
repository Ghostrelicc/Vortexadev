#!/usr/bin/env bash
#
# Orchestrator installer (PROMPT.md §3).
#
#   ./install.sh                 install everything on this host (panel + agent)
#   ./install.sh backend         install only the API/agent service
#   ./install.sh frontend        install only the web (panel UI) service
#   ./install.sh node            install only the node agent (for a remote VPS)
#   ./install.sh backend node    any subset, in the order given
#
# Each sub-installer is runnable standalone — this script only dispatches, so
# a node box that is not the panel host can still run ./node/install.sh
# directly and nothing here is required.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log()  { printf '\033[1;36m[install]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[install]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./install.sh [component ...]

Flags:
  --fresh          remove any previous installation first (recommended when
                   reinstalling on a server that already ran this installer)
  --no-fresh       never remove a previous installation
  --keep-data      previous installation found: rebuild services but keep all
                   panel data (accounts, nodes, settings) and its install UUID
  --keep-acme      keep already-issued TLS certificates when purging
  --stable         install the latest stable GitHub Release (default)
  --dev            install the latest commit on the dev branch
  --profile scale  install the horizontally-scalable stack: Postgres + Redis +
                   background queue worker + multi-core web. Omit for the
                   default single-VPS install (one process, sqlite, inline).

Components:
  frontend   Panel web UI (build + web service)
  backend    Panel API / agent service, nginx, TLS, CLI
  node       Node agent for a remote VPS
  all        Everything (default when no component is given)

Environment:
  PANEL_DOMAIN, PANEL_PG_URL, PANEL_REDIS_URL and friends are read by the
  sub-installers; see docs/installation.md.
EOF
}

run_component() {
  local name="$1" script="$2"; shift 2
  [[ -f "$script" ]] || fail "missing sub-installer: $script"
  log "installing $name ..."
  bash "$script" "$@" "${EXTRA_ARGS[@]}"
  log "$name done."
}

EXTRA_ARGS=()
BACKEND_ARGS=()
COMPONENTS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    frontend|backend|node) COMPONENTS+=("$1") ;;
    all) COMPONENTS+=(backend frontend node) ;;
    # Clean-slate flags are backend-only: they drive backend/scripts/purge.sh
    # so a reinstall on the same server never inherits stale nginx vhosts,
    # certificates or services from the previous one.
    --fresh|--no-fresh|--keep-data|--keep-acme|--purge-acme|--stable|--dev) BACKEND_ARGS+=("$1") ;;
    # --profile scale / --scale is a backend concern (DB, Redis, worker + web
    # units), so route it to backend only. Consume the value token when the
    # profile is written as two words (`--profile scale`).
    --profile) BACKEND_ARGS+=("$1"); if [[ $# -ge 2 ]]; then BACKEND_ARGS+=("$2"); shift; fi ;;
    --profile=*|--scale) BACKEND_ARGS+=("$1") ;;
    --) shift; EXTRA_ARGS+=("$@"); break ;;
    *) EXTRA_ARGS+=("$1") ;;
  esac
  shift
done

if [[ ${#COMPONENTS[@]} -eq 0 ]]; then
  # Default: the panel host. The node agent installs itself on remote VPSes
  # through the panel's "add node" flow, so it is not part of the default set.
  COMPONENTS=(backend frontend)
fi

log "components: ${COMPONENTS[*]}"

has() { local n="$1" c; for c in "${COMPONENTS[@]}"; do [[ "$c" == "$n" ]] && return 0; done; return 1; }

# When both halves are installed together the panel must be compiled exactly
# once, and it must be compiled BEFORE the backend brings autoscript-web up —
# otherwise the service starts with no bundle on disk and fails its first
# start. So: build first, then backend (nginx/TLS/DB/units), then hand the
# service step back to the frontend installer, which is idempotent.
#
# The web service always runs from /opt/autoscript. Only a checkout that IS
# that directory may pre-build; for a repository clone the backend installs
# the tree first (copied, or fetched for --stable/--dev) and builds it there.
if has backend && has frontend; then
  FRONTEND_ARGS=(--service-only)
  export WEB_BUNDLE_ROOT=/opt/autoscript
  if [[ "$(cd "$ROOT" && pwd -P)" == "/opt/autoscript" ]]; then
    log "building the panel bundle once, up front ..."
    bash "$ROOT/frontend/install.sh" --build-only
    export PANEL_SKIP_FRONTEND_BUILD=1
  fi
else
  FRONTEND_ARGS=()
fi

for c in "${COMPONENTS[@]}"; do
  case "$c" in
    backend)  run_component backend  "$ROOT/backend/install.sh" "${BACKEND_ARGS[@]}" ;;
    frontend) run_component frontend "$ROOT/frontend/install.sh" "${FRONTEND_ARGS[@]}" ;;
    node)     run_component node     "$ROOT/node/install.sh" ;;
  esac
done

log "all requested components installed."
