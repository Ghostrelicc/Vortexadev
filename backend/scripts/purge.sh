#!/usr/bin/env bash
# GRVPN Vortexa — full-state purge.
#
# One place that knows how to remove EVERY artefact this project can create on
# a box: panel, node agent, nginx vhosts/snippets, certificates, xray, stunnel,
# zivpn, systemd units, firewall rules, cron jobs, logs and data directories.
#
#   bash purge.sh              purge everything (no prompt — callers confirm)
#   KEEP_ACME=1 bash purge.sh  keep ~/.acme.sh certificates (avoids LE rate limits)
#   KEEP_DB=1   bash purge.sh  keep /etc/autoscript/db.sqlite + panel-state.json
#                              (+ uploads/ and the install-id UUID)
#   KEEP_ENV=1  bash purge.sh  (with KEEP_DB=1) also keep agent.env, so paired
#                              nodes keep working — used by "Keep old data"
#
# Used by:
#   * backend/uninstall.sh          (operator-initiated removal)
#   * backend/install.sh --fresh    (reinstall on a dirty box)
#
# Everything here is best-effort and idempotent: running it twice, or on a box
# that never had the panel, must succeed and change nothing.
set -uo pipefail

P_YLW=$'\e[33m'; P_BLU=$'\e[36m'; P_RST=$'\e[0m'
p_say()  { printf '%s\n' "${P_BLU}==>${P_RST} $*"; }
p_warn() { printf '%s\n' "${P_YLW}[warn]${P_RST} $*"; }

KEEP_ACME="${KEEP_ACME:-0}"
KEEP_DB="${KEEP_DB:-0}"
KEEP_ENV="${KEEP_ENV:-0}"

CONF_DIR=/etc/autoscript

# Remember the domains we served so the acme + cert cleanup can be precise.
PURGE_DOMAINS=()
if [ -r "$CONF_DIR/agent.env" ]; then
  # shellcheck disable=SC1091
  . "$CONF_DIR/agent.env" 2>/dev/null || true
  for d in "${PANEL_DOMAIN:-}" "${VPN_DOMAIN:-}" "${SUB_DOMAIN:-}" "${DIRECT_DOMAIN:-}"; do
    [ -n "$d" ] && PURGE_DOMAINS+=("$d")
  done
fi
if [ -r /etc/default/autoscript-node ]; then
  # shellcheck disable=SC1091
  . /etc/default/autoscript-node 2>/dev/null || true
  for d in "${PANEL_DOMAIN:-}" "${VPN_DOMAIN:-}" "${NODE_DOMAIN:-}"; do
    [ -n "$d" ] && PURGE_DOMAINS+=("$d")
  done
fi

# ---------------------------------------------------------------- services --
p_say "Stopping and removing services"
UNITS="
autoscript-agent autoscript-web autoscript-worker autoscript-bot
autoscript-ssh-ws autoscript-stunnel
autoscript-ip-limit.service autoscript-ip-limit.timer
autoscript-node autoscript-node-agent autoscript-node-ssh-ws
autoscript-node-stunnel autoscript-node-logclean.service
autoscript-node-logclean.timer autoscript-node-shaper
xray zivpn
"
for svc in $UNITS; do
  systemctl disable --now "$svc" >/dev/null 2>&1 || true
  systemctl reset-failed "$svc" >/dev/null 2>&1 || true
done

rm -f /etc/systemd/system/autoscript-*.service \
      /etc/systemd/system/autoscript-*.timer \
      /etc/systemd/system/xray.service \
      /etc/systemd/system/zivpn.service \
      /etc/systemd/system/multi-user.target.wants/autoscript-* 2>/dev/null || true
rm -rf /etc/systemd/system/autoscript-*.service.d 2>/dev/null || true
rm -f /etc/systemd/system.conf.d/99-autoscript-limits.conf 2>/dev/null || true
systemctl daemon-reload >/dev/null 2>&1 || true

# Anything still holding a panel/node port after unit removal (a stray
# uvicorn/node/xray/stunnel left by an aborted install) is killed here.
# Without this, the next install renders a perfectly valid nginx config that
# can never bind :443 — the browser then connects and gets the socket closed
# with no response (ERR_CONNECTION_CLOSED), which looks exactly like a TLS bug.
p_say "Releasing ports held by leftover processes"
for pat in '/opt/autoscript' '/opt/autoscript-node' 'autoscript-web' 'web-server.mjs' 'worker.mjs' 'ssh-ws' 'zivpn'; do
  pkill -f "$pat" >/dev/null 2>&1 || true
done
if command -v ss >/dev/null 2>&1; then
  for port in 80 443 2053 2083 2087 2096 8443 8080 8880 2052 2082 2086 2095 10000; do
    pids="$(ss -H -ltnp "sport = :$port" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u)"
    for pid in $pids; do
      exe="$(readlink -f "/proc/$pid/exe" 2>/dev/null || echo '')"
      case "$exe" in
        *nginx*) continue ;;                       # nginx is cleaned separately
        *xray*|*stunnel*|*node*|*python*|*uvicorn*) : ;;
        *) continue ;;
      esac
      cmd="$(tr '\0' ' ' </proc/$pid/cmdline 2>/dev/null)"
      case "$cmd" in
        *autoscript*|*xray*|*zivpn*|*stunnel*) kill -9 "$pid" >/dev/null 2>&1 || true ;;
      esac
    done
  done
fi

# ------------------------------------------------------------------- nginx --
p_say "Removing nginx vhosts, snippets and caches"
rm -f /etc/nginx/sites-enabled/autoscript-panel.conf \
      /etc/nginx/sites-available/autoscript-panel.conf \
      /etc/nginx/sites-enabled/autoscript-panel-web.conf \
      /etc/nginx/sites-available/autoscript-panel-web.conf \
      /etc/nginx/conf.d/grvpn-node.conf \
      /etc/nginx/conf.d/grvpn-realip.conf \
      /etc/nginx/conf.d/grvpn-upgrade-map.conf \
      /etc/nginx/snippets/grvpn-ws.conf \
      /etc/nginx/snippets/grvpn-xh.conf 2>/dev/null || true
rm -rf /var/cache/nginx/grvpn-panel 2>/dev/null || true
rm -f /var/log/nginx/autoscript-*.log /var/log/nginx/grvpn-node.*.log 2>/dev/null || true

# Restore the distro default vhost if we removed it and nothing else is left,
# so nginx keeps a valid config and stays startable for the next install.
if [ -d /etc/nginx/sites-enabled ] && [ -z "$(ls -A /etc/nginx/sites-enabled 2>/dev/null)" ] \
   && [ -f /etc/nginx/sites-available/default ]; then
  ln -sf /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
fi
if command -v nginx >/dev/null 2>&1; then
  if nginx -t >/dev/null 2>&1; then
    systemctl reload-or-restart nginx >/dev/null 2>&1 || true
  else
    p_warn "nginx config still invalid after cleanup — leaving nginx stopped"
    systemctl stop nginx >/dev/null 2>&1 || true
  fi
fi

# ----------------------------------------------------------- certificates ---
if [ "$KEEP_ACME" != "1" ]; then
  p_say "Removing ACME certificates"
  ACME="$HOME/.acme.sh/acme.sh"
  if [ -x "$ACME" ]; then
    for d in "${PURGE_DOMAINS[@]:-}"; do
      [ -n "$d" ] || continue
      "$ACME" --remove -d "$d" --ecc >/dev/null 2>&1 || true
      "$ACME" --remove -d "$d"       >/dev/null 2>&1 || true
    done
  fi
  # Certificate material only — never the acme.sh account (re-registering on
  # every reinstall is what gets a server rate-limited by Let's Encrypt).
  for d in "${PURGE_DOMAINS[@]:-}"; do
    [ -n "$d" ] || continue
    rm -rf "$HOME/.acme.sh/${d}_ecc" "$HOME/.acme.sh/${d}" 2>/dev/null || true
  done
else
  p_say "Keeping ACME certificates (KEEP_ACME=1)"
fi

# ------------------------------------------------------------------- files --
p_say "Removing binaries, data and configuration"
rm -f /usr/local/bin/reignovax /usr/local/bin/vortexa /usr/local/bin/autoscript \
      /usr/local/bin/autoscript-node-update 2>/dev/null || true
rm -rf /usr/local/bin/xray /usr/local/etc/xray /var/log/xray 2>/dev/null || true
rm -rf /opt/autoscript /opt/autoscript-node /var/lib/autoscript-node \
       /etc/zivpn /var/log/autoscript 2>/dev/null || true
rm -f /etc/default/autoscript-node 2>/dev/null || true
rm -rf /etc/stunnel/autoscript.conf /etc/stunnel/grvpn.conf 2>/dev/null || true

if [ "$KEEP_DB" = "1" ]; then
  p_say "Keeping panel database (KEEP_DB=1)"
  TMP_KEEP="$(mktemp -d)"
  KEEP_FILES="db.sqlite db.sqlite-wal db.sqlite-shm panel-state.json panel-credentials.txt install-id"
  [ "$KEEP_ENV" = "1" ] && KEEP_FILES="$KEEP_FILES agent.env"
  for f in $KEEP_FILES; do
    [ -f "$CONF_DIR/$f" ] && cp -a "$CONF_DIR/$f" "$TMP_KEEP/" 2>/dev/null || true
  done
  [ -d "$CONF_DIR/uploads" ] && cp -a "$CONF_DIR/uploads" "$TMP_KEEP/" 2>/dev/null || true
  rm -rf "$CONF_DIR"
  mkdir -p "$CONF_DIR"
  cp -a "$TMP_KEEP/." "$CONF_DIR/" 2>/dev/null || true
  rm -rf "$TMP_KEEP"
else
  rm -rf "$CONF_DIR" /var/lib/autoscript 2>/dev/null || true
fi

# ------------------------------------------------------------------ extras --
p_say "Removing fail2ban jail, cron entries and firewall rules"
rm -f /etc/fail2ban/jail.d/autoscript.conf /etc/fail2ban/filter.d/autoscript-panel.conf 2>/dev/null || true
systemctl restart fail2ban >/dev/null 2>&1 || true

crontab -l 2>/dev/null | grep -v -e autoscript -e grvpn -e vortexa | crontab - 2>/dev/null || true
rm -f /etc/cron.d/autoscript* /etc/cron.d/grvpn* 2>/dev/null || true

if command -v ufw >/dev/null 2>&1; then
  ufw status numbered 2>/dev/null | grep -Ei 'vortexa|autoscript|grvpn' | grep -oE '^\[[ 0-9]+\]' \
    | tr -d '[] ' | sort -rn | while read -r n; do [ -n "$n" ] && yes | ufw delete "$n" >/dev/null 2>&1 || true; done
fi
iptables-save 2>/dev/null | grep -v -e autoscript -e grvpn | iptables-restore 2>/dev/null || true

# Only tear down htb roots that this project created.
tc qdisc show 2>/dev/null | awk '/qdisc htb 1:/ {
  dev=""; for (i=1;i<=NF;i++) if ($i=="dev") { dev=$(i+1); break }
  print dev"\t"$0
}' | while IFS=$'\t' read -r dev line; do
  [ -n "$dev" ] || continue
  if echo "$line" | grep -q 'htb 1: root' && {
    { echo "$line" | grep -qE 'default (0x)?(fff0|9999)( |$)' && echo "$line" | grep -qE 'r2q 1000( |$)'; } ||
    { echo "$line" | grep -qE 'default (0x)?999( |$)' && echo "$line" | grep -qE 'r2q 10( |$)'; }
  }; then
    tc qdisc del dev "$dev" root >/dev/null 2>&1 || true
  fi
done

p_say "Purge complete."
