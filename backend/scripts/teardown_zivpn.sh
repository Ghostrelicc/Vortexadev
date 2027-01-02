#!/usr/bin/env bash
# Remove ZiVPN using the official zahidbd2/udp-zivpn uninstall script (via the
# shared node helper) and clear the panel's tunnel state.
set -euo pipefail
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
if [[ -n "$helper" ]]; then
  bash "$helper" uninstall || true
else
  systemctl disable --now zivpn.service zivpn_backfill.service grvpn-zivpn.service 2>/dev/null || true
  rm -rf /etc/zivpn /usr/local/bin/zivpn \
    /etc/systemd/system/zivpn.service /etc/systemd/system/zivpn_backfill.service \
    /etc/systemd/system/grvpn-zivpn.service
  systemctl daemon-reload 2>/dev/null || true
fi
rm -f /etc/grvpn/tunnels.zivpn.json
echo "ZIVPN removed"
