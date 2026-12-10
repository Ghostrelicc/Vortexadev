#!/usr/bin/env bash
set -euo pipefail
systemctl disable --now grvpn-zivpn.service 2>/dev/null || true
rm -f /etc/systemd/system/grvpn-zivpn.service /etc/grvpn/tunnels.zivpn.json
# Strip any UDP hop redirects we installed.
HOP_RANGE="${ZIVPN_HOP_RANGE:-6000:19999}"
for T in iptables ip6tables; do
  command -v "$T" >/dev/null 2>&1 || continue
  for P in 5667 6000 7300 8443; do
    while "$T" -t nat -C PREROUTING -p udp --dport "${HOP_RANGE}" -j REDIRECT --to-ports "$P" 2>/dev/null; do
      "$T" -t nat -D PREROUTING -p udp --dport "${HOP_RANGE}" -j REDIRECT --to-ports "$P" || break
    done
  done
done
if command -v nft >/dev/null 2>&1; then
  nft delete table inet grvpn >/dev/null 2>&1 || true
  rm -f /etc/nftables.d/grvpn.nft
fi
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
fi
systemctl daemon-reload || true
echo "ZIVPN removed"

