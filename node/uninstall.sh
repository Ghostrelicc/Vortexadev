#!/usr/bin/env bash
# GRVPN node uninstaller.
#
# Removes the agent and (optionally) the VPN stack this installer put on the
# box, so the VPS is clean and can be re-provisioned or handed back.
#
#   Agent only (default):
#     curl -fsSL <panel>/api/public/node-uninstall | sudo bash
#
#   Agent + VPN stack (Xray, ZiVPN, nginx vhost, certs):
#     curl -fsSL <panel>/api/public/node-uninstall | sudo PURGE_VPN=1 bash
#
# SSH itself is never touched — that is your way back in.

set -u

BOLD=$'\033[1m'; DIM=$'\033[2m'; GRN=$'\033[32m'; YLW=$'\033[33m'; RST=$'\033[0m'
info() { printf '%s[node]%s %s\n' "$DIM" "$RST" "$1"; }
ok()   { printf '%s  ✓%s %s\n'   "$GRN" "$RST" "$1"; }
warn() { printf '%s  !%s %s\n'   "$YLW" "$RST" "$1"; }

if [ "$(id -u)" != "0" ]; then
  echo "run as root (sudo)" >&2
  exit 1
fi

PURGE_VPN="${PURGE_VPN:-0}"

printf '\n%sGRVPN node uninstall%s\n\n' "$BOLD" "$RST"

# ---------------------------------------------------------------- agent ----
info "stopping agent units"
systemctl disable --now \
  autoscript-node.service \
  autoscript-node-ssh-ws.service \
  autoscript-node-stunnel.service \
  autoscript-node-logclean.timer \
  autoscript-node-logclean.service >/dev/null 2>&1 || true
systemctl reset-failed autoscript-node >/dev/null 2>&1 || true
rm -f /etc/systemd/system/autoscript-node.service \
      /etc/systemd/system/autoscript-node-ssh-ws.service \
      /etc/systemd/system/autoscript-node-stunnel.service \
      /etc/systemd/system/autoscript-node-logclean.service \
      /etc/systemd/system/autoscript-node-logclean.timer 2>/dev/null || true
ok "agent units removed"

# Any agent process that escaped its unit (started by hand, left behind by a
# self-update transient unit, or renamed in an older install) keeps POSTing
# heartbeats and the panel keeps showing the node as alive. Kill by path.
info "killing stray agent processes"
pkill -f '/opt/autoscript-node' >/dev/null 2>&1 || true
pkill -f 'autoscript-node' >/dev/null 2>&1 || true
pkill -f 'agent.main' >/dev/null 2>&1 || true
for i in 1 2 3 4 5; do
  pgrep -f '/opt/autoscript-node' >/dev/null 2>&1 || break
  sleep 1
done
pkill -9 -f '/opt/autoscript-node' >/dev/null 2>&1 || true
ok "no agent process left running"

# Scheduled re-launchers (cron/systemd transient) would resurrect the agent.
info "removing scheduled agent jobs"
rm -f /etc/cron.d/autoscript-node /etc/cron.d/grvpn-node 2>/dev/null || true
(crontab -l 2>/dev/null | grep -v 'autoscript-node' | crontab - ) >/dev/null 2>&1 || true
systemctl stop 'run-*.service' >/dev/null 2>&1 || true
ok "scheduled jobs cleared"

info "removing agent files"
rm -rf /opt/autoscript-node /var/lib/autoscript-node 2>/dev/null || true
rm -f /etc/default/autoscript-node /tmp/agent.tgz 2>/dev/null || true
ok "/opt/autoscript-node and state wiped"

# ------------------------------------------------------------- firewall ----
info "dropping panel-only firewall rules for the agent port"
if command -v iptables >/dev/null 2>&1; then
  while iptables -S INPUT 2>/dev/null | grep -q "grvpn-agent"; do
    RULE="$(iptables -S INPUT | grep -m1 'grvpn-agent' | sed 's/^-A //')"
    # shellcheck disable=SC2086
    iptables -D INPUT $RULE >/dev/null 2>&1 || break
  done
fi
ok "firewall rules cleared"

# ---------------------------------------------------- tc / IFB cleanup ----
# Bug 3: tear down our own tc state so a migration back to the legacy
# backend/install.sh path (or a fresh node/install.sh) starts from a clean
# interface. Only touch qdiscs with the current or previous node signature.
info "removing per-IP tc shaping state"
if command -v tc >/dev/null 2>&1; then
  WAN="$(ip route show default 2>/dev/null | awk '/default/ {print $5; exit}')"
  if [ -n "${WAN:-}" ]; then
    ROOT="$(tc qdisc show dev "$WAN" 2>/dev/null | grep -m1 'htb 1: root' || true)"
    if echo "$ROOT" | grep -qE 'default (0x)?(fff0|9999)( |$)' && echo "$ROOT" | grep -qE 'r2q 1000( |$)'; then
      tc qdisc del dev "$WAN" root    >/dev/null 2>&1 || true
    fi
    tc qdisc del dev "$WAN" ingress   >/dev/null 2>&1 || true
  fi
  IFB_ROOT="$(tc qdisc show dev ifb-autoscript 2>/dev/null | grep -m1 'htb 1: root' || true)"
  if echo "$IFB_ROOT" | grep -qE 'default (0x)?(fff0|9999)( |$)' && echo "$IFB_ROOT" | grep -qE 'r2q 1000( |$)'; then
    tc qdisc del dev ifb-autoscript root >/dev/null 2>&1 || true
  fi
fi
ip link show ifb-autoscript >/dev/null 2>&1 && ip link del ifb-autoscript 2>/dev/null || true
# our iptables chain
if command -v iptables >/dev/null 2>&1; then
  iptables -D INPUT -j AUTOSCRIPT_IPLIMIT 2>/dev/null || true
  iptables -F AUTOSCRIPT_IPLIMIT         2>/dev/null || true
  iptables -X AUTOSCRIPT_IPLIMIT         2>/dev/null || true
fi
ok "tc state and IFB device removed"


# ------------------------------------------------------------ VPN stack ----
if [ "$PURGE_VPN" = "1" ]; then
  info "purging VPN stack (PURGE_VPN=1)"

  systemctl disable --now xray >/dev/null 2>&1 || true
  rm -rf /usr/local/etc/xray /usr/local/share/xray /var/log/xray 2>/dev/null || true
  rm -f /usr/local/bin/xray /etc/systemd/system/xray.service \
        /etc/systemd/system/xray@.service 2>/dev/null || true
  rm -rf /etc/systemd/system/xray.service.d 2>/dev/null || true
  ok "xray removed"

  systemctl disable --now zivpn >/dev/null 2>&1 || true
  rm -f /usr/local/bin/zivpn /etc/systemd/system/zivpn.service 2>/dev/null || true
  rm -rf /etc/zivpn 2>/dev/null || true
  ok "zivpn removed"

  rm -f /etc/nginx/conf.d/grvpn-node.conf 2>/dev/null || true
  if command -v nginx >/dev/null 2>&1; then
    if nginx -t >/dev/null 2>&1; then
      systemctl reload nginx >/dev/null 2>&1 || true
      ok "nginx vhost removed, nginx reloaded"
    else
      warn "nginx config still invalid after removing our vhost — check 'nginx -t'"
    fi
  fi

  if [ -d /root/.acme.sh ]; then
    warn "acme.sh certificates left in /root/.acme.sh (delete manually if unwanted)"
  fi
else
  info "VPN stack kept (rerun with PURGE_VPN=1 to remove xray/zivpn/nginx vhost)"
fi

systemctl daemon-reload >/dev/null 2>&1 || true

printf '\n%sdone%s — this box no longer reports to the panel.\n' "$GRN" "$RST"
printf 'Delete the node row in the panel (Nodes → node → Operations → Delete) to finish.\n\n'
