#!/usr/bin/env bash
# ============================================================================
# ZiVPN installer (panel local node path).
#
# Provisions ZiVPN with the OFFICIAL zahidbd2/udp-zivpn installer scripts via
# node/scripts/zivpn-official.sh (zi.sh for amd64, zi2.sh for arm64). The
# vendor script owns the binary, unit, certificate, buffers, NAT redirect and
# firewall rules; the panel keeps the password list (zivpn_users_sync.sh) and
# records the tunnel state the panel reads (/etc/grvpn/tunnels.zivpn.json).
# ============================================================================
set -euo pipefail
DOMAIN="${1:-}"
DOMAIN="${DOMAIN,,}"
umask 077
STATE_DIR="/etc/grvpn"
CONF_DIR="/etc/zivpn"
LOG="/var/log/grvpn/tunnels-zivpn.log"
mkdir -p "$STATE_DIR" "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1
echo "[$(date -Is)] setup_zivpn domain=${DOMAIN:-<self>}"

helper=""
for candidate in \
  "${ZIVPN_OFFICIAL_HELPER:-}" \
  "/opt/autoscript-node/scripts/zivpn-official.sh" \
  "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)/node/scripts/zivpn-official.sh" \
  "/opt/autoscript/node/scripts/zivpn-official.sh" \
  "/opt/autoscript-panel/node/scripts/zivpn-official.sh" \
  "/etc/autoscript/node/scripts/zivpn-official.sh"
do
  if [[ -n "$candidate" && -f "$candidate" ]]; then
    helper="$candidate"
    break
  fi
done
[[ -n "$helper" ]] || { echo "Missing scripts/zivpn-official.sh — update the panel/node first."; exit 3; }

bash "$helper" install || { echo "The official ZiVPN installer failed."; exit 4; }

LISTEN_PORT="$(python3 - "$CONF_DIR/config.json" <<'PY'
import json, sys
try:
    listen = json.load(open(sys.argv[1])).get("listen") or ""
    port = str(listen).rsplit(":", 1)[-1]
    assert port.isdigit() and 0 < int(port) <= 65535
    print(port)
except Exception:
    print(5667)
PY
)"
EXISTING_OBFS="zivpn"
if [[ -s "$STATE_DIR/tunnels.zivpn.json" ]]; then
  EO="$(python3 -c 'import json;print(json.load(open("/etc/grvpn/tunnels.zivpn.json")).get("obfs",""))' 2>/dev/null || true)"
  [[ -n "$EO" ]] && EXISTING_OBFS="$EO"
fi

# Verify the daemon actually bound its UDP port.
bound=0
for _ in $(seq 1 10); do
  if ss -Hlunp "sport = :$LISTEN_PORT" 2>/dev/null | grep -Fq '"zivpn"'; then bound=1; break; fi
  sleep 1
done
if [[ "$bound" != 1 ]]; then
  echo "ZiVPN failed to bind UDP :$LISTEN_PORT."
  exit 7
fi

SNI_VAL="${DOMAIN:-zivpn.local}"
python3 - "$STATE_DIR/tunnels.zivpn.json" "$LISTEN_PORT" "$EXISTING_OBFS" "$DOMAIN" "$SNI_VAL" <<'PY'
import json, pathlib, sys
path, port, obfs, domain, sni = sys.argv[1:]
pathlib.Path(path).write_text(json.dumps({
    "enabled": True, "port": int(port), "obfs": obfs,
    "domain": domain, "sni": sni, "authMode": "per-user",
    "hopRange": "6000-19999",
}, indent=2) + "\n")
PY
# The official installer received a disabled sentinel password; the previous
# panel-managed password list was restored by zivpn-official.sh and the panel
# reconciles accounts right after this script returns.
echo "ZIVPN ready on UDP :${LISTEN_PORT} (official installer, hop range 6000-19999)."
