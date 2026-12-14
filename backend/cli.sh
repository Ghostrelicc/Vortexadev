#!/usr/bin/env bash
set -euo pipefail

CLI_NAME=reignovax
RED=$'\e[31m'; GRN=$'\e[32m'; YLW=$'\e[33m'; BLU=$'\e[36m'; BLD=$'\e[1m'; RST=$'\e[0m'
say()  { printf '%s\n' "${BLU}==>${RST} $*"; }
ok()   { printf '%s\n' "${GRN}[ok]${RST} $*"; }
warn() { printf '%s\n' "${YLW}[warn]${RST} $*"; }
die()  { printf '%s\n' "${RED}[err]${RST} $*" >&2; exit 1; }

usage() {
  local command="${1:-}"
  case "$command" in
    account|accounts) printf 'Usage: %s %s list [limit]\n' "$CLI_NAME" "$command" ;;
    node|nodes) printf 'Usage: %s %s status | %s %s update [comma-separated IDs]\n' "$CLI_NAME" "$command" "$CLI_NAME" "$command" ;;
    doctor) printf 'Usage: %s doctor [--check|--repair]\n' "$CLI_NAME" ;;
    maintenance) printf 'Usage: %s maintenance [status|on|off]\n' "$CLI_NAME" ;;
    update-nodes) printf 'Usage: %s update-nodes [comma-separated IDs]\n' "$CLI_NAME" ;;
    update) printf 'Usage: %s update [--stable|--dev]\n' "$CLI_NAME" ;;
    menu|status|version|release|reset-user|reset-pass|set-domain|set-port|set-path|set-token|restart|repair|repair-services|logs|backup|set-bot|health|uninstall|reinstall)
      printf 'Usage: %s %s\n' "$CLI_NAME" "$command" ;;
    *) printf '%s\n' "Usage: $CLI_NAME [command]" \
      '  status, version, doctor, health, logs' \
      '  backup, update [--stable|--dev], restart, repair, maintenance' \
      '  node, account, update-nodes' \
      '  reset-user, reset-pass, set-domain, set-port, set-path, set-token, set-bot' \
      '  uninstall, reinstall, menu' \
      "Use $CLI_NAME <command> --help for command usage." ;;
  esac
}

if [[ "${1:-}" == "--name" ]]; then
  printf '%s\n' "$CLI_NAME"
  exit 0
fi
if [[ "${1:-}" == "--help" || "${1:-}" == "-h" || "${1:-}" == "help" ]]; then
  usage "${2:-}"
  exit 0
fi
if [[ "${2:-}" == "--help" || "${2:-}" == "-h" ]]; then
  usage "$1"
  exit 0
fi

[[ $EUID -eq 0 ]] || die "Please run as root (sudo $CLI_NAME)."

INSTALL_ROOT=/opt/autoscript
CONF_DIR=/etc/autoscript
ENV_FILE="$CONF_DIR/agent.env"
[[ -f "$ENV_FILE" ]] || die "Panel not installed. Run install.sh first."
# shellcheck disable=SC1090
source "$ENV_FILE"
# Identity and update source are part of the project, not configuration.
BRAND_NAME="ReignovaX VPN"
OFFICIAL_REPO_URL="https://github.com/Ghostrelicc/Vortexadev"
OFFICIAL_REPO_SLUG="Ghostrelicc/Vortexadev"
REPO_URL="$OFFICIAL_REPO_URL"
REIGNOVAX_CHANNEL="${REIGNOVAX_CHANNEL:-stable}"
REPO_BRANCH=main
if [[ "$REIGNOVAX_CHANNEL" == dev ]]; then REPO_BRANCH=dev; fi
REIGNOVAX_RELEASE_TAG="${REIGNOVAX_RELEASE_TAG:-}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
export -n GITHUB_TOKEN
official_git() {
  local token="$1" auth
  shift
  local -a config=(-c credential.helper= -c http.followRedirects=false -c http.extraHeader=)
  if [[ -n "$token" ]]; then
    auth=$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')
    config+=(--config-env="http.$OFFICIAL_REPO_URL.git.extraHeader=REIGNOVAX_GIT_AUTH")
  fi
  REIGNOVAX_GIT_AUTH="Authorization: Basic ${auth:-}" GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false LC_ALL=C \
    git "${config[@]}" "$@"
}

github_auth_required() {
  [[ "$1" == *"could not read Username"* || "$1" == *"Authentication failed"* ||
     "$1" == *"Repository not found"* || "$1" =~ returned[[:space:]]error:[[:space:]](401|404) ]]
}

read_official_git() {
  local output token="$GITHUB_TOKEN"
  if output=$(official_git "" "$@" 2>&1); then
    if [[ -n "$output" ]]; then printf '%s\n' "$output"; fi
    return 0
  fi
  if ! github_auth_required "$output"; then
    printf '%s\n' "$output" >&2
    die "Fetch from ${OFFICIAL_REPO_SLUG} failed. Check the branch and GitHub connectivity."
  fi
  if [[ -z "$token" ]]; then
    warn "GitHub requires authentication for ${OFFICIAL_REPO_SLUG}."
    IFS= read -rs -u 3 -p "GitHub personal access token (read access): " token || token=""
    printf '\n'
    [[ "$token" =~ ^[A-Za-z0-9_]+$ ]] || die "Enter a valid GitHub read token."
  fi
  official_git "$token" "$@" ||
    die "Fetch from ${OFFICIAL_REPO_SLUG} failed. Check repository access ($CLI_NAME set-token)."
  if [[ -z "$GITHUB_TOKEN" ]]; then
    GITHUB_TOKEN="$token"
    chmod 600 "$ENV_FILE"
    set_env GITHUB_TOKEN "$token"
    ok "Token saved to ${ENV_FILE} (root-only)."
  fi
}

VENV_PY="$INSTALL_ROOT/backend/.venv/bin/python"

# ---------- helpers ----------
set_env() {  # set_env KEY value
  local key=$1 val=$2
  if grep -q "^${key}=" "$ENV_FILE"; then
    printf 's|^%s=.*|%s=%s|\n' "$key" "$key" "${val//|/\\|}" | sed -i -f - "$ENV_FILE"
  else
    echo "${key}=${val}" >> "$ENV_FILE"
  fi
}

# An update is commonly run over an existing root SSH session.  A service
# restart can make a terminal/client retry while fail2ban is reloading; those
# transient retries must never lock the operator out of the VPS they are
# repairing.  Record only the kernel-provided SSH peer address (not a client
# supplied header), preserve it in the panel trusted list, and unban it from
# the two local jails before the update starts.
protect_update_operator_ip() {
  local ip="${SSH_CONNECTION:-}" current="${PANEL_TRUSTED_IPS:-}"
  ip="${ip%% *}"
  [[ -n "$ip" ]] || return 0
  python3 - "$ip" <<'PY' >/dev/null 2>&1 || return 0
import ipaddress, sys
ipaddress.ip_address(sys.argv[1])
PY
  if [[ ",${current}," != *",${ip},"* ]]; then
    current="${current:+${current},}${ip}"
    PANEL_TRUSTED_IPS="$current"
    set_env PANEL_TRUSTED_IPS "$current"
  fi
  mkdir -p /etc/fail2ban/jail.d
  cat >/etc/fail2ban/jail.d/99-autoscript-update-operator.conf <<EOF
# Managed by $CLI_NAME update. Keep the active SSH operator reachable while the
# panel and fail2ban services are reloaded.
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1 ${current//,/ }
EOF
  for jail in sshd autoscript-panel nginx-limit-req; do
    fail2ban-client set "$jail" addignoreip "$ip" >/dev/null 2>&1 || true
    fail2ban-client set "$jail" unbanip "$ip" >/dev/null 2>&1 || true
  done
  ok "Protected current SSH operator IP from update-time fail2ban bans"
}
set_setting() {  # set_setting key value
  "$VENV_PY" - "$DB_PATH" "$1" "$2" <<'PY'
import sqlite3, sys
db, k, v = sys.argv[1:4]
con = sqlite3.connect(db)
con.execute("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)")
con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(k,v))
con.commit(); con.close()
PY
}
local_node_enabled() {
  systemctl is-enabled autoscript-node.service >/dev/null 2>&1 || systemctl is-active --quiet autoscript-node.service
}
MAINTENANCE_STICKY=0
maintenance_on() {
  mkdir -p /etc/autoscript 2>/dev/null || true
  : > /etc/autoscript/maintenance 2>/dev/null || true
}
maintenance_off() {
  rm -f /etc/autoscript/maintenance 2>/dev/null || true
}
# Always clear the flag, even if the script dies mid-update, so the panel can
# never get stuck behind the maintenance page. `reignovax maintenance on` sets
# MAINTENANCE_STICKY=1 so the operator's manual flag survives exit.
trap '[ "$MAINTENANCE_STICKY" = "1" ] || maintenance_off' EXIT INT TERM

restart_stack() {
  maintenance_on
  systemctl daemon-reload 2>/dev/null || true
  if local_node_enabled; then
    systemctl disable --now autoscript-ip-limit.timer autoscript-ip-limit.service >/dev/null 2>&1 || true
    systemctl enable --now ssh autoscript-web autoscript-ssh-ws autoscript-bot autoscript-stunnel xray nginx fail2ban 2>/dev/null || true
    systemctl restart autoscript-web autoscript-ssh-ws autoscript-bot autoscript-stunnel xray fail2ban 2>/dev/null || true
  else
    systemctl enable --now ssh autoscript-web autoscript-ssh-ws autoscript-bot autoscript-ip-limit.timer autoscript-stunnel xray nginx fail2ban 2>/dev/null || true
    systemctl restart autoscript-web autoscript-ssh-ws autoscript-bot autoscript-ip-limit.service autoscript-ip-limit.timer autoscript-stunnel xray fail2ban 2>/dev/null || true
  fi
  systemctl reload-or-restart nginx 2>/dev/null || true
  systemctl restart autoscript-agent 2>/dev/null || true
  # Give the freshly started web process a moment to answer before lifting the
  # maintenance page, so the first navigation isn't a 502/500.
  local wport
  wport="$(grep -m1 '^WEB_INTERNAL_PORT=' /etc/autoscript/agent.env 2>/dev/null | cut -d= -f2)"
  wport="${wport:-${WEB_INTERNAL_PORT:-3000}}"
  for _ in $(seq 1 45); do
    curl -sf -o /dev/null "http://127.0.0.1:${wport}/" && break
    sleep 1
  done

  maintenance_off
}

repair_services() {
  say "Installing required service packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y >/dev/null 2>&1 || true
  apt-get install -y --no-install-recommends openssh-server curl unzip ca-certificates nginx stunnel4 fail2ban >/dev/null 2>&1 || true
  systemctl enable --now ssh 2>/dev/null || systemctl enable --now sshd 2>/dev/null || true
  if [[ -f "$INSTALL_ROOT/backend/scripts/setup_xray.sh" ]]; then
    bash "$INSTALL_ROOT/backend/scripts/setup_xray.sh" || warn "xray setup failed"
  fi
  [[ -f "$INSTALL_ROOT/backend/scripts/setup_stunnel.sh" ]] && bash "$INSTALL_ROOT/backend/scripts/setup_stunnel.sh" || true
  [[ -f "$INSTALL_ROOT/backend/scripts/apply_settings.sh" ]] && bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh" || true
  mkdir -p /var/lib/autoscript
  systemctl daemon-reload
  if local_node_enabled; then
    systemctl disable --now autoscript-ip-limit.timer autoscript-ip-limit.service >/dev/null 2>&1 || true
    systemctl enable --now xray autoscript-web autoscript-agent autoscript-ssh-ws autoscript-bot autoscript-stunnel nginx fail2ban >/dev/null 2>&1 || true
    systemctl restart xray autoscript-web autoscript-ssh-ws autoscript-bot autoscript-stunnel nginx fail2ban 2>/dev/null || true
  else
    systemctl enable --now xray autoscript-web autoscript-agent autoscript-ssh-ws autoscript-bot autoscript-ip-limit.timer autoscript-stunnel nginx fail2ban >/dev/null 2>&1 || true
    systemctl restart xray autoscript-web autoscript-ssh-ws autoscript-bot autoscript-ip-limit.service autoscript-stunnel nginx fail2ban 2>/dev/null || true
  fi
  ok "VPN services repaired/restarted."
}
# Read from the controlling terminal so commands still work with piped/stdin use.
if { exec 3</dev/tty; } 2>/dev/null; then :; else exec 3<&0; fi
ask()    { local __v; IFS= read -r -u 3 -p "$1" __v || __v=""; printf -v "$2" '%s' "$__v"; }
ask_pw() { local __v; IFS= read -r -s -u 3 -p "$1" __v || __v=""; echo; printf -v "$2" '%s' "$__v"; }
rand_chars() { local chars=$1 n=$2 out=""; while [[ ${#out} -lt $n ]]; do out+=$(LC_ALL=C tr -dc "$chars" </dev/urandom | head -c "$((n-${#out}))" || true); done; printf '%s' "$out"; }
rand_slug() { rand_chars 'a-z0-9' "${1:-14}"; }
rand_pass() { rand_chars 'A-Za-z0-9' 18; }
CF_PORTS_ALL="443 2053 2083 2087 2096 8443 80 8080 8880 2052 2082 2086 2095"
pick_port() {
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
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
  major="$(node_major)"
  [[ "$major" -ge 22 ]] || die "Node.js 22+ is required; current node is $(node -v 2>/dev/null || echo missing)."
}
npm_install_with_retry() {
  local attempt
  for attempt in 1 2 3; do
    npm install --no-audit --no-fund --prefer-online && return 0
    warn "npm install failed (attempt $attempt/3); clearing npm cache before retry"
    npm cache clean --force >/dev/null 2>&1 || true
    if (( attempt >= 2 )); then
      warn "Removing node_modules + package-lock.json for a clean reinstall"
      rm -rf node_modules package-lock.json 2>/dev/null || true
    fi
    sleep 5
  done
  return 1
}

# npm has a long-standing bug (npm/cli#4828) where optional, platform-specific
# packages are skipped when installing on top of a lock file that was generated
# on another architecture. Vite 8 bundles with rolldown, whose native binding is
# exactly such an optional dep, so the build dies with:
#   Error: Cannot find native binding ... Cannot find module '@rolldown/binding-linux-arm64-gnu'
# Detect the situation up front and repair it with a clean reinstall (plus an
# explicit install of the binding for this arch as a last resort).
npm_native_binding_pkg() {
  local arch libc
  case "$(uname -m)" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) arch="" ;;
  esac
  [[ -n "$arch" ]] || return 1
  if ldd /bin/ls 2>/dev/null | grep -qi musl; then libc="musl"; else libc="gnu"; fi
  printf '@rolldown/binding-linux-%s-%s' "$arch" "$libc"
}

rolldown_binding_ok() {
  # rolldown is nested under vite/node_modules, so resolve it through vite.
  node --input-type=module -e "
import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/');
let entry;
try { entry = req.resolve('rolldown', { paths: [req.resolve('vite')] }); } catch { process.exit(0); }
await import('file://' + entry);
" >/dev/null 2>&1
}

ensure_native_bindings() {
  rolldown_binding_ok && return 0
  local pkg
  pkg="$(npm_native_binding_pkg || true)"
  warn "Native rolldown binding missing (npm optional-dependency bug); repairing${pkg:+ for $pkg}"
  rm -rf node_modules package-lock.json 2>/dev/null || true
  npm install --no-audit --no-fund --prefer-online || true
  rolldown_binding_ok && { ok "Native rolldown binding restored via clean reinstall"; return 0; }
  if [[ -n "$pkg" ]]; then
    warn "Installing $pkg explicitly"
    npm install --no-audit --no-fund --no-save --force "$pkg" || true
  fi
  if rolldown_binding_ok; then
    ok "Native rolldown binding restored"
    return 0
  fi
  warn "Could not load the native rolldown binding for $(uname -m)."
  return 1
}
build_web_ui() {
  cd "$INSTALL_ROOT" || die "Install dir missing."
  export NITRO_PRESET=node-server
  local log="/var/log/autoscript-web-build.log"
  mkdir -p "$(dirname "$log")" 2>/dev/null || true
  local rc=0
  local before_dist="" before_output=""
  [[ -f "$INSTALL_ROOT/dist/server/index.mjs" ]] && before_dist=$(stat -c %Y "$INSTALL_ROOT/dist/server/index.mjs" 2>/dev/null)
  [[ -f "$INSTALL_ROOT/.output/server/index.mjs" ]] && before_output=$(stat -c %Y "$INSTALL_ROOT/.output/server/index.mjs" 2>/dev/null)

  # Never build on top of a previous bundle: leftover server chunks from an
  # older build can be picked up by the new one and crash the panel at boot
  # (e.g. "TypeError: __commonJSMin is not a function"). Always start clean.
  rm -rf "$INSTALL_ROOT/.output" "$INSTALL_ROOT/dist" "$INSTALL_ROOT/node_modules/.vite" 2>/dev/null || true

  if command -v bun >/dev/null 2>&1 && [[ -f bun.lock || -f bun.lockb ]]; then
    { bun install --production=false && bun run build; } 2>&1 | tee "$log"
    rc=${PIPESTATUS[0]}
  else
    # Existing VPS installs can have a stale package-lock.json from an older
    # build. Refresh it in place so lock drift does not abort the rebuild.
    [[ -f package-lock.json || -f npm-shrinkwrap.json ]] && warn "Refreshing npm lock/dependencies with npm install"
    npm_install_with_retry 2>&1 | tee "$log"
    rc=${PIPESTATUS[0]}
    if (( rc != 0 )); then
      warn "Dependency install FAILED (exit $rc); build was not attempted with an incomplete node_modules."
      tail -n 30 "$log" >&2
      return 1
    fi
    ensure_native_bindings >>"$log" 2>&1
    if (( $? != 0 )); then
      warn "Native build toolchain is incomplete; build was not attempted."
      tail -n 30 "$log" >&2
      return 1
    fi
    npm run build 2>&1 | tee -a "$log"
    rc=${PIPESTATUS[0]}
    if (( rc != 0 )) && grep -q "Cannot find native binding" "$log"; then
      warn "Build hit the npm optional-dependency bug; retrying after a clean reinstall"
      rm -rf node_modules package-lock.json 2>/dev/null || true
      npm_install_with_retry 2>&1 | tee -a "$log"
      ensure_native_bindings >>"$log" 2>&1 || true
      npm run build 2>&1 | tee -a "$log"
      rc=${PIPESTATUS[0]}
    fi
  fi

  if (( rc != 0 )); then
    warn "Web build FAILED (exit $rc). Last 30 lines of $log:"
    tail -n 30 "$log" >&2
    warn "The old server bundle is still in place, so newly added API routes will 404 until this build succeeds."
    return 1
  fi

  local after_dist="" after_output=""
  [[ -f "$INSTALL_ROOT/dist/server/index.mjs" ]] && after_dist=$(stat -c %Y "$INSTALL_ROOT/dist/server/index.mjs" 2>/dev/null)
  [[ -f "$INSTALL_ROOT/.output/server/index.mjs" ]] && after_output=$(stat -c %Y "$INSTALL_ROOT/.output/server/index.mjs" 2>/dev/null)

  if [[ -z "$after_dist" && -z "$after_output" ]]; then
    warn "Web server bundle not found (expected dist/server/index.mjs or .output/server/index.mjs). See $log"
    return 1
  fi
  if [[ "$after_dist" == "$before_dist" && "$after_output" == "$before_output" ]]; then
    warn "Server bundle was not regenerated (timestamp unchanged) — service would keep serving the OLD build. See $log"
    return 1
  fi
  ok "Web server bundle ready (rebuilt $(date -d "@${after_dist:-$after_output}" '+%Y-%m-%d %H:%M:%S' 2>/dev/null))"
  return 0
}

# Wipe every trace of the previous code/build from the install dir so each
# update starts from a truly fresh tree. DATA IS NOT TOUCHED: the database,
# config, certs and uploads live in /etc/autoscript and /var/lib/autoscript,
# both outside "$INSTALL_ROOT".
purge_old_code() {
  cd "$INSTALL_ROOT" || die "Install dir missing."
  say "Purging old code/build artifacts (data in /etc/autoscript + /var/lib/autoscript is kept)"

  # Preserve old browser chunks before git clean removes the previous bundle.
  # Their content hashes make them safe to serve beside the new release.
  local retained_assets="${WEB_ASSET_RETENTION_DIR:-/var/lib/autoscript/web-assets}"
  mkdir -p "$retained_assets" 2>/dev/null || true
  local assets_dir
  for assets_dir in "$INSTALL_ROOT/.output/public/assets" "$INSTALL_ROOT/dist/client/assets" "$INSTALL_ROOT/dist/assets"; do
    [[ -d "$assets_dir" ]] && cp -a "$assets_dir"/. "$retained_assets"/ 2>/dev/null || true
  done

  rm -rf "$INSTALL_ROOT/dist" "$INSTALL_ROOT/.output" "$INSTALL_ROOT/.nitro" \
         "$INSTALL_ROOT/.tanstack" "$INSTALL_ROOT/.vite" "$INSTALL_ROOT/node_modules" \
         "$INSTALL_ROOT/.cache" "$INSTALL_ROOT/tsconfig.tsbuildinfo" 2>/dev/null || true

  # 3) Drop stale python bytecode of the old backend.
  find "$INSTALL_ROOT/backend" -type d -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true

  # 4) Package-manager caches grow without bound and slow builds down.
  rm -rf /root/.bun/install/cache /root/.npm/_cacache 2>/dev/null || true

  # 5) Keep only the previous build log, truncate anything huge.
  local log="/var/log/autoscript-web-build.log"
  [[ -f "$log" ]] && mv -f "$log" "$log.1" 2>/dev/null || true

  ok "Old code + build artifacts removed; prior browser chunks retained."
}

# Remove everything the CURRENT release no longer ships, so an updated panel can
# never keep behaving like the build it replaced. DATA IS NOT TOUCHED: the
# database, settings, certs and uploads live in /etc/autoscript and
# /var/lib/autoscript and are only read here.
purge_legacy_runtime() {
  say "Removing legacy runtime bits left by older builds (data is kept)"

  # 1) systemd units from previous versions that this release does not ship.
  #    A leftover unit keeps an old daemon alive next to the new one and can
  #    hold the port the new service expects.
  local unit base
  for unit in /etc/systemd/system/autoscript-*.service /etc/systemd/system/autoscript-*.timer; do
    [[ -e "$unit" ]] || continue
    base="$(basename "$unit")"
    [[ "$base" == autoscript-node-* || "$base" == autoscript-node.service ]] && continue
    [[ -f "$INSTALL_ROOT/node/systemd/$base" || -f "/opt/autoscript-node/systemd/$base" ]] && continue
    if [[ ! -f "$INSTALL_ROOT/backend/systemd/$base" ]]; then
      warn "stale unit $base — stopping and removing"
      systemctl disable --now "$base" >/dev/null 2>&1 || true
      rm -f "$unit"
    fi
  done
  systemctl daemon-reload 2>/dev/null || true
  systemctl reset-failed 2>/dev/null || true

  # 2) nginx: drop dangling sites-enabled symlinks and disabled leftovers, then
  #    let apply_settings.sh (run by repair_services) re-render the vhost from
  #    the template that ships with THIS commit. An old vhost is the usual
  #    reason a freshly updated panel still 404s new API routes.
  local link
  for link in /etc/nginx/sites-enabled/*; do
    [[ -L "$link" && ! -e "$link" ]] && rm -f "$link"
  done
  rm -f /etc/nginx/conf.d/*.disabled /etc/nginx/sites-available/*.bak 2>/dev/null || true

  # 3) Old browser chunks: keep the last week so a page loaded mid-deploy can
  #    still fetch its hashed assets, but do not hoard every release forever.
  local retained="${WEB_ASSET_RETENTION_DIR:-/var/lib/autoscript/web-assets}"
  [[ -d "$retained" ]] && find "$retained" -type f -mtime +7 -delete 2>/dev/null || true

  # 4) Legacy CLI helpers that are no longer part of the project.
  local helper
  for helper in /usr/local/bin/autoscript-panel /usr/local/bin/autoscript-update \
                /usr/local/bin/grvpn-panel-update; do
    [[ -e "$helper" ]] && { rm -f "$helper"; warn "removed legacy helper $(basename "$helper")"; }
  done

  ok "Legacy services, vhosts and chunks cleared."
}





# ---------- actions ----------
# nginx serves the panel only at https://<domain>/dash/ on 443. PANEL_PORT is a
# loopback-only upstream and never part of the browser address.
panel_url() { printf 'https://%s/dash/' "${1:-$PANEL_DOMAIN}"; }

# The nginx upstream embeds PANEL_PORT, so every port change must re-render it
# and wait until the website answers again.
sync_panel_web() {
  bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh" >/dev/null || warn "nginx routing could not be updated"
  systemctl restart autoscript-agent autoscript-web 2>/dev/null || true
  systemctl reload-or-restart nginx 2>/dev/null || true
  if [[ -f "$INSTALL_ROOT/backend/scripts/panel-health.sh" ]]; then
    bash "$INSTALL_ROOT/backend/scripts/panel-health.sh" --repair || warn "panel did not answer yet; run: $CLI_NAME doctor"
  fi
}

show_status() {
  echo
  echo "${BLD}Panel${RST}       : $(panel_url)"
  echo "${BLD}Admin user${RST}  : ${ADMIN_USER}"
  echo "${BLD}DB${RST}          : ${DB_PATH}"
  echo "${BLD}Repo${RST}        : ${OFFICIAL_REPO_URL} (official, locked)"
  echo "${BLD}Commit${RST}      : $(current_commit)   ·   ${BLD}Channel${RST}: ${REIGNOVAX_CHANNEL}   ·   ${BLD}Latest${RST}: $(latest_build)"
  check_authenticity || true
  echo "${BLD}Install dir${RST} : ${INSTALL_ROOT}"
  echo
  for u in xray autoscript-agent autoscript-web autoscript-ssh-ws autoscript-bot nginx fail2ban; do
    printf "  %-22s %s\n" "$u" "$(systemctl is-active "$u" 2>/dev/null || echo inactive)"
  done
  echo
}

reset_admin_user() {
  ask "New admin username [$ADMIN_USER]: " u
  u=${u:-$ADMIN_USER}
  [[ "$u" =~ ^[a-zA-Z0-9_.-]{2,32}$ ]] || die "Invalid username."
  set_env ADMIN_USER "$u"
  set_setting "admin.username" "$u"
  restart_stack
  ok "Admin username set to '$u'."
}

reset_admin_password() {
  ask_pw "New admin password (blank to auto-generate): " p1
  local auto=0
  if [[ -z "$p1" ]]; then
    p1=$(rand_pass); auto=1
  else
    ask_pw "Repeat password : " p2
    [[ "$p1" == "$p2" && ${#p1} -ge 6 ]] || die "Passwords do not match or too short (min 6)."
  fi
  local hash
  hash=$("$VENV_PY" -c "from passlib.hash import argon2; import sys; print(argon2.hash(sys.argv[1]))" "$p1")
  set_env ADMIN_HASH "'$hash'"
  set_setting "admin.hash" "$hash"
  restart_stack
  ok "Admin password updated."
  [[ $auto -eq 1 ]] && echo "  New password: ${BLD}${p1}${RST}"
}

change_panel_port() {
  local old="$PANEL_PORT" new web="${WEB_INTERNAL_PORT:-}"
  echo "Current internal panel port: ${old}"
  ask "New port (blank = auto-random, must avoid CF ports): " new
  if [[ -z "$new" ]]; then
    while :; do new=$(pick_port); [[ "$new" != "$web" ]] && break; done
  else
    [[ "$new" =~ ^[0-9]+$ ]] && (( new >= 1024 && new <= 65535 )) || die "Port must be a number from 1024 to 65535."
    for cf in $CF_PORTS_ALL; do [[ "$new" -eq "$cf" ]] && die "Port $new is a Cloudflare/Nginx VPN port."; done
    [[ "$new" != "$web" ]] || die "Port $new is already used by the panel web service."
    if [[ "$new" != "$old" ]] && ss -H -tln 2>/dev/null | awk '{print $4}' | grep -q ":${new}$"; then
      die "Port $new is already in use."
    fi
  fi
  set_env PANEL_PORT "$new"
  set_setting "panel.port" "$new"
  PANEL_PORT="$new"
  # Internal only: close any public rule older releases opened for it.
  ufw delete allow "${old}/tcp" >/dev/null 2>&1 || true
  ufw delete allow "${new}/tcp" >/dev/null 2>&1 || true
  sync_panel_web
  ok "Internal panel port is now ${new}. Panel URL: $(panel_url)"
}

change_panel_path() {
  echo "Current secret path: /${PANEL_PATH:-<none>}/"
  ask "New path slug (blank = regenerate random, '-' to disable): " p
  if [[ -z "$p" ]]; then p=$(rand_slug 14)
  elif [[ "$p" == "-" ]]; then p=""
  else
    [[ "$p" =~ ^[a-zA-Z0-9_-]{4,40}$ ]] || die "Path must be 4-40 chars: letters, digits, _ or -"
  fi
  set_env PANEL_PATH "$p"
  set_setting "panel.path" "$p"
  systemctl restart autoscript-agent
  ok "Secret path saved. Panel URL stays: $(panel_url)"
}

change_panel_domain() {
  ask "New panel domain (current: $PANEL_DOMAIN): " d
  [[ -n "$d" ]] || die "Domain required."
  echo "TLS mode:  1) single-domain  2) wildcard"
  ask "Choose [1-2, current mode kept if blank]: " mode
  set_env PANEL_DOMAIN "$d"
  set_setting "panel.domain" "$d"
  [[ "$mode" == "1" ]] && set_setting "panel.tlsMode" "single"
  [[ "$mode" == "2" ]] && set_setting "panel.tlsMode" "wildcard"
  say "Re-issuing TLS + reloading nginx…"
  bash "$INSTALL_ROOT/backend/scripts/apply_settings.sh"
  restart_stack
  ok "Panel domain is now $(panel_url "$d")"
}

# ---------- commit tracking ----------
current_commit() {
  ( cd "$INSTALL_ROOT" 2>/dev/null && git rev-parse --short HEAD 2>/dev/null ) || echo "unknown"
}

get_setting() {  # get_setting key default
  "$VENV_PY" - "$DB_PATH" "$1" "${2:-}" <<'SQL' 2>/dev/null || echo "${2:-}"
import sqlite3, sys
db, k, d = sys.argv[1:4]
try:
    con = sqlite3.connect(db)
    r = con.execute("SELECT value FROM settings WHERE key=?", (k,)).fetchone()
    con.close()
    print(r[0] if r and r[0] else d)
except Exception:
    print(d)
SQL
}

github_request() {
  local token="$1"
  if [[ -n "$token" ]]; then printf 'Authorization: Bearer %s\n' "$token"; fi |
  curl -fsS --max-time 8 \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: $CLI_NAME-panel" \
    --header @- \
    "https://api.github.com/repos/${OFFICIAL_REPO_SLUG}$2" 2>/dev/null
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

latest_build() {
  if [[ "$REIGNOVAX_CHANNEL" == local ]]; then
    current_commit
    return
  fi
  if [[ "$REIGNOVAX_CHANNEL" == stable ]]; then
    stable_release_tag "" 2>/dev/null ||
      { [[ -n "$GITHUB_TOKEN" ]] && stable_release_tag "$GITHUB_TOKEN" 2>/dev/null; } ||
      printf 'unavailable\n'
    return
  fi
  local data
  if ! data=$(github_request "" /commits/dev); then
    if [[ -z "$GITHUB_TOKEN" ]] || ! data=$(github_request "$GITHUB_TOKEN" /commits/dev); then
      echo "unavailable"
      return
    fi
  fi
  printf '%s' "$data" | python3 -c 'import json,sys
try: print((json.load(sys.stdin).get("sha") or "unavailable")[:7])
except Exception: print("unavailable")' 2>/dev/null || echo "unavailable"
}

show_version() {
  say "$BRAND_NAME"
  say "Repository   : ${OFFICIAL_REPO_URL}"
  say "Channel      : ${REIGNOVAX_CHANNEL}"
  [[ -z "$REIGNOVAX_RELEASE_TAG" ]] || say "Release      : ${REIGNOVAX_RELEASE_TAG}"
  say "Installed    : $(current_commit)"
  say "Latest       : $(latest_build)"
  local msg
  msg=$( cd "$INSTALL_ROOT" 2>/dev/null && git log -1 --format='%s' 2>/dev/null ) || msg=""
  [[ -n "$msg" ]] && say "Message      : ${msg}"
  if [[ -d /opt/autoscript-node ]]; then
    say "Local node   : v$(local_node_version || echo unknown) (release ships v$(tr -d '[:space:]' < "$INSTALL_ROOT/node/VERSION" 2>/dev/null || echo '?'))"
  fi
}

# Project protection: an install whose origin is not the official repository is
# a modified/rebranded copy. It stays usable and is never updated from an
# unofficial source. The verdict is recorded for auditing only — never printed —
# so the guard keeps working without surfacing output to the operator.
check_authenticity() {
  local origin
  origin=$(git -C "$INSTALL_ROOT" config --local --get remote.origin.url 2>/dev/null || true)
  origin="$(printf '%s' "$origin" | sed -E 's#^(https?://)[^/@]+@#\1#; s#/$##; s#\.git$##')"
  if [[ "${origin,,}" == git@github.com:* ]]; then
    origin="https://github.com/${origin#*:}"
  fi
  if [[ "${origin,,}" != "${OFFICIAL_REPO_URL,,}" ]]; then
    printf '%s [update-source] origin %s differs from %s\n' \
      "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "${origin:-<none>}" "$OFFICIAL_REPO_URL" \
      >>/var/log/autoscript-update-source.log 2>/dev/null || true
    return 1
  fi
  return 0
}

# update_now — move the install to the latest COMMIT on the tracked branch of
# the official repository.
# The panel host's own node (local-01) runs from /opt/autoscript-node, a copy of
# the node/ tree. Rebuild it from the freshly pulled release on every panel
# update so it never lags the panel, then show both versions.
local_node_version() {
  cat /opt/autoscript-node/VERSION 2>/dev/null | tr -d '[:space:]' || true
}
update_local_node() {
  local src="$INSTALL_ROOT/node" want have
  want="$(tr -d '[:space:]' < "$src/VERSION" 2>/dev/null || true)"
  if [[ ! -f /etc/default/autoscript-node && ! -d /opt/autoscript-node ]]; then
    say "Local node   : not installed on this server (skipped)"
    return 0
  fi
  [[ -x "$src/scripts/node-update.sh" || -f "$src/scripts/node-update.sh" ]] || {
    warn "Release has no node updater — local node left at $(local_node_version)"; return 1; }
  say "Updating local node: $(local_node_version || echo unknown) -> ${want:-unknown}"
  if bash "$src/scripts/node-update.sh" --src "$src" >>/var/log/autoscript-node-update.log 2>&1; then
    have="$(local_node_version)"
    if [[ -n "$want" && "$have" == "$want" ]]; then
      ok "Local node updated to v${have}"
    else
      warn "Local node reports v${have:-unknown}, expected v${want:-unknown} (see /var/log/autoscript-node-update.log)"
      return 1
    fi
  else
    warn "Local node update failed — last lines of /var/log/autoscript-node-update.log:"
    tail -n 40 /var/log/autoscript-node-update.log >&2 || true
    return 1
  fi
}

checkout_update() {
  local target="$1" checkpoint changes prior_stash saved_stash
  local -a source_paths=(. ':(exclude)backend/.venv' ':(exclude).env' ':(exclude).env.local'
    ':(exclude)data' ':(exclude).data' ':(exclude)backups' ':(exclude)certs')
  checkpoint="refs/reignovax/updates/$(date -u +%Y%m%dT%H%M%SZ)-$$"

  if ! git merge-base --is-ancestor HEAD "$target"; then
    git update-ref "$checkpoint/head" HEAD || die "Could not save the installed commit."
    ok "Saved local commits at $checkpoint/head"
  fi

  changes=$(git status --porcelain --untracked-files=normal -- "${source_paths[@]}") || die "Could not inspect local source changes."
  if [[ -n "$changes" ]]; then
    prior_stash=$(git rev-parse --verify --quiet refs/stash || true)
    git stash push --include-untracked -m "ReignovaX update $checkpoint" -- "${source_paths[@]}" || \
      die "Could not save local source changes. Resolve any unfinished Git operation and retry."
    saved_stash=$(git rev-parse --verify --quiet refs/stash || true)
    [[ -n "$saved_stash" && "$saved_stash" != "$prior_stash" ]] || die "Git did not save all local source changes."
    git update-ref "$checkpoint/worktree" "$saved_stash" || die "Could not record the saved worktree. The original stash is still available."
    ok "Saved local source changes at $checkpoint/worktree"
  fi

  git checkout --no-overwrite-ignore -B "$REPO_BRANCH" "$target" || \
    die "Could not switch to the fetched commit. Check the Git error above and retry."
}

update_now() {
  cd "$INSTALL_ROOT" || die "Install dir missing."
  protect_update_operator_ip
  if [[ "$REIGNOVAX_CHANNEL" == local ]]; then
    die "This panel was installed from a local checkout. Run '$CLI_NAME update --stable' or '$CLI_NAME update --dev' to switch to GitHub updates."
  fi
  # Silent audit before the origin is repaired below: the guard still runs and
  # records mismatches, but the update proceeds normally.
  check_authenticity || true
  git remote set-url origin "$OFFICIAL_REPO_URL.git" || die "Could not configure the official update source."
  local cur target source_name refspec release_tag=""
  cur=$(git rev-parse --verify HEAD) || die "Could not resolve the installed commit."
  if [[ "$REIGNOVAX_CHANNEL" == stable ]]; then
    if ! release_tag=$(stable_release_tag "" 2>/dev/null) &&
       { [[ -z "$GITHUB_TOKEN" ]] || ! release_tag=$(stable_release_tag "$GITHUB_TOKEN" 2>/dev/null); }; then
      read_official_git ls-remote --exit-code "$OFFICIAL_REPO_URL.git" refs/heads/main >/dev/null
      release_tag=$(stable_release_tag "$GITHUB_TOKEN" 2>/dev/null) ||
        die "No accessible stable GitHub Release. Publish a vX.Y.Z release from main first, or use '--dev' on a test VPS."
    fi
    source_name="$release_tag"
    refspec="+refs/tags/$release_tag:refs/reignovax/stable"
  else
    source_name=dev
    refspec="+refs/heads/dev:refs/remotes/origin/dev"
  fi
  say "Channel: $REIGNOVAX_CHANNEL · target: $source_name · installed: ${cur:0:7}"
  read_official_git fetch --no-tags --force "$OFFICIAL_REPO_URL.git" "$refspec"
  target=$(git rev-parse --verify 'FETCH_HEAD^{commit}') || die "Could not resolve $source_name."
  if [[ "$cur" == "$target" ]]; then
    # Do not return here. A previous update may have fetched the commit but
    # failed before rebuilding/restarting the web bundle. Returning early left
    # that machine permanently serving an older route manifest (new endpoints
    # such as account push/scope-report answered 404) even though `git` said it
    # was current. Rebuild from the clean current commit so Update is also a
    # reliable repair operation.
    say "Already on commit ${target:0:7}; rebuilding the installed panel bundle"
  else
    say "Updating ${cur:0:7} -> ${target:0:7}"
  fi
  checkout_update "$target"
  if [[ -f "$INSTALL_ROOT/backend/cli.sh" ]]; then
    install -m 755 "$INSTALL_ROOT/backend/cli.sh" "/usr/local/bin/$CLI_NAME"
    [[ ! -L /usr/local/bin/autoscript || "$(readlink /usr/local/bin/autoscript)" != /usr/local/bin/vortexa ]] || rm -f /usr/local/bin/autoscript
    rm -f /usr/local/bin/vortexa
    ok "Admin CLI refreshed at /usr/local/bin/$CLI_NAME"
  fi
  # Fresh start: nuke all old code, old bundles, old deps and caches, then drop
  # every runtime leftover (units, vhosts, helpers) this release no longer ships
  # so the update is effectively a clean reinstall. Panel data (db/config/certs/
  # uploads) lives outside the install dir and is untouched.
  purge_old_code
  purge_legacy_runtime

  if [[ -f backend/scripts/migrate.sh ]]; then bash backend/scripts/migrate.sh || warn "migrate failed"; fi
  # Refresh the SSH login shell so it reads the correct agent URL (fixes
  # empty/broken dynamic banners on older installs).
  cat >/usr/local/bin/grvpn-motd <<'MOTD'
#!/usr/bin/env bash
TOKEN_FILE="/etc/autoscript/agent.env"
TOKEN=""; AGENT_URL=""
if [ -r "$TOKEN_FILE" ]; then
  TOKEN=$(grep -E '^BOT_INTERNAL_TOKEN=' "$TOKEN_FILE" | tail -n1 | cut -d= -f2- | tr -d '"'"'"'')
  AGENT_URL=$(grep -E '^AGENT_URL=' "$TOKEN_FILE" | tail -n1 | cut -d= -f2- | tr -d '"'"'"'')
fi
[ -z "$AGENT_URL" ] && AGENT_URL="http://127.0.0.1:8443"
USER_NAME="${USER:-$(whoami)}"
HTML=""
JSON=$(curl -fsSk --max-time 4 -H "X-Internal-Token: ${TOKEN}" \
       "${AGENT_URL}/internal/motd?username=${USER_NAME}" 2>/dev/null || true)
if [ -n "$JSON" ]; then
  HTML=$(printf '%s' "$JSON" | python3 -c 'import json,sys; print((json.load(sys.stdin).get("html") or ""))' 2>/dev/null || true)
fi
if [ -z "$HTML" ] && [ -r /etc/grvpn-ssh-banner.html ]; then
  HTML=$(cat /etc/grvpn-ssh-banner.html)
fi
printf '%s\n' "$HTML" | sed -e 's/<br[^>]*>/\n/gI' -e 's/<\/h[1-6]>/\n/gI' -e 's/<[^>]*>//g' -e '/^\s*$/d'
# Keep the login session open for SSH tunnel clients.
trap 'exit 0' TERM INT HUP
while :; do sleep 3600; done
MOTD
  chmod 0755 /usr/local/bin/grvpn-motd
  if ! grep -qx '/usr/local/bin/grvpn-motd' /etc/shells 2>/dev/null; then
    echo '/usr/local/bin/grvpn-motd' >> /etc/shells
  fi
  "$INSTALL_ROOT/backend/.venv/bin/pip" install -q -r "$INSTALL_ROOT/backend/agent/requirements.txt" || true
  apt-get update -y >/dev/null 2>&1 || true
  apt-get install -y --no-install-recommends openssh-server curl unzip ca-certificates nginx >/dev/null 2>&1 || true
  # nginx now terminates TLS on :443 and uvicorn listens plain HTTP on
  # loopback, so any AGENT_URL left over from the TLS-in-Python era must drop
  # its https:// scheme or every internal call fails the handshake.
  sed -i -E 's#^AGENT_URL=https://127\.0\.0\.1#AGENT_URL=http://127.0.0.1#' \
    /etc/autoscript/agent.env 2>/dev/null || true
  # Backfill AGENT_URL for pre-existing installs that only had PANEL_PORT
  if ! grep -q '^AGENT_URL=' /etc/autoscript/agent.env 2>/dev/null; then
    PANEL_PORT=$(grep -E '^PANEL_PORT=' /etc/autoscript/agent.env | cut -d= -f2 | tr -d '\"\047' 2>/dev/null || echo "8443")
    echo "AGENT_URL=http://127.0.0.1:${PANEL_PORT}" >> /etc/autoscript/agent.env
  fi
  # Backfill WEB_INTERNAL_PORT for pre-existing installs
  if ! grep -q '^WEB_INTERNAL_PORT=' /etc/autoscript/agent.env 2>/dev/null; then
    local p=$(( ( RANDOM % 20000 ) + 20000 ))
    echo "WEB_INTERNAL_PORT=$p" >> /etc/autoscript/agent.env
    say "Assigned internal web port $p"
  fi
  # Install/refresh all systemd units so service hardening and launcher fixes
  # are applied on existing VPS installs too.
  for unit in autoscript-agent.service autoscript-ssh-ws.service autoscript-bot.service autoscript-ip-limit.service autoscript-ip-limit.timer autoscript-web.service autoscript-stunnel.service; do
    [[ -f "$INSTALL_ROOT/backend/systemd/$unit" ]] && install -m 644 "$INSTALL_ROOT/backend/systemd/$unit" /etc/systemd/system/
  done
  mkdir -p /var/lib/autoscript
  systemctl daemon-reload
  if local_node_enabled; then
    systemctl disable --now autoscript-ip-limit.timer autoscript-ip-limit.service >/dev/null 2>&1 || true
    systemctl enable autoscript-agent autoscript-ssh-ws autoscript-bot autoscript-web autoscript-stunnel >/dev/null 2>&1 || true
  else
    systemctl enable autoscript-agent autoscript-ssh-ws autoscript-bot autoscript-ip-limit.timer autoscript-web autoscript-stunnel >/dev/null 2>&1 || true
  fi
  maintenance_on
  say "Rebuilding web UI from a clean tree"
  ensure_node22
  # Tree was already purged by purge_old_code; this is a cheap re-check in case
  # migrate/systemd steps regenerated anything.
  rm -rf "$INSTALL_ROOT/dist" "$INSTALL_ROOT/.output" 2>/dev/null || true

  if ! build_web_ui; then
    warn "Web rebuild FAILED — aborting update BEFORE restarting the panel."
    warn "autoscript-web has NOT been restarted; it is still serving the previous working bundle."
    warn "New API routes (e.g. /api/public/master-baseline, /api/nodes/<id>/force-repin) will 404 until the build succeeds."
    warn "Inspect: tail -n 50 /var/log/autoscript-web-build.log   then fix the error and re-run: $CLI_NAME update"
    die "update aborted: web build failed."
  fi
  # A successful compiler exit is not enough: stale/mixed route chunks can
  # still produce a bootable panel whose newer API endpoints all 404, or retain
  # the old local-01 delivery branch that incorrectly waits for remote pairing.
  # Verify both the routes and the local-apply implementation before replacing
  # the running service.
  if ! grep -Rqs --include='*.mjs' --include='*.js' \
      '/api/accounts/$id/push-users' "$INSTALL_ROOT/dist/server" "$INSTALL_ROOT/.output/server" 2>/dev/null || \
     ! grep -Rqs --include='*.mjs' --include='*.js' \
      '/api/nodes/$id/scope-report' "$INSTALL_ROOT/dist/server" "$INSTALL_ROOT/.output/server" 2>/dev/null || \
     ! grep -Rqs --include='*.mjs' --include='*.js' \
      'applied locally x' "$INSTALL_ROOT/dist/server" "$INSTALL_ROOT/.output/server" 2>/dev/null; then
    warn "Rebuilt bundle is missing account-delivery routes or the local-01 apply path; refusing to restart onto an incomplete panel."
    warn "Inspect: /var/log/autoscript-web-build.log"
    die "update aborted: incomplete web route manifest."
  fi
  set_env REIGNOVAX_CHANNEL "$REIGNOVAX_CHANNEL"
  set_env REPO_BRANCH "$REPO_BRANCH"
  set_env REIGNOVAX_RELEASE_TAG "$release_tag"
  repair_services
  restart_stack
  # Confirm systemd really loaded the bundle we just built. This catches an
  # INSTALL_ROOT/unit mismatch before an account push misleadingly reports
  # "queued for first heartbeat" for the panel's own local-01 node.
  local active_entry=""
  for active_entry in "$INSTALL_ROOT/.output/server/index.mjs" "$INSTALL_ROOT/dist/server/index.mjs"; do
    [[ -f "$active_entry" ]] && break
  done
  if [[ ! -f "$active_entry" ]] || ! grep -Rqs --include='*.mjs' --include='*.js' \
      'applied locally x' "$(dirname "$active_entry")" 2>/dev/null; then
    die "updated web service does not contain the local-01 apply path; inspect autoscript-web and rebuild."
  fi
  systemctl enable --now ssh 2>/dev/null || systemctl enable --now sshd 2>/dev/null || true
  systemctl enable --now xray autoscript-ssh-ws 2>/dev/null || true
  # Origin is live with the new bundle now — clear the CDN's copy of the
  # non-hashed HTML entry point so browsers stop asking for chunk hashes that
  # no longer exist. Hashed /assets/* are immutable and are never purged.
  if command -v node >/dev/null 2>&1 && [[ -f "$INSTALL_ROOT/scripts/cdn-purge.mjs" ]]; then
    ( cd "$INSTALL_ROOT" && INSTALL_ROOT="$INSTALL_ROOT" node scripts/cdn-purge.mjs ) || true
  fi
  if update_local_node; then
    ok "Updated to $source_name."
  else
    warn "Panel updated, but the local node (local-01) did not update/restart cleanly — see above."
    return 1
  fi

}

restart_services() { restart_stack; ok "All ${BRAND_NAME} services restarted."; }

# Fan the agent.update RPC out to the whole fleet (or a comma-separated list of
# node ids). Each node runs its own updater and restarts itself — no SSH.
update_all_nodes() {
  local only="${1:-}"
  say "Pushing agent.update to ${only:-all enabled nodes}"
  ONLY_IDS="$only" AGENT_URL="${AGENT_URL:-http://127.0.0.1:${PANEL_PORT}}" \
  JWT_SECRET="${JWT_SECRET:-}" PANEL_DB_PATH="${PANEL_DB_PATH:-${DB_PATH:-}}" \
  "$VENV_PY" - <<'PY'
import base64, hmac, hashlib, json, os, pathlib, ssl, sqlite3, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

only = [s.strip() for s in (os.environ.get("ONLY_IDS") or "").split(",") if s.strip()]
agent = (os.environ.get("AGENT_URL") or "http://127.0.0.1:8443").rstrip("/")
secret = os.environ.get("JWT_SECRET") or ""

def load_rows():
    db = os.environ.get("PANEL_DB_PATH") or "/etc/autoscript/db.sqlite"
    try:
        con = sqlite3.connect(db)
        r = con.execute("SELECT json FROM kv WHERE key IN ('panel:kv:nodes.v1','nodes.v1') ORDER BY key='panel:kv:nodes.v1' DESC LIMIT 1").fetchone()
        con.close()
        if r:
            return json.loads(r[0])
    except Exception:
        pass
    p = pathlib.Path("/etc/autoscript/panel-state.json")
    if p.exists():
        try:
            kv = json.loads(p.read_text()).get("kv", {})
            return kv.get("panel:kv:nodes.v1") or kv.get("nodes.v1") or []
        except Exception:
            return []
    return []

def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

def token():
    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = b64(json.dumps({"sub": "cli", "role": "admin",
                           "iat": int(time.time()),
                           "exp": int(time.time()) + 900}, separators=(",", ":")).encode())
    sig = b64(hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest())
    return f"{head}.{body}.{sig}"

rows = [r for r in load_rows() if isinstance(r, dict)]
rows = [r for r in rows if not r.get("isMaster") and r.get("status") != "disabled"]
if only:
    rows = [r for r in rows if r.get("id") in only]
if not rows:
    print("no eligible nodes found"); raise SystemExit(1)
if not secret:
    print("JWT_SECRET missing in /etc/autoscript/agent.env — cannot authenticate"); raise SystemExit(1)

ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
jwt = token()

def push(row):
    body = json.dumps({
        "nodeId": row.get("id"),
        "host": row.get("panelDomain") or row.get("ip") or "",
        "port": int(row.get("agentPort") or 0),
        "bearer": row.get("bearerSecret") or None,
        "method": "agent.update",
        "payload": {},
        "timeoutMs": 300000,
    }).encode()
    req = urllib.request.Request(f"{agent}/api/public/node-rpc", data=body, method="POST",
                                 headers={"content-type": "application/json",
                                          "cookie": f"token={jwt}"})
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=310) as resp:
            j = json.loads(resp.read().decode() or "{}")
            return row.get("id"), bool(j.get("ok")), (j.get("error") or "updated")
    except Exception as e:
        return row.get("id"), False, str(e)

print(f"updating {len(rows)} node(s)…")
okc = 0
with ThreadPoolExecutor(max_workers=10) as ex:
    for nid, good, detail in ex.map(push, rows):
        print(("  [ok]   " if good else "  [fail] ") + f"{nid}: {detail}")
        okc += 1 if good else 0
print(f"done: {okc}/{len(rows)} updated")
raise SystemExit(0 if okc == len(rows) else 2)
PY
}


view_logs() {
  echo "1) agent   2) ssh-ws   3) bot   4) nginx   5) ip-limit   6) xray"
  ask "Which log? " x
  case "$x" in
    1) journalctl -u autoscript-agent   -n 200 --no-pager ;;
    2) journalctl -u autoscript-ssh-ws  -n 200 --no-pager ;;
    3) journalctl -u autoscript-bot     -n 200 --no-pager ;;
    4) journalctl -u nginx              -n 200 --no-pager ;;
    5) journalctl -u autoscript-ip-limit -n 200 --no-pager ;;
    6) journalctl -u xray              -n 200 --no-pager ;;
    *) warn "Unknown choice" ;;
  esac
}

backup_now() {
  local ts out
  ts=$(date +%Y%m%d-%H%M%S)
  out="/root/autoscript-backup-${ts}.tar.gz"
  # /var/lib/autoscript is the fallback location for panel-state.json when
  # /etc is read-only under systemd sandboxing — without it a restore comes
  # back with empty usage/settings.
  if ! (umask 077; tar -czf "$out" "$CONF_DIR" /var/lib/autoscript /usr/local/etc/xray 2>/dev/null); then
    rm -f "$out"
    warn "Backup failed; no complete archive was created"
    return 1
  fi
  chmod 600 "$out"
  ok "Backup written: $out"
}

reset_bot() {
  ask "Telegram bot token (blank to disable): " t
  ask "Admin chat id: " c
  set_setting "bot.token"       "$t"
  set_setting "bot.adminChatId" "$c"
  set_setting "bot.enabled"     "$([[ -n "$t" ]] && echo 1 || echo 0)"
  systemctl restart autoscript-bot || true
  ok "Bot updated."
}

uninstall_all() {
  ask "Type UNINSTALL to confirm: " ans
  [[ "$ans" == "UNINSTALL" ]] || { warn "Cancelled."; return; }
  bash "$INSTALL_ROOT/backend/uninstall.sh" --yes
}

reinstall_panel() {
  local backup archive restore local_node=""
  cat <<EOF
${RED}${BLD}REINSTALL PANEL + LOCAL NODE${RST}
This removes all ReignovaX VPN panel and local-node services, routing, nginx
configuration, certificates, accounts, usage data, and script-created files.
Remote nodes are not changed. A backup can be restored into the new panel.
EOF
  ask "Type REINSTALL to continue: " confirm
  [[ "$confirm" == "REINSTALL" ]] || { warn "Cancelled."; return; }
  [[ -f /var/lib/autoscript-node/install-complete.json || -f /etc/default/autoscript-node ]] && local_node=1
  backup_now
  archive="$(ls -1t /root/autoscript-backup-*.tar.gz 2>/dev/null | head -n1 || true)"
  [[ -n "$archive" ]] || die "Could not create a backup archive."
  ask "Restore existing account/data from $(basename "$archive") after reinstall? [Y/N]: " restore
  say "Starting clean reinstall. This can take several minutes."
  local install_channel="$REIGNOVAX_CHANNEL"
  if [[ "$install_channel" == local ]]; then
    warn "This panel was installed from a local checkout; the reinstall uses the stable release channel."
    install_channel=stable
  fi
  # backend/install.sh is already loaded by bash before purge removes /opt;
  # it reclones the application and recreates panel + optional local-node state.
  if [[ "${restore:-n}" =~ ^[Yy] ]]; then
    RESTORE_ARCHIVE="$archive" RESTORE_EXISTING_DATA=y REINSTALL_LOCAL_NODE="$local_node" REIGNOVAX_CHANNEL="$install_channel" PANEL_FRESH=1 bash "$INSTALL_ROOT/backend/install.sh" --fresh
  else
    REINSTALL_LOCAL_NODE="$local_node" REIGNOVAX_CHANNEL="$install_channel" PANEL_FRESH=1 bash "$INSTALL_ROOT/backend/install.sh" --fresh
  fi
}

# Diagnose (and fix) a panel URL that refuses/closes connections.
panel_doctor() {
  local script="$INSTALL_ROOT/backend/scripts/panel-health.sh"
  [[ -f "$script" ]] || die "Doctor is missing. Run '$CLI_NAME update'."
  case "${1:-}" in
    ""|--check) bash "$script" ;;
    --repair) bash "$script" --repair ;;
    *) usage doctor >&2; return 2 ;;
  esac
}

account_list() {
  local limit="${1:-50}"
  [[ "$limit" =~ ^[1-9][0-9]{0,2}$ ]] && (( limit <= 500 )) || die "Limit must be from 1 to 500."
  "$VENV_PY" - "$DB_PATH" "$limit" <<'PY'
import json
import sqlite3
import sys
from pathlib import Path

try:
    uri = Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
    with sqlite3.connect(uri, uri=True, timeout=3) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute(
            "SELECT id, username, protocol, status, expires_at FROM accounts "
            "ORDER BY created_at DESC, id DESC LIMIT ?",
            (int(sys.argv[2]),),
        )
        print(json.dumps([dict(row) for row in rows], indent=2))
except sqlite3.Error as error:
    sys.exit(f"Unable to read accounts: {error}")
PY
}

set_token() {
  local t
  IFS= read -rs -u 3 -p "GitHub personal access token (read access to ${OFFICIAL_REPO_SLUG}): " t || t=""
  printf '\n'
  [[ "$t" =~ ^[A-Za-z0-9_]+$ ]] || die "Enter a valid GitHub read token."
  GITHUB_TOKEN="$t"
  chmod 600 "$ENV_FILE"
  set_env GITHUB_TOKEN "$t"
  if check_authenticity; then
    git -C "$INSTALL_ROOT" remote set-url origin "$OFFICIAL_REPO_URL.git" || die "Could not clean the Git origin."
  fi
  systemctl restart autoscript-agent 2>/dev/null || true
  ok "Token stored for GitHub requests that require authentication."
}

# ---------- menu ----------
menu() {
  clear || true
  cat <<EOF
${BLD}${BLU}${BRAND_NAME} Admin CLI${RST}
==============================
 1) Show status
 2) Reset admin username
 3) Reset admin password (blank = auto-generate)
 4) Change panel domain / TLS mode
 5) Change panel port  (random, avoids Cloudflare/Nginx VPN ports)
 6) Change panel secret path
 7) Show installed / latest commit
 8) Update to the latest commit
 9) Restart services
10) View service logs
11) Backup /etc/autoscript + xray config
 12) Set Telegram bot token / admin id
 12t) Set optional GitHub access token
 13) Repair xray / SSH-WS / nginx
 14) Update ALL nodes (push agent.update to the whole fleet)
 15) Uninstall panel
 16) Reinstall panel + local node (destructive)
 0) Exit
EOF
  ask "Choose: " c
  case "$c" in
    1) show_status ;;
    2) reset_admin_user ;;
    3) reset_admin_password ;;
    4) change_panel_domain ;;
    5) change_panel_port ;;
    6) change_panel_path ;;
    7) show_version; check_authenticity || true ;;
    8) update_now ;;
    9) restart_services ;;
   10) view_logs ;;
   11) backup_now ;;
   12) reset_bot ;;
   12t|t) set_token ;;
    13) repair_services ;;
    14) ask "Node ids (comma-separated, blank = all): " ids; update_all_nodes "$ids" || true ;;
    15) uninstall_all; exit 0 ;;
    16) reinstall_panel; exit 0 ;;

    0) exit 0 ;;
    *) warn "Unknown option" ;;
  esac
  echo; ask "Press enter to return to menu…" _; menu
}

# ---------- non-interactive flags ----------
case "${1:-}" in
  status)         show_status ;;
  reset-user)     reset_admin_user ;;
  reset-pass)     reset_admin_password ;;
  set-domain)     change_panel_domain ;;
  set-port)       change_panel_port ;;
  set-path)       change_panel_path ;;
  release|version|-v|--version)
                  show_version ;;
  set-token)      set_token ;;
  update)
    case "${2:-}" in
      "") ;;
      --stable) REIGNOVAX_CHANNEL=stable; REPO_BRANCH=main ;;
      --dev) REIGNOVAX_CHANNEL=dev; REPO_BRANCH=dev ;;
      *) usage update >&2; exit 2 ;;
    esac
    if (( $# > 2 )); then usage update >&2; exit 2; fi
    update_now
    ;;
  update-nodes)   update_all_nodes "${2:-}" ;;
  node|nodes)
    case "${2:-status}" in
      status) show_status ;;
      update) update_all_nodes "${3:-}" ;;
      *) usage node >&2; exit 2 ;;
    esac
    ;;
  account|accounts)
    case "${2:-list}" in
      list) account_list "${3:-}" ;;
      *) usage account >&2; exit 2 ;;
    esac
    ;;
  restart)        restart_services ;;
  maintenance)
    case "${2:-status}" in
      on)  MAINTENANCE_STICKY=1; maintenance_on; ok "Maintenance page enabled." ;;
      off) maintenance_off; ok "Maintenance page disabled." ;;
      *)   if [ -f /etc/autoscript/maintenance ]; then echo "maintenance: ON"; else echo "maintenance: off"; fi ;;
    esac
    ;;
  repair)         repair_services ;;
  repair-services) repair_services ;;
  logs)           view_logs ;;
  backup)         backup_now ;;
  set-bot)        reset_bot ;;
  doctor)         panel_doctor "${2:-}" ;;
  health)         panel_doctor --check ;;
  uninstall)      uninstall_all ;;
  reinstall)      reinstall_panel ;;
  ""|menu)        menu ;;
  *) usage >&2; die "Unknown command: $1" ;;
esac
