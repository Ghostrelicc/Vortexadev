#!/usr/bin/env bash
#
# Frontend (panel web UI) installer — the SINGLE owner of the web build.
#
# Standalone-runnable, like every other sub-installer. It builds the SSR
# bundle and installs/reloads autoscript-web. It does NOT touch nginx, TLS,
# Postgres or the CLI — that is backend/install.sh's job.
#
#   ./frontend/install.sh                build + (re)install the web service
#   ./frontend/install.sh --build-only   build, don't touch systemd
#   ./frontend/install.sh --service-only (re)install the unit, don't rebuild
#
# backend/install.sh delegates its build step here, so the build logic exists
# in exactly one place and `./install.sh` never compiles the panel twice.
set -euo pipefail

# Small VPS plans (Lightsail 512MB/1GB/2GB, t2.micro, ...) get OOM-killed during
# the vite build. Add a temporary swap file so RAM+swap >= ~4.5GB and size the
# Node heap to what the machine can actually hold.
ensure_build_memory() {
  local mem_mb swap_mb need heap
  mem_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 4096)
  swap_mb=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
  need=$(( 4608 - mem_mb - swap_mb ))
  if [[ $need -gt 0 && ! -f /swapfile-grvpn ]]; then
    log "low memory (${mem_mb}MB RAM, ${swap_mb}MB swap) — adding ${need}MB swap for the build"
    if fallocate -l "${need}M" /swapfile-grvpn 2>/dev/null || dd if=/dev/zero of=/swapfile-grvpn bs=1M count="$need" status=none; then
      chmod 600 /swapfile-grvpn
      if mkswap /swapfile-grvpn >/dev/null 2>&1 && swapon /swapfile-grvpn 2>/dev/null; then
        grep -q swapfile-grvpn /etc/fstab || echo '/swapfile-grvpn none swap sw 0 0' >>/etc/fstab
      else
        warn "could not enable swap (container?); build may run out of memory"; rm -f /swapfile-grvpn
      fi
    fi
  fi
  swap_mb=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
  heap=$(( mem_mb + swap_mb - 512 )); [[ $heap -gt 4096 ]] && heap=4096; [[ $heap -lt 1024 ]] && heap=1024
  export PANEL_BUILD_HEAP_MB=$heap
  log "build heap: ${heap}MB"
}

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The tree whose built bundle the systemd unit serves. It is ROOT except when
# the orchestrator runs this script from a repository clone: the backend has
# already installed the tree to /opt/autoscript, and only the unit is needed.
BUNDLE_ROOT="${WEB_BUNDLE_ROOT:-$ROOT}"

DO_BUILD=1
DO_SERVICE=1
case "${1:-}" in
  --build-only)   DO_SERVICE=0 ;;
  --service-only) DO_BUILD=0 ;;
  "")             ;;
  -h|--help)      sed -n '2,13p' "$0"; exit 0 ;;
  *)              ;;  # unknown args are ignored: the orchestrator forwards its own
esac

log()  { printf '\033[1;36m[frontend]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[frontend]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[frontend]\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "node is not installed"
cd "$ROOT"

build() {
  # Preserve the previous content-addressed chunks outside the checkout. Tabs
  # and edge caches holding the prior HTML may request them during a rollout.
  local retained="${WEB_ASSET_RETENTION_DIR:-/var/lib/autoscript/web-assets}"
  mkdir -p "$retained" 2>/dev/null || true
  local old_assets
  for old_assets in .output/public/assets dist/client/assets dist/assets; do
    [[ -d "$old_assets" ]] && cp -a "$old_assets"/. "$retained"/ 2>/dev/null || true
  done

  # Stale outputs from a previous release shadow the new bundle — the classic
  # "panel still shows the old UI after an update" bug.
  rm -rf dist .output

  # TanStack Start defaults to a Cloudflare Worker bundle, which cannot run
  # standalone under systemd on a VPS. The Node preset is what makes
  # dist/server/index.mjs exist at all — never drop this export.
  export NITRO_PRESET=node-server

  if command -v bun >/dev/null 2>&1 && [[ -f bun.lock || -f bun.lockb ]]; then
    log "installing dependencies with bun ..."
    bun install --production=false
    ensure_build_memory
    log "building the panel bundle ..."
    bun run build
  else
    # Live VPS installs often carry a package-lock.json from an older release,
    # so `npm ci` would abort on lock drift. Install, with retries for the
    # flaky-registry case that used to kill an upgrade halfway through.
    [[ -f package-lock.json || -f npm-shrinkwrap.json ]] && \
      warn "refreshing npm lock/dependencies with npm install"
    local ok=0
    for attempt in 1 2 3; do
      if npm install --no-audit --no-fund --prefer-online; then ok=1; break; fi
      warn "npm install failed (attempt $attempt/3); clearing cache before retry"
      npm cache clean --force >/dev/null 2>&1 || true
      sleep 5
    done
    [[ "$ok" -eq 1 ]] || fail "dependency install failed; web build was not attempted."
    ensure_build_memory
    log "building the panel bundle ..."
    npm run build
  fi

  # Merge retained chunks into the fresh output without replacing this build.
  local public_assets=""
  if [[ -d .output/public/assets ]]; then public_assets=.output/public/assets
  elif [[ -d dist/client/assets ]]; then public_assets=dist/client/assets
  elif [[ -d dist/assets ]]; then public_assets=dist/assets
  fi
  if [[ -n "$public_assets" && -d "$retained" ]]; then
    cp -an "$retained"/. "$public_assets"/ 2>/dev/null || true
    cp -an "$public_assets"/. "$retained"/ 2>/dev/null || true
    find "$retained" -type f -mtime +14 -delete 2>/dev/null || true
  fi
}

verify_bundle() {
  [[ -f "$BUNDLE_ROOT/dist/server/index.mjs" || -f "$BUNDLE_ROOT/.output/server/index.mjs" ]]
}

if [[ "$DO_BUILD" == "1" ]]; then
  build
  verify_bundle || fail "web bundle not found (expected dist/server/index.mjs) — panel would not load."
  log "web bundle ready."
fi

if [[ "$DO_SERVICE" != "1" ]]; then
  log "done (build only)."
  exit 0
fi

verify_bundle || fail "no web bundle on disk — run ./frontend/install.sh (without --service-only) first."

command -v systemctl >/dev/null 2>&1 || { log "no systemd on this host; build only."; exit 0; }
[[ "$(id -u)" == "0" ]] || fail "installing the service needs root (re-run with sudo)."

UNIT_SRC="$ROOT/backend/systemd/autoscript-web.service"
[[ -f "$UNIT_SRC" ]] || fail "missing unit file: $UNIT_SRC"

log "installing autoscript-web.service ..."
install -m 0644 "$UNIT_SRC" /etc/systemd/system/autoscript-web.service
systemctl daemon-reload
systemctl enable autoscript-web.service >/dev/null 2>&1 || true
systemctl restart autoscript-web.service

sleep 2
if systemctl is-active --quiet autoscript-web.service; then
  log "web service is running."
else
  fail "web service failed to start — check: journalctl -u autoscript-web -n 50"
fi
