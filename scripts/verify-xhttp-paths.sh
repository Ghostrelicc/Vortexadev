#!/usr/bin/env bash
#
# verify-xhttp-paths.sh - prove that every path the panel can hand a client is
# actually served by this box.
#
# The panel generates client profiles from a FIXED path table
# (src/lib/connection-profiles.ts). backend/nginx/panel.conf.tpl defines a
# matching location for each of those paths, so generator and template agree in
# the source tree. What drifts is the RENDERED config on a live box: stale after
# a domain/CDN change, an old rendering that predates a mode, TLS not listening
# for that hostname, or a CDN edge whose origin points at the wrong node. A
# client only discovers that when its handshake fails with e.g.
#
#     unexpected response version. Expecting 0 but actually 111
#
# ...which is an nginx/CDN HTML error page being fed to an xHTTP client. This
# script catches it at apply time instead of at connect time.
#
# Usage:
#   scripts/verify-xhttp-paths.sh [--host <domain>] [--strict] [--json]
#
#   --host    Host header to send. Defaults to the first concrete server_name
#             found in the rendered config.
#   --strict  exit non-zero when any path fails (default: warn only, so a
#             deploy is never blocked by a protocol that is not installed).
#   --json    machine-readable output (used by the node agent).
#
# Exit codes: 0 = all defined paths resolve (or non-strict), 1 = drift found.
set -uo pipefail

STRICT=0
JSON=0
HOSTS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOSTS+=("$2"); shift 2 ;;
    --strict) STRICT=1; shift ;;
    --json) JSON=1; shift ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) shift ;;
  esac
done

# The path table. Keep in sync with src/lib/connection-profiles.ts.
# Format: <path>|<transport>|<mode>|<protocol>
PATHS=(
  "/assets|ws||vmess"
  "/stream|ws||vless"
  "/media|ws||trojan"
  "/live|httpupgrade||vmess"
  "/events|httpupgrade||vless"
  "/channel|httpupgrade||trojan"
  "/upload|xhttp|stream-up|vmess"
  "/download|xhttp|stream-up|vless"
  "/content|xhttp|stream-up|trojan"
  "/video|xhttp|stream-one|vmess"
  "/playback|xhttp|stream-one|vless"
  "/manifest|xhttp|stream-one|trojan"
  "/telemetry|xhttp|packet-up|vmess"
  "/metrics|xhttp|packet-up|vless"
  "/collect|xhttp|packet-up|trojan"
  "/edge|xhttp|auto|vmess"
  "/gateway|xhttp|auto|vless"
  "/relay|xhttp|auto|trojan"
)

log() { [[ $JSON -eq 1 ]] || printf '%s\n' "$*"; }

command -v nginx >/dev/null 2>&1 || { log "verify-xhttp-paths: nginx not installed - skipped"; exit 0; }

CONF="$(nginx -T 2>/dev/null)"
if [[ -z "$CONF" ]]; then
  log "verify-xhttp-paths: could not dump nginx config (nginx -T failed) - skipped"
  exit 0
fi

if [[ ${#HOSTS[@]} -eq 0 ]]; then
  # A node installed next to the panel serves VPN paths under the NODE's own
  # VPN hostname, not the panel/RPC hostname. Auditing the panel host reported
  # phantom drift, so prefer what the node installer persisted.
  if [[ -r /etc/default/autoscript-node ]]; then
    # shellcheck disable=SC1091
    . /etc/default/autoscript-node 2>/dev/null || true
    for h in "${VPN_HOST:-}" "${VPN_DOMAIN:-}"; do
      [[ -z "$h" || "$h" == \** ]] && continue
      HOSTS+=("$h"); break
    done
  fi
fi
if [[ ${#HOSTS[@]} -eq 0 ]]; then
  while read -r h; do
    [[ -z "$h" || "$h" == "_" ]] && continue
    case "$h" in \**) continue ;; esac
    HOSTS+=("$h")
  done < <(printf '%s\n' "$CONF" | awk '/^[[:space:]]*server_name/ {for(i=2;i<=NF;i++){gsub(/;/,"",$i); print $i}}' | sort -u)
fi
[[ ${#HOSTS[@]} -eq 0 ]] && HOSTS=("localhost")


# Upstream name -> port, read out of the rendered config so the check follows
# whatever this box actually has, not what we assume it has.
upstream_port() {
  local name="$1"
  # Upstream blocks are commonly rendered on a SINGLE line
  #   upstream xray_vmess_xh { server 127.0.0.1:10011; keepalive 128; }
  # so the port has to be picked out of the whole block text, not out of a
  # line whose first field happens to be `server` (that matched the next
  # `server {` vhost and yielded a port of "{").
  printf '%s\n' "$CONF" | awk -v u="$name" '
    !inblk && $1=="upstream" && $2==u { inblk=1; rest=$0 }
    inblk {
      line = (rest != "" ? rest : $0); rest=""
      if (match(line, /server[[:space:]]+[^;]*:[0-9]+/)) {
        seg = substr(line, RSTART, RLENGTH)
        n = split(seg, a, ":")
        print a[n]; exit
      }
      if (index(line, "}") > 0) exit
    }
  '
}

listening() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | grep -qE "[:.]${port}[[:space:]]"
  else
    (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null
  fi
}

FAILS=0
RESULTS=()
HOST="${HOSTS[0]}"

for entry in "${PATHS[@]}"; do
  IFS='|' read -r path transport mode proto <<<"$entry"
  status="ok"; detail=""

  # 1. Is there a location block for this exact path at all?
  block="$(printf '%s\n' "$CONF" | grep -E "location (=|\^~) ${path}([[:space:]]|\{)" | head -n1)"
  if [[ -z "$block" ]]; then
    status="missing"; detail="no nginx location for ${path} (stale rendered config)"
  else
    # 2. Where does it proxy, and is that upstream alive?
    target="$(printf '%s\n' "$CONF" \
      | grep -A6 -E "location (=|\^~) ${path}([[:space:]]|\{)" \
      | grep -m1 -oE 'proxy_pass http://[^;]+' | sed 's|proxy_pass http://||')"
    port=""
    case "$target" in
      127.0.0.1:*) port="${target##*:}" ;;
      *) port="$(upstream_port "$target")" ;;
    esac
    if [[ -z "$port" ]]; then
      status="unmapped"; detail="location exists but no resolvable upstream"
    elif ! listening "$port"; then
      status="down"; detail="upstream 127.0.0.1:${port} is not listening (xray inbound missing?)"
    else
      # 3. Live request. A path that reaches xray never answers with an nginx or
      #    CDN HTML error page - that page is exactly what breaks the client.
      #    ws / httpupgrade inbounds only answer an UPGRADE request: probing
      #    them with a plain GET made xray reply with its own error page, which
      #    this check used to report as CDN fallthrough. Send the handshake.
      hdr=(-H "Host: ${HOST}")
      case "$transport" in
        ws|httpupgrade)
          hdr+=(-H "Connection: Upgrade" -H "Upgrade: websocket"
                -H "Sec-WebSocket-Version: 13"
                -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==") ;;
      esac
      body="$(curl -sS --max-time 5 "${hdr[@]}" "http://127.0.0.1${path}" 2>/dev/null | head -c 400)"
      code="$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "${hdr[@]}" "http://127.0.0.1${path}" 2>/dev/null)"
      if [[ "$code" == "000" && "$transport" == "xhttp" ]]; then
        status="unreachable"; detail="no HTTP response on :80 for Host ${HOST}"
      elif printf '%s' "$body" | grep -qiE '<html|nginx/|cloudflare|error code'; then
        status="fallthrough"; detail="served an HTML error page (falls through to the default location / CDN)"
      fi
    fi

  fi

  [[ "$status" == "ok" ]] || FAILS=$((FAILS + 1))
  RESULTS+=("{\"path\":\"${path}\",\"transport\":\"${transport}\",\"mode\":\"${mode}\",\"protocol\":\"${proto}\",\"status\":\"${status}\",\"detail\":\"${detail}\"}")
  if [[ "$status" == "ok" ]]; then
    log "  ok         ${path}  (${transport}${mode:+/$mode}, ${proto})"
  else
    log "  ${status}  ${path}  (${transport}${mode:+/$mode}, ${proto}) - ${detail}"
  fi
done

if [[ $JSON -eq 1 ]]; then
  printf '{"ok":%s,"host":"%s","failed":%d,"paths":[%s]}\n' \
    "$([[ $FAILS -eq 0 ]] && echo true || echo false)" "$HOST" "$FAILS" \
    "$(IFS=,; echo "${RESULTS[*]}")"
elif [[ $FAILS -eq 0 ]]; then
  log "verify-xhttp-paths: all ${#PATHS[@]} defined paths resolve for ${HOST}."
else
  log "verify-xhttp-paths: ${FAILS}/${#PATHS[@]} paths did NOT resolve for ${HOST}."
  log "  Re-render this node's config (Nodes -> Resync config) and re-run."
fi

if [[ $FAILS -gt 0 && $STRICT -eq 1 ]]; then exit 1; fi
exit 0
