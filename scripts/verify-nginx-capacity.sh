#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Vortexa — post-fix verification for the nginx connection-exhaustion issue.
#
# Run this ON THE PANEL VPS after `apply_settings.sh` (or tune-nginx.sh) has
# been applied. It only reads state — it never changes configuration.
#
#   bash /opt/autoscript/scripts/verify-nginx-capacity.sh [panel-domain]
# ---------------------------------------------------------------------------
set -uo pipefail

DOMAIN="${1:-${PANEL_DOMAIN:-}}"
PANEL_PORT="${PANEL_PORT:-37301}"
fail=0
ok()   { echo "  [ OK ] $*"; }
bad()  { echo "  [FAIL] $*"; fail=1; }
head_() { echo; echo "== $* =="; }

head_ "1. effective nginx capacity"
CONF="$(nginx -t 2>&1 | sed -n 's/.*configuration file \(.*\) test.*/\1/p' | head -n1)"
echo "  config: ${CONF:-unknown}"
CONN="$(grep -hEo 'worker_connections[[:space:]]+[0-9]+' "$CONF" 2>/dev/null | awk '{print $2}' | head -n1)"
echo "  worker_connections: ${CONN:-unset}  worker_processes: $(grep -hE '^[[:space:]]*worker_processes' "$CONF" 2>/dev/null | head -n1 | tr -d ' ;' | sed 's/worker_processes//')"
if [ -n "${CONN:-}" ] && [ "$CONN" -ge 4096 ]; then ok "worker_connections >= 4096"; else bad "worker_connections is ${CONN:-unset} (want >= 4096)"; fi
echo "  nginx unit LimitNOFILE: $(systemctl show -p LimitNOFILE --value nginx 2>/dev/null)"
WORKERS=$(pgrep -c -f 'nginx: worker' 2>/dev/null || echo 0)
echo "  running workers: $WORKERS  → theoretical capacity: $(( WORKERS * ${CONN:-0} )) connections"

head_ "2. nginx is listening on 80/443"
for p in 80 443; do
  if ss -ltnp 2>/dev/null | grep -qE ":$p .*nginx"; then ok "nginx listening on :$p"; else bad "nothing from nginx on :$p"; fi
done

head_ "3. uvicorn stays on loopback only"
if ss -ltn 2>/dev/null | grep -qE "127\.0\.0\.1:${PANEL_PORT}\b"; then ok "uvicorn on 127.0.0.1:${PANEL_PORT}"; else bad "no listener on 127.0.0.1:${PANEL_PORT}"; fi
if ss -ltn 2>/dev/null | grep -qE "(0\.0\.0\.0|\*|\[::\]):${PANEL_PORT}\b"; then bad "port ${PANEL_PORT} is exposed publicly!"; else ok "port ${PANEL_PORT} is not public"; fi

head_ "4. upstream answers directly"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PANEL_PORT}/" || echo 000)
[ "$code" != "000" ] && ok "uvicorn responds (HTTP $code)" || bad "uvicorn did not respond"

head_ "5. panel answers through HTTPS"
if [ -n "$DOMAIN" ]; then
  code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "https://${DOMAIN}/" || echo 000)
  [ "$code" != "000" ] && ok "https://${DOMAIN}/ → HTTP $code" || bad "https://${DOMAIN}/ returned nothing"
else
  echo "  (skipped — pass the panel domain as argument 1)"
fi

head_ "6. node heartbeat endpoint"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST \
       -H 'Content-Type: application/json' -d '{"nodeId":"verify-probe"}' \
       "http://127.0.0.1:${PANEL_PORT}/api/public/node-heartbeat" || echo 000)
case "$code" in
  200|401|403) ok "heartbeat route alive (HTTP $code; 401/403 = signature check working)" ;;
  *) bad "heartbeat route returned $code" ;;
esac
echo "  recent heartbeat status codes in access log:"
grep -h 'node-heartbeat' /var/log/nginx/*access*.log 2>/dev/null | tail -n 200 \
  | awk '{for(i=1;i<=NF;i++) if ($i ~ /^"(POST|GET)/) {print $(i+2); break}}' \
  | sort | uniq -c | sed 's/^/    /'

head_ "7. worker_connections errors since the change"
RECENT=$(find /var/log/nginx -name '*error*.log' -newermt '-10 minutes' 2>/dev/null | wc -l)
HITS=$(grep -h 'worker_connections are not enough' /var/log/nginx/*error*.log 2>/dev/null | tail -n 5)
if [ -z "$HITS" ]; then
  ok "no 'worker_connections are not enough' lines in the current logs"
else
  echo "  last occurrences (check the timestamps — they may predate the fix):"
  echo "$HITS" | sed 's/^/    /'
  echo "  → re-run this script after 10 minutes of live traffic; only NEW lines count."
fi
echo "  (log files touched in the last 10 min: $RECENT)"

head_ "8. current connection usage"
echo "  active nginx connections:"
curl -s --max-time 3 http://127.0.0.1/nginx_status 2>/dev/null | sed 's/^/    /' || true
echo "    established sockets owned by nginx: $(ss -tn state established 2>/dev/null | wc -l) total on box"
echo "    upstream sockets to :${PANEL_PORT}: $(ss -tn "dport = :${PANEL_PORT}" 2>/dev/null | tail -n +2 | wc -l)"

echo
[ "$fail" -eq 0 ] && echo "RESULT: all checks passed." || echo "RESULT: some checks FAILED (see above)."
exit "$fail"
