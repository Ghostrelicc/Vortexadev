#!/usr/bin/env bash
# GRVPN node updater — CLEAN REBUILD from the latest published code.
#
# Contract:
#   * every file under /opt/autoscript-node is replaced by the payload's copy;
#     anything the current release no longer ships is deleted, so no old code
#     can survive an update;
#   * every managed service/config is re-rendered and restarted from the new
#     templates;
#   * ports and identity NEVER change: /etc/default/autoscript-node,
#     /etc/autoscript (certs, mTLS, state) and system accounts are read-only
#     inputs here.
#
# Usage: node-update.sh [--src /path/to/extracted/release]
# Without --src the release tarball is fetched from $MASTER.
set -Eeuo pipefail

ROOT=/opt/autoscript-node
ENV_FILE=/etc/default/autoscript-node
LOG_DIR=/var/log/autoscript
KEEP_UNITS='autoscript-node-logclean|autoscript-node-update'

log() { printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"; }

# Name the exact command that failed in the log — without this the panel can
# only say "update failed" and nobody knows which step it was.
trap 'rc=$?; log "FAILED (exit $rc) at line $LINENO: $BASH_COMMAND"' ERR

if [[ -r "$ENV_FILE" ]]; then
  # `set -a` so PANEL_DOMAIN/VPN_DOMAIN/CF_*_PORTS reach render-config.sh.
  set -a; # shellcheck disable=SC1090
  source "$ENV_FILE"; set +a
fi

mkdir -p "$ROOT" "$LOG_DIR"

SRC=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --src) SRC="${2:-}"; shift 2 ;;
    *) shift ;;
  esac
done

# ── 0 · OS packages the current release needs ───────────────────────────────
MISSING=()
for bin in ping curl jq openssl tar; do
  command -v "$bin" >/dev/null 2>&1 || MISSING+=("$([ "$bin" = ping ] && echo iputils-ping || echo "$bin")")
done
if ((${#MISSING[@]})); then
  log "installing missing packages: ${MISSING[*]}"
  DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null 2>&1 || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${MISSING[@]}" >/dev/null 2>&1 || true
fi

# ── 1 · fetch the release if the caller did not extract one ─────────────────
TMP=""
cleanup() { [[ -n "$TMP" ]] && rm -rf "$TMP"; }
trap cleanup EXIT

if [[ -z "$SRC" ]]; then
  : "${MASTER:?MASTER is missing from /etc/default/autoscript-node}"
  TMP="$(mktemp -d)"
  # CDN-proof: never accept a cached copy (that is how a node keeps running
  # the old code after "Update") and never mistake a challenge/login page for
  # a release. Falls back to the origin when the edge is in the way.
  # shellcheck source=/dev/null
  if [[ -r "$(dirname "${BASH_SOURCE[0]}")/fetch-release.sh" ]]; then
    source "$(dirname "${BASH_SOURCE[0]}")/fetch-release.sh"
  elif [[ -r "$ROOT/scripts/fetch-release.sh" ]]; then
    source "$ROOT/scripts/fetch-release.sh"
  fi
  if declare -F fetch_release >/dev/null; then
    fetch_release "$MASTER" "$TMP/agent.tgz" || {
      echo "release download failed — see the messages above" >&2; exit 1; }
  else
    curl -fsSL -H 'Cache-Control: no-cache' -H 'Pragma: no-cache' \
      "${MASTER%/}/api/public/node-agent.tar.gz?nocache=$(date +%s)" -o "$TMP/agent.tgz"
    tar -tzf "$TMP/agent.tgz" >/dev/null 2>&1 || {
      echo "the panel returned a page, not a release (CDN or login screen in front of $MASTER)" >&2; exit 1; }
  fi
  mkdir -p "$TMP/x"
  tar -xzf "$TMP/agent.tgz" -C "$TMP/x"
  # The payload is either a flat bundle (agent/, systemd/) or a full repo
  # snapshot (<repo>-<sha>/node/agent/...). Locate the real source root.
  SRC="$(dirname "$(find "$TMP/x" -maxdepth 5 -type d -name agent -print -quit)")"
fi
[[ -d "$SRC/agent" ]] || { echo "update payload has no agent/ directory" >&2; exit 1; }

log "clean rebuild from $SRC (release $(cat "$SRC/VERSION" 2>/dev/null || echo unknown))"

# ── 2 · replace the whole install tree, keeping only the venv ───────────────
# Everything else is code shipped by the release, so it is removed first and
# copied back fresh — a file deleted upstream cannot linger here.
shopt -s dotglob nullglob
for path in "$ROOT"/*; do
  case "$(basename "$path")" in
    venv) continue ;;
  esac
  rm -rf "$path"
done
shopt -u dotglob nullglob
cp -a "$SRC/." "$ROOT/"
find "$ROOT" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$ROOT" -name '*.py[co]' -delete 2>/dev/null || true
chmod 0755 "$ROOT"/*.sh "$ROOT"/scripts/*.sh 2>/dev/null || true

# The next update must run THIS release's logic.
install -m 0755 "$ROOT/scripts/node-update.sh" /usr/local/bin/autoscript-node-update 2>/dev/null || true

# ── 3 · python deps ─────────────────────────────────────────────────────────
if [[ ! -x "$ROOT/venv/bin/python" ]]; then
  rm -rf "$ROOT/venv"
  python3 -m venv "$ROOT/venv"
fi
"$ROOT/venv/bin/python" -m pip install -q --upgrade pip >/dev/null 2>&1 || true
if [[ -f "$ROOT/requirements.txt" ]]; then
  "$ROOT/venv/bin/python" -m pip install -q -r "$ROOT/requirements.txt" || \
    log "pip install reported errors (continuing)"
fi

# The unprivileged Telegram proxy user must traverse the tree and read its code
# and venv; copying a release can carry a private 0700 directory mode over.
chmod 0755 "$ROOT" 2>/dev/null || true
chmod -R u+rwX,go+rX "$ROOT/mtproto" "$ROOT/venv" 2>/dev/null || true

# ── 4 · systemd units: install the shipped set, drop everything else ────────
if [[ -d "$ROOT/systemd" ]]; then
  for unit in "$ROOT"/systemd/*.service "$ROOT"/systemd/*.timer; do
    [[ -e "$unit" ]] || continue
    install -m 0644 "$unit" "/etc/systemd/system/$(basename "$unit")"
  done
  for unit in /etc/systemd/system/autoscript-node*.service /etc/systemd/system/autoscript-node*.timer; do
    [[ -e "$unit" ]] || continue
    base="$(basename "$unit")"
    [[ "$base" =~ ^($KEEP_UNITS) ]] && continue
    if [[ ! -f "$ROOT/systemd/$base" ]]; then
      log "removing stale unit $base"
      systemctl disable --now "$base" >/dev/null 2>&1 || true
      rm -f "$unit"
    fi
  done
  systemctl daemon-reload
  systemctl reset-failed >/dev/null 2>&1 || true
  [[ -f "$ROOT/systemd/autoscript-node-ssh-ws.service" ]] && \
    systemctl enable autoscript-node-ssh-ws.service >/dev/null 2>&1 || true
fi

# ── 5 · re-render every managed config from the NEW templates ───────────────
# Generated config only. Accounts, certs, keys and /etc/default are read here,
# never rewritten, so listener ports stay exactly as installed.
if [[ -x "$ROOT/render-config.sh" ]]; then
  "$ROOT/render-config.sh" || log "render-config failed (previous config kept)"
fi

# ── 5b ─ ZiVPN: converge existing nodes onto the official zahidbd2 layout ────
# Older releases installed a different unit, certificate and NAT chain. Run
# the vendored official installer (zi.sh / zi2.sh) once when the node is not on
# the official layout, keeping the configured port and panel passwords. A node
# that never had ZiVPN, or one turned off in the panel, is left untouched.
SVC_OFF_DIR="${GRVPN_SVC_OFF_DIR:-/var/lib/autoscript-node/svc-off}"
ZIVPN_HELPER="$ROOT/scripts/zivpn-official.sh"
if [[ -f "$ZIVPN_HELPER" && ! -e "$SVC_OFF_DIR/zivpn" ]]; then
  ZIVPN_STATE="$(bash "$ZIVPN_HELPER" status 2>/dev/null || true)"
  if [[ "$ZIVPN_STATE" == needs-converge ]]; then
    log "converging ZiVPN to the official installer layout"
    if bash "$ZIVPN_HELPER" converge >>"$LOG_DIR/node-update-zivpn.log" 2>&1; then
      log "zivpn converged to the official layout"
    else
      log "warning: zivpn convergence reported errors (see $LOG_DIR/node-update-zivpn.log)"
    fi
  fi
fi

# ── 6 · restart the whole data plane onto the new config ────────────────────
RESTART_FAILED=()
# Restart every INSTALLED unit, even one an earlier cleanup left disabled or
# stopped — skipping those is what left the panel's own node offline after an
# update. A unit that will not come up is reported with its journal.
# Protocols the admin turned off from the panel (service-manage.sh) stay off.
restart_unit() {
  local u="${1%.service}.service"
  systemctl cat "$u" >/dev/null 2>&1 || return 0
  case "${u%.service}" in
    xray|zivpn) if [[ -e "$SVC_OFF_DIR/${u%.service}" ]]; then log "skipping $u (turned off in the panel)"; return 0; fi ;;
    autoscript-mtproto) if [[ -e "$SVC_OFF_DIR/mtproto" ]]; then log "skipping $u (turned off in the panel)"; return 0; fi ;;
  esac
  if systemctl restart "$u" >/dev/null 2>&1 && sleep 1 && systemctl is-active --quiet "$u"; then
    log "restarted $u"
  else
    log "ERROR: $u failed to start"
    systemctl --no-pager --full status "$u" 2>&1 | tail -n 15 || true
    journalctl --no-pager -u "$u" -n 30 2>&1 || true
    RESTART_FAILED+=("$u")
  fi
}

# The node has its own stunnel unit. Starting the distribution's stunnel4 as
# well makes both compete for 445/447/777; the managed unit normally wins and
# the updater then reports a false failure for the duplicate. Retire the
# distribution units before restarting the managed listener. Never fall back
# to distribution services: a missing managed unit requires a reinstall.
#
# On the panel server the local node shares the box with the panel's own
# autoscript-stunnel.service, which already owns 445; that counts as managed
# too, otherwise the fallback starts stunnel4 into an "Address already in use".
retire_legacy_stunnel() {
  local legacy
  for legacy in stunnel4 stunnel; do
    if systemctl cat "$legacy.service" >/dev/null 2>&1; then
      systemctl stop "$legacy.service" >/dev/null 2>&1 || true
      systemctl disable "$legacy.service" >/dev/null 2>&1 || true
      systemctl reset-failed "$legacy.service" >/dev/null 2>&1 || true
    fi
    systemctl mask "$legacy.service" >/dev/null 2>&1 || true
  done
}
restart_stunnel() {
  local managed="" u
  retire_legacy_stunnel
  for u in autoscript-node-stunnel autoscript-stunnel; do
    if systemctl cat "$u.service" >/dev/null 2>&1; then
      managed="$managed $u"
    fi
  done
  if [[ -n "$managed" ]]; then
    for u in $managed; do
      restart_unit "$u"
    done
  else
    log "ERROR: no dedicated stunnel service installed — reinstall the panel or node"
    RESTART_FAILED+=("managed-stunnel-missing")
  fi
}

trap - ERR
set +e
for unit in xray nginx zivpn autoscript-node-ssh-ws; do
  restart_unit "$unit"
done
restart_stunnel
# Telegram MTProto proxy: only on servers where it was chosen at install time.
if [[ -f /etc/grvpn-mtproto/enabled && -f /etc/grvpn-mtproto/config.py && ! -e "$SVC_OFF_DIR/mtproto" ]]; then
  # The unit runs as grvpn-mtproto. Older agents' SSH sweep deleted that user,
  # which makes every start fail with 217/USER — recreate it before starting.
  getent group grvpn-mtproto >/dev/null 2>&1 || groupadd --system grvpn-mtproto >/dev/null 2>&1 || true
  id -u grvpn-mtproto >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin -g grvpn-mtproto grvpn-mtproto >/dev/null 2>&1 || true
  chown root:grvpn-mtproto /etc/grvpn-mtproto /etc/grvpn-mtproto/config.py 2>/dev/null || true
  systemctl reset-failed autoscript-mtproto.service >/dev/null 2>&1 || true
  systemctl enable autoscript-mtproto.service >/dev/null 2>&1 || true
  restart_unit autoscript-mtproto
fi
systemctl restart ssh >/dev/null 2>&1 || systemctl restart sshd >/dev/null 2>&1 || true

log "rebuild complete — restarting agent"
if systemctl cat autoscript-node.service >/dev/null 2>&1; then
  systemctl enable autoscript-node.service >/dev/null 2>&1 || true
  restart_unit autoscript-node
else
  log "no autoscript-node service on this server — files updated only"
fi
log "update finished (release $(cat "$ROOT/VERSION" 2>/dev/null || echo unknown))"
if (( ${#RESTART_FAILED[@]} )); then
  log "FAILED to start: ${RESTART_FAILED[*]} — details above"
  exit 2
fi
exit 0
