#!/usr/bin/env bash
# ============================================================================
# grvpn — one-shot cleanup that removes the retired SSH-UDP (badvpn-udpgw)
# and SlowDNS (dnstt-server) tunnels from a server. Runs idempotently.
# ============================================================================
set -u

for svc in grvpn-udpgw.service grvpn-slowdns.service; do
  systemctl disable --now "$svc" 2>/dev/null || true
  rm -f "/etc/systemd/system/${svc}"
done
systemctl daemon-reload 2>/dev/null || true

rm -f /usr/local/bin/badvpn-udpgw /usr/local/bin/dnstt-server
rm -rf /etc/slowdns
rm -f /etc/grvpn/tunnels.slowdns.json /etc/grvpn/tunnels.ssh_udp.json
rm -f /etc/ssh/sshd_config.d/99-grvpn-udp.conf

# Reload sshd so the drop-in removal takes effect (best-effort).
if command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
fi

# Strip DNS/UDP-53 REDIRECT rule left over from SlowDNS.
if command -v iptables >/dev/null 2>&1; then
  while iptables -t nat -C PREROUTING -p udp --dport 53 -j REDIRECT --to-ports 5300 2>/dev/null; do
    iptables -t nat -D PREROUTING -p udp --dport 53 -j REDIRECT --to-ports 5300 || break
  done
fi

# Strip UDPGW ACCEPT rules if any were ever added.
UDPGW_PORT="${UDPGW_PORT:-7300}"
for T in iptables ip6tables; do
  command -v "$T" >/dev/null 2>&1 || continue
  for proto in udp tcp; do
    while "$T" -C INPUT -p "$proto" --dport "$UDPGW_PORT" -j ACCEPT 2>/dev/null; do
      "$T" -D INPUT -p "$proto" --dport "$UDPGW_PORT" -j ACCEPT || break
    done
  done
done
if command -v ufw >/dev/null 2>&1; then
  ufw delete allow "${UDPGW_PORT}/udp" >/dev/null 2>&1 || true
  ufw delete allow "${UDPGW_PORT}/tcp" >/dev/null 2>&1 || true
fi
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
fi

echo "legacy tunnels (badvpn-udpgw, dnstt-server) purged"
