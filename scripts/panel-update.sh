#!/usr/bin/env bash
#
# Panel updater — CLEAN REBUILD, no legacy leftovers.
#
#   panel-update.sh                 update from the tracked git remote
#   panel-update.sh --src /path     update from an already-extracted tree
#   panel-update.sh --no-restart    build only, leave services alone
#
# Guarantees (the same contract as node/scripts/node-update.sh):
#   * the install tree at /opt/autoscript is brought to EXACTLY the new
#     release: files the release no longer ships are deleted, so no old code,
#     route, script or systemd unit can survive an update;
#   * runtime state is preserved: /etc/autoscript (env, ports, secrets),
#     the data directory, TLS certs and node_modules caches are never wiped;
#   * ports do not change — every port comes from /etc/autoscript/agent.env,
#     which the updater never rewrites;
#   * build artefacts are rebuilt from scratch (dist/.output/vite cache are
#     removed first) so a stale bundle can never be served;
#   * services are restarted, not reconfigured.
set -euo pipefail

ROOT_DIR="${PANEL_ROOT:-/opt/autoscript}"
ENV_FILE="/etc/autoscript/agent.env"
SRC=""
RESTART=1

log()  { printf '\033[1;36m[panel-update]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[panel-update]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[panel-update]\033[0m %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --src) SRC="${2:-}"; shift 2 ;;
    --src=*) SRC="${1#*=}"; shift ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
done

[[ -d "$ROOT_DIR" ]] || fail "$ROOT_DIR does not exist — run ./install.sh first"

# ── 1. fetch the new source ──────────────────────────────────────────────────
if [[ -z "$SRC" ]]; then
  command -v git >/dev/null 2>&1 || fail "git is missing and no --src was given"
  [[ -d "$ROOT_DIR/.git" ]] || fail "$ROOT_DIR is not a git checkout — pass --src /path/to/new/tree"
  log "fetching latest source ..."
  git -C "$ROOT_DIR" fetch --prune --tags origin
  BRANCH="$(git -C "$ROOT_DIR" rev-parse --abbrev-ref HEAD)"
  [[ "$BRANCH" == "HEAD" ]] && BRANCH="$(git -C "$ROOT_DIR" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')"
  BRANCH="${BRANCH:-main}"
  log "hard-resetting to origin/$BRANCH (clean rebuild) ..."
  git -C "$ROOT_DIR" reset --hard "origin/$BRANCH"
  # Remove every untracked file the release no longer ships, but keep the
  # runtime state that must outlive an update.
  git -C "$ROOT_DIR" clean -xfd \
    -e data -e .data -e node_modules -e .env -e .env.local -e backups -e certs
else
  [[ -d "$SRC" ]] || fail "--src $SRC is not a directory"
  command -v rsync >/dev/null 2>&1 || fail "rsync is required for --src updates"
  log "replacing $ROOT_DIR from $SRC (delete-extraneous) ..."
  rsync -a --delete \
    --exclude 'data/' --exclude '.data/' --exclude 'node_modules/' \
    --exclude '.env' --exclude '.env.local' --exclude 'backups/' --exclude 'certs/' \
    "${SRC%/}/" "$ROOT_DIR/"
fi

# ── 2. dependencies + clean build ────────────────────────────────────────────
cd "$ROOT_DIR"
log "removing stale build artefacts ..."
rm -rf dist .output node_modules/.vite .vite

if command -v bun >/dev/null 2>&1; then
  log "installing dependencies (bun) ..."
  bun install --frozen-lockfile || bun install
  log "building the panel ..."
  bun run build
elif command -v npm >/dev/null 2>&1; then
  log "installing dependencies (npm) ..."
  npm ci || npm install
  log "building the panel ..."
  npm run build
else
  fail "neither bun nor npm is installed"
fi

[[ -f dist/server/index.mjs || -f .output/server/index.mjs ]] \
  || fail "build produced no server bundle — refusing to restart services"

# ── 3. database migrations (no-op when already applied) ──────────────────────
if [[ -x backend/scripts/migrate.sh ]]; then
  log "applying migrations ..."
  bash backend/scripts/migrate.sh || warn "migrations reported an error — check the log above"
fi

# ── 4. systemd units: install what ships now, drop what no longer ships ──────
if command -v systemctl >/dev/null 2>&1 && [[ -d backend/systemd ]]; then
  shipped=()
  for unit in backend/systemd/*; do
    base="$(basename "$unit")"
    shipped+=("$base")
    install -m 0644 "$unit" "/etc/systemd/system/$base"
  done
  for existing in /etc/systemd/system/autoscript-*; do
    [[ -e "$existing" ]] || continue
    base="$(basename "$existing")"
    keep=0
    for s in "${shipped[@]}"; do [[ "$s" == "$base" ]] && keep=1; done
    # The panel box also runs its own node (local-01): never remove its units.
    [[ "$base" == autoscript-node.service || "$base" == autoscript-node-* ]] && keep=1
    if [[ $keep -eq 0 ]]; then
      log "removing unit no longer shipped: $base"
      systemctl disable --now "$base" >/dev/null 2>&1 || true
      rm -f "$existing"
    fi
  done
  systemctl daemon-reload
fi

# ── 5. restart services on the SAME ports ────────────────────────────────────
if [[ $RESTART -eq 1 ]] && command -v systemctl >/dev/null 2>&1; then
  [[ -f "$ENV_FILE" ]] || warn "$ENV_FILE is missing — services will use their built-in defaults"
  for svc in autoscript-web autoscript-worker autoscript-agent autoscript-bot nginx; do
    if systemctl list-unit-files "$svc.service" >/dev/null 2>&1 \
       && systemctl cat "$svc.service" >/dev/null 2>&1; then
      log "restarting $svc ..."
      systemctl restart "$svc.service" || warn "$svc failed to restart"
    fi
  done
  sleep 2
  if systemctl is-active --quiet autoscript-web.service; then
    log "panel is up."
  else
    fail "autoscript-web is not running — check: journalctl -u autoscript-web -n 50"
  fi
  # Bring the panel's own node (local-01) onto the new release and restart it.
  if [[ -f /etc/default/autoscript-node ]]; then
    if [[ -f "$ROOT_DIR/node/scripts/node-update.sh" ]]; then
      log "updating + restarting the local node ..."
      bash "$ROOT_DIR/node/scripts/node-update.sh" --src "$ROOT_DIR/node" \
        || fail "local node (local-01) did not come back up — see the service errors above"
    else
      fail "local node is installed but this release has no node updater"
    fi
  fi
fi

log "panel update complete (clean rebuild, ports unchanged)."
