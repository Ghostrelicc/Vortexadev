#!/usr/bin/env bash
# GRVPN Vortexa — panel reachability check + self-heal.
#
#   bash panel-health.sh [--repair]
#
# Diagnoses (and with --repair, fixes) the states that make the panel URL fail
# with ERR_CONNECTION_CLOSED / ERR_EMPTY_RESPONSE after an install-uninstall-
# reinstall cycle on the same server:
#
#   1. nginx is down (bad config left behind by a half-finished node install)
#   2. :443 is held by xray/stunnel/a stale process instead of nginx — the TCP
#      connect succeeds and the socket is then closed with no TLS response
#   3. the panel certificate files are missing, empty or unreadable by the
#      nginx worker — variable-based ssl_certificate fails lazily at handshake
#      time, so nginx -t passes and the browser still gets a closed connection
#   4. a separately configured direct panel hostname is missing its dedicated
#      panel-web vhost. The normal single-host setup is served by the primary
#      autoscript-panel vhost and intentionally has no second vhost.
#   5. the panel backend (autoscript-web / agent) is not listening
#   6. nginx or the installed web bundle is stale and returns 404 at /dash/
#
# Exit code 0 = panel reachable over local TLS. Non-zero = still broken.
set -uo pipefail

REPAIR=0
[ "${1:-}" = "--repair" ] && REPAIR=1

RED=$'\e[31m'; GRN=$'\e[32m'; YLW=$'\e[33m'; BLU=$'\e[36m'; RST=$'\e[0m'
say()  { printf '%s\n' "${BLU}==>${RST} $*"; }
ok()   { printf '%s\n' "${GRN}[ok]${RST} $*"; }
warn() { printf '%s\n' "${YLW}[warn]${RST} $*"; }
bad()  { printf '%s\n' "${RED}[fail]${RST} $*"; }

CONF_DIR=/etc/autoscript
CERT_DIR="$CONF_DIR/certs"
[ -r "$CONF_DIR/agent.env" ] && . "$CONF_DIR/agent.env" 2>/dev/null || true
DOMAIN="${PANEL_DOMAIN:-}"
PORT="${PANEL_PORT:-}"
# The panel is two processes: nginx -> agent (PANEL_PORT) -> web SSR
# (WEB_INTERNAL_PORT). A 502 at /dash/ almost always means one of THOSE two is
# down, so both have to be probed and repaired — restarting autoscript-web
# alone can never fix a dead agent.
WEB_PORT="${WEB_INTERNAL_PORT:-}"
# nginx mounts the browser panel only at /dash/; PANEL_PATH is not routed.
PATH_SLUG="dash"
PROBLEMS=0

probe_panel() {
  [ -n "$DOMAIN" ] || { printf '000'; return; }
  curl -sk -o /dev/null -w '%{http_code}' --max-time 15 \
    --resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}/${PATH_SLUG}/" 2>/dev/null || true
}

probe_backend() {
  [ -n "$PORT" ] || { printf '000'; return; }
  curl -s -o /dev/null -w '%{http_code}' --max-time 15 \
    -H "Host: ${DOMAIN:-localhost}" "http://127.0.0.1:${PORT}/" 2>/dev/null || true
}

probe_web() {
  [ -n "$WEB_PORT" ] || { printf '000'; return; }
  curl -s -o /dev/null -w '%{http_code}' --max-time 15 \
    -H "Host: ${DOMAIN:-localhost}" "http://127.0.0.1:${WEB_PORT}/" 2>/dev/null || true
}

bundle_present() {
  [ -s /opt/autoscript/.output/server/index.mjs ] || [ -s /opt/autoscript/dist/server/index.mjs ]
}

# Wait for the panel to answer after a restart. The SSR bundle needs several
# seconds to boot; the old fixed `sleep 3` declared failure while the service
# was still starting, which is how a healthy install reported 502.
wait_for_panel() {
  local deadline=$(( SECONDS + ${1:-60} )) c=""
  while [ "$SECONDS" -lt "$deadline" ]; do
    c="$(probe_panel)"
    case "$c" in 200|301|302|401|403) printf '%s' "$c"; return 0 ;; esac
    sleep 2
  done
  printf '%s' "${c:-000}"
  return 1
}


# 1 ── nginx process ---------------------------------------------------------
if ! nginx -t >/dev/null 2>&1; then
  bad "nginx configuration is invalid:"
  nginx -t 2>&1 | sed 's/^/      /'
  PROBLEMS=$((PROBLEMS+1))
  if [ "$REPAIR" = "1" ]; then
    # A half-installed node vhost is the usual offender on a panel+node box.
    if [ -f /etc/nginx/conf.d/grvpn-node.conf ] && ! nginx -t >/dev/null 2>&1; then
      mv /etc/nginx/conf.d/grvpn-node.conf /etc/nginx/conf.d/grvpn-node.conf.disabled
      warn "disabled /etc/nginx/conf.d/grvpn-node.conf (kept as .disabled)"
    fi
    nginx -t >/dev/null 2>&1 && ok "nginx config valid after repair"
  fi
fi

if ! systemctl is-active --quiet nginx; then
  bad "nginx is not running"
  PROBLEMS=$((PROBLEMS+1))
  [ "$REPAIR" = "1" ] && systemctl restart nginx >/dev/null 2>&1 || true
fi

# 2 ── who owns :443 ---------------------------------------------------------
holder="$(ss -H -ltnp 'sport = :443' 2>/dev/null | head -1)"
if [ -z "$holder" ]; then
  bad "nothing is listening on :443"
  PROBLEMS=$((PROBLEMS+1))
  [ "$REPAIR" = "1" ] && systemctl restart nginx >/dev/null 2>&1 || true
elif ! printf '%s' "$holder" | grep -q 'nginx'; then
  bad ":443 is held by a non-nginx process — this is what closes the connection"
  printf '      %s\n' "$holder"
  PROBLEMS=$((PROBLEMS+1))
  if [ "$REPAIR" = "1" ]; then
    for pid in $(printf '%s' "$holder" | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u); do
      cmd="$(tr '\0' ' ' </proc/"$pid"/cmdline 2>/dev/null)"
      case "$cmd" in
        *xray*|*stunnel*|*zivpn*|*autoscript*)
          kill -9 "$pid" >/dev/null 2>&1 || true
          warn "killed stale :443 listener (pid $pid)" ;;
        *) warn "leaving unknown :443 listener alone: $cmd" ;;
      esac
    done
    systemctl restart nginx >/dev/null 2>&1 || true
  fi
fi

# 3 ── certificate material --------------------------------------------------
cert_ok=1
for f in "$CERT_DIR/fullchain.pem" "$CERT_DIR/privkey.pem"; do
  if [ ! -s "$f" ] || ! head -c 64 "$f" 2>/dev/null | grep -q -- '-----BEGIN'; then
    bad "certificate file missing or not a PEM: $f"
    cert_ok=0
  fi
done
if [ "$cert_ok" = "1" ] && id www-data >/dev/null 2>&1; then
  if ! su -s /bin/sh www-data -c "test -r $CERT_DIR/privkey.pem" 2>/dev/null; then
    bad "nginx worker (www-data) cannot read $CERT_DIR/privkey.pem"
    cert_ok=0
    if [ "$REPAIR" = "1" ]; then
      chgrp -R www-data "$CERT_DIR" 2>/dev/null || true
      chmod 755 "$CERT_DIR" 2>/dev/null || true
      chmod 644 "$CERT_DIR"/fullchain.pem 2>/dev/null || true
      chmod 640 "$CERT_DIR"/privkey.pem 2>/dev/null || true
      su -s /bin/sh www-data -c "test -r $CERT_DIR/privkey.pem" 2>/dev/null && { cert_ok=1; ok "fixed certificate permissions"; }
    fi
  fi
fi
if [ "$cert_ok" != "1" ]; then
  PROBLEMS=$((PROBLEMS+1))
  if [ "$REPAIR" = "1" ]; then
    mkdir -p "$CERT_DIR"
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=${DOMAIN:-localhost}" \
      -keyout "$CERT_DIR/privkey.pem" -out "$CERT_DIR/fullchain.pem" >/dev/null 2>&1 || true
    chgrp -R www-data "$CERT_DIR" 2>/dev/null || true
    chmod 755 "$CERT_DIR"; chmod 644 "$CERT_DIR/fullchain.pem"; chmod 640 "$CERT_DIR/privkey.pem"
    warn "installed a temporary self-signed certificate so the panel answers; re-issue with: reignovax set-domain"
    systemctl reload-or-restart nginx >/dev/null 2>&1 || true
  fi
fi

# 4 ── panel-web vhost -------------------------------------------------------
# apply_settings.sh intentionally omits this second vhost when directDomain is
# the same as panel.domain: autoscript-panel.conf already owns that hostname and
# contains /dash + /api. Only require panel-web for a genuinely distinct host.
DB="${DB_PATH:-$CONF_DIR/db.sqlite}"
DIRECT_DOMAIN=""
if command -v sqlite3 >/dev/null 2>&1 && [ -r "$DB" ]; then
  DIRECT_DOMAIN="$(sqlite3 "$DB" "SELECT value FROM settings WHERE key='panel.directDomain'" 2>/dev/null || true)"
fi
if [ -n "$DIRECT_DOMAIN" ] && [ "$DIRECT_DOMAIN" != "$DOMAIN" ] && \
   [ ! -e /etc/nginx/sites-enabled/autoscript-panel-web.conf ]; then
  bad "panel-web vhost is not enabled — the panel hostname would fall through to the VPN bridge"
  PROBLEMS=$((PROBLEMS+1))
  if [ "$REPAIR" = "1" ] && [ -f /opt/autoscript/backend/scripts/apply_settings.sh ]; then
    bash /opt/autoscript/backend/scripts/apply_settings.sh >/dev/null 2>&1 || true
    [ -e /etc/nginx/sites-enabled/autoscript-panel-web.conf ] && ok "panel-web vhost re-rendered"
  fi
fi

# 5 ── backend listeners -----------------------------------------------------
for _spec in "agent:${PORT}:autoscript-agent" "web:${WEB_PORT}:autoscript-web"; do
  _name="${_spec%%:*}"; _rest="${_spec#*:}"; _p="${_rest%%:*}"; _unit="${_rest#*:}"
  [ -n "$_p" ] || continue
  # During a fresh install these services are still booting when the check
  # runs. Give them a real grace window before calling the panel offline —
  # the old instant probe reported "not listening" for a panel that came up
  # a few seconds later.
  _up=0
  for _ in $(seq 1 45); do
    if ss -H -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${_p}$"; then _up=1; break; fi
    sleep 1
  done
  if [ "$_up" != "1" ]; then
    bad "panel ${_name} is not listening on 127.0.0.1:${_p}"
    PROBLEMS=$((PROBLEMS+1))
    if [ "$REPAIR" = "1" ]; then
      # The web SSR service exits immediately when no bundle is on disk, so a
      # restart loop is pointless until the bundle exists — build it first.
      if [ "$_name" = "web" ] && ! bundle_present && [ -f /opt/autoscript/frontend/install.sh ]; then
        say "no panel bundle on disk; building it"
        bash /opt/autoscript/frontend/install.sh --build-only || \
          warn "panel build failed — inspect the output above"
      fi
      systemctl restart "$_unit" >/dev/null 2>&1 || true
      for _ in $(seq 1 30); do
        ss -H -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${_p}$" && break
        sleep 1
      done
      ss -H -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${_p}$" || \
        journalctl -u "$_unit" -n 20 --no-pager 2>/dev/null | sed 's/^/      /'
    fi
  fi
done

# 6 ── end-to-end probe ------------------------------------------------------
code=""
if [ -n "$DOMAIN" ]; then
  # Same reasoning as step 5: wait for the SSR bundle to finish booting
  # instead of judging the panel on a single immediate request.
  code="$(wait_for_panel 90 || true)"
fi
if [ "$code" = "000" ] || [ -z "$code" ]; then
  bad "https://${DOMAIN:-<domain>}/${PATH_SLUG}/ did not answer locally (this is the ERR_CONNECTION_CLOSED the browser reports)"
  PROBLEMS=$((PROBLEMS+1))
elif [ "$code" -ge 400 ] 2>/dev/null && [ "$code" != "401" ] && [ "$code" != "403" ]; then
  # A 404/5xx here is NOT healthy: the vhost answered but the panel bundle
  # behind it did not serve the app shell (usually a missing/stale build in
  # /opt/autoscript/.output, or the web service pointing at the wrong port).
  bad "https://${DOMAIN}/${PATH_SLUG}/ answered with HTTP ${code} — the panel UI is not being served"
  bundle_present || \
    warn "no built panel bundle found (/opt/autoscript/.output/server/index.mjs) — run: reignovax update"
  PROBLEMS=$((PROBLEMS+1))
  if [ "$REPAIR" = "1" ]; then
    # A 404 can originate at either layer. First regenerate the managed nginx
    # vhosts; restarting only autoscript-web cannot repair a stale /dash rule.
    if [ -f /opt/autoscript/backend/scripts/apply_settings.sh ]; then
      say "re-rendering panel routing"
      bash /opt/autoscript/backend/scripts/apply_settings.sh >/dev/null 2>&1 || \
        warn "could not re-render nginx routing (run apply_settings.sh manually for details)"
    fi
    # 502/503/504 means an upstream hop is dead — either nginx cannot reach the
    # agent, or the agent cannot reach the SSR server. Restart BOTH, then give
    # them time to boot instead of judging the result after 3 seconds.
    systemctl restart autoscript-agent >/dev/null 2>&1 || true
    systemctl restart autoscript-web >/dev/null 2>&1 || true
    code="$(wait_for_panel 60 || true)"

    # If routing is current but the app itself still fails, the running bundle
    # is missing, partial, or predates the current routes. Rebuild through the
    # frontend installer's single canonical build path.
    backend_code="$(probe_backend)"
    web_code="$(probe_web)"
    if { [ "$code" = "404" ] || [ "$backend_code" = "404" ] || [ "$web_code" = "404" ] || \
         [ "$code" = "502" ] || [ "$code" = "503" ] || [ "$code" = "504" ] || \
         ! bundle_present; } && [ -f /opt/autoscript/frontend/install.sh ]; then
      say "panel app still answers HTTP ${code:-000}; rebuilding the web bundle"
      if bash /opt/autoscript/frontend/install.sh --build-only; then
        systemctl restart autoscript-web >/dev/null 2>&1 || true
        code="$(wait_for_panel 60 || true)"
      else
        warn "panel rebuild failed — inspect /var/log/autoscript-web-build.log"
      fi
    fi

    case "$code" in
      200|301|302|401|403) ;;
      *)
        journalctl -u autoscript-web -n 25 --no-pager 2>/dev/null | sed 's/^/      /'
        journalctl -u autoscript-agent -n 15 --no-pager 2>/dev/null | sed 's/^/      /'
        ;;
    esac


    if [ "$code" = "200" ] || [ "$code" = "301" ] || [ "$code" = "302" ] || \
       [ "$code" = "401" ] || [ "$code" = "403" ]; then
      ok "panel now answers with HTTP ${code}"
      PROBLEMS=$((PROBLEMS-1))
    else
      warn "panel still answers with HTTP ${code:-000}; inspect: journalctl -u autoscript-web -n 80 --no-pager"
    fi
  fi
else
  ok "https://${DOMAIN}/${PATH_SLUG}/ answered locally with HTTP ${code}"
fi

if [ "$PROBLEMS" -eq 0 ]; then
  ok "Panel health check passed."
  exit 0
fi

# Final word belongs to the live panel, not to the running problem tally.
# Everything above may have been a transient boot-order condition that has
# since been repaired (nginx bounced, backend still binding). Judging by the
# counter alone is what made a panel that answers HTTP 200 be reported as
# broken at the end of a perfectly good install.
say "re-checking the live panel before deciding"
final_code="$(wait_for_panel 60 || true)"
case "$final_code" in
  200|301|302|401|403)
    ok "Panel health check passed (panel answers HTTP ${final_code}; ${PROBLEMS} transient issue(s) were repaired during boot)."
    exit 0
    ;;
esac

if [ "$REPAIR" = "1" ]; then
  warn "${PROBLEMS} problem(s) found and repair attempted — re-run 'reignovax doctor' to confirm."
else
  warn "${PROBLEMS} problem(s) found. Run 'reignovax doctor --repair' (or bash $0 --repair) to fix them."
fi
exit 1

