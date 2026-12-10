#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Vortexa — nginx capacity tuning (worker_connections / worker_processes / fds)
#
# Why this exists
# ---------------
# The panel and every node keep a very large number of LONG-LIVED connections
# open through nginx:
#
#   * VPN transports (WS / xhttp) with `proxy_read_timeout 7d`
#   * upstream keepalive pools to Xray and to the panel (uvicorn)
#   * a node heartbeat every few seconds per node
#
# Every proxied request costs TWO connection slots in nginx (client side +
# upstream side). Debian/Ubuntu ship `events { worker_connections 768; }`, and
# the keepalive pools alone can pin more than 768 upstream sockets per worker,
# so nginx starts logging
#
#     768 worker_connections are not enough while connecting to upstream
#
# and *stops accepting/forwarding* — the panel then answers with an empty reply
# or times out even though uvicorn is perfectly healthy on 127.0.0.1.
#
# This script fixes the capacity side of that, safely and idempotently:
#   1. locates the REAL nginx.conf via `nginx -t` (never assumes a path)
#   2. sets worker_processes auto
#   3. sets worker_rlimit_nofile from the box's actual fd headroom
#   4. sets events { worker_connections <N>; multi_accept on; use epoll; }
#   5. raises LimitNOFILE for the nginx systemd unit
#   6. runs `nginx -t`; restores the backup on failure; reloads (not restarts)
#
# Usage: tune-nginx.sh [worker_connections]   (default 16384)
# ---------------------------------------------------------------------------
set -euo pipefail

WANT_CONN="${1:-${NGINX_WORKER_CONNECTIONS:-16384}}"
[[ "$WANT_CONN" =~ ^[0-9]+$ ]] || WANT_CONN=4096

log() { echo "tune-nginx: $*"; }

command -v nginx >/dev/null 2>&1 || { log "nginx not installed — nothing to do"; exit 0; }

# ── 1. locate the real config file ─────────────────────────────────────────
CONF="$(nginx -t 2>&1 | sed -n 's/.*configuration file \(.*\) test.*/\1/p' | head -n1)"
if [ -z "${CONF:-}" ] || [ ! -f "$CONF" ]; then
  CONF="$(nginx -V 2>&1 | tr ' ' '\n' | sed -n 's/^--conf-path=//p' | head -n1)"
fi
[ -n "${CONF:-}" ] && [ -f "$CONF" ] || { log "could not locate nginx.conf — skipping"; exit 0; }
log "config file: $CONF"

# ── 2. size the limits against the box ─────────────────────────────────────
# Each worker_connection can need one fd for the client and one for upstream,
# so worker_rlimit_nofile must be >= 2 * worker_connections (+ headroom).
HARD_NOFILE="$(ulimit -Hn 2>/dev/null || echo 65535)"
[[ "$HARD_NOFILE" =~ ^[0-9]+$ ]] || HARD_NOFILE=65535
WANT_NOFILE=$(( WANT_CONN * 2 + 1024 ))
if [ "$WANT_NOFILE" -gt "$HARD_NOFILE" ]; then WANT_NOFILE="$HARD_NOFILE"; fi
if [ "$WANT_NOFILE" -lt 8192 ]; then WANT_NOFILE=8192; fi

CPUS="$(nproc 2>/dev/null || echo 1)"
MEM_MB="$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 1024)"
log "resources: ${CPUS} cpu · ${MEM_MB} MB ram · hard nofile ${HARD_NOFILE}"
log "target: worker_connections=${WANT_CONN} worker_rlimit_nofile=${WANT_NOFILE}"

BACKUP="${CONF}.grvpn-bak.$(date +%s)"
cp -a "$CONF" "$BACKUP"

# ── 3. worker_processes / worker_rlimit_nofile (main context) ──────────────
if grep -qE '^[[:space:]]*worker_processes[[:space:]]' "$CONF"; then
  sed -i -E 's/^[[:space:]]*worker_processes[[:space:]]+[^;]+;/worker_processes auto;/' "$CONF"
else
  sed -i "1i worker_processes auto;" "$CONF"
fi

if grep -qE '^[[:space:]]*worker_rlimit_nofile[[:space:]]' "$CONF"; then
  sed -i -E "s/^[[:space:]]*worker_rlimit_nofile[[:space:]]+[^;]+;/worker_rlimit_nofile ${WANT_NOFILE};/" "$CONF"
else
  sed -i "/^worker_processes/a worker_rlimit_nofile ${WANT_NOFILE};" "$CONF"
fi

# ── 4. events { } — worker_connections + multi_accept + epoll ──────────────
# The events context cannot be included from conf.d (that is inside http), so
# the main file is edited in place with awk instead of appending an include.
if grep -qE '^[[:space:]]*events[[:space:]]*\{' "$CONF"; then
  awk -v conns="$WANT_CONN" '
    BEGIN { inev = 0; seen_conn = 0; seen_multi = 0; seen_use = 0 }
    {
      if (!inev && $0 ~ /^[[:space:]]*events[[:space:]]*\{/) { inev = 1; print; next }
      if (inev) {
        if ($0 ~ /^[[:space:]]*worker_connections[[:space:]]/) {
          print "    worker_connections " conns ";"; seen_conn = 1; next
        }
        if ($0 ~ /^[[:space:]]*multi_accept[[:space:]]/) {
          print "    multi_accept on;"; seen_multi = 1; next
        }
        if ($0 ~ /^[[:space:]]*use[[:space:]]/) { seen_use = 1 }
        if ($0 ~ /^[[:space:]]*\}/) {
          if (!seen_conn)  print "    worker_connections " conns ";"
          if (!seen_multi) print "    multi_accept on;"
          if (!seen_use)   print "    use epoll;"
          inev = 0; print; next
        }
      }
      print
    }
  ' "$CONF" >"${CONF}.grvpn-new" && mv "${CONF}.grvpn-new" "$CONF"
else
  printf '\nevents {\n    worker_connections %s;\n    multi_accept on;\n    use epoll;\n}\n' "$WANT_CONN" >>"$CONF"
fi

# ── 5. systemd fd ceiling for the nginx unit ───────────────────────────────
# worker_rlimit_nofile can only raise the soft limit up to the unit's hard
# limit; without this drop-in nginx silently keeps the (low) inherited ceiling.
if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  mkdir -p /etc/systemd/system/nginx.service.d
  cat >/etc/systemd/system/nginx.service.d/grvpn-limits.conf <<EOF
# Managed by Vortexa tune-nginx.sh — do not edit.
[Service]
LimitNOFILE=${WANT_NOFILE}
EOF
  systemctl daemon-reload 2>/dev/null || true
fi

# ── 6. validate BEFORE applying, roll back on failure ──────────────────────
if ! nginx -t 2>/tmp/grvpn-tune-nginx.log; then
  cat /tmp/grvpn-tune-nginx.log >&2
  cp -a "$BACKUP" "$CONF"
  log "nginx -t FAILED — configuration restored from $BACKUP"
  exit 1
fi
log "nginx -t OK"

if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet nginx; then
    # A reload keeps every established VPN connection alive; only the fd
    # ceiling change (LimitNOFILE) needs a restart, and only when it grew.
    CUR_LIMIT="$(systemctl show -p LimitNOFILE --value nginx 2>/dev/null || echo 0)"
    if [[ "$CUR_LIMIT" =~ ^[0-9]+$ ]] && [ "$CUR_LIMIT" -lt "$WANT_NOFILE" ]; then
      log "fd ceiling grew (${CUR_LIMIT} -> ${WANT_NOFILE}); restarting nginx once"
      systemctl restart nginx
    else
      systemctl reload nginx
      log "nginx reloaded"
    fi
  else
    systemctl start nginx || true
  fi
fi

# keep only the 3 most recent backups
ls -1t "${CONF}.grvpn-bak."* 2>/dev/null | tail -n +4 | xargs -r rm -f
log "done (worker_connections=${WANT_CONN})"
