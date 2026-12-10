#!/usr/bin/env bash
# tc HTB per-user speed limiter. Args: USERNAME UP_KBPS DN_KBPS
# 0 = unlimited (removes any existing class + tears down the HTB root when
#   no other class remains, so BBR + fq keep working at full line rate).
#
# IMPORTANT: installing an `htb` root qdisc replaces the default `fq` qdisc
# that BBR relies on for pacing. If we install it unconditionally every user
# on the box loses ~half of their throughput. So:
#   * DN > 0  → install htb (if missing), add a class + filter for this user.
#   * DN == 0 → drop this user's class; if no user-class remains, restore fq.
set -euo pipefail
USER=${1:?}; UP=${2:-0}; DN=${3:-0}
IFACE=$(ip route show default | awk '/default/ {print $5; exit}')
[[ -n "$IFACE" ]] || exit 0

# ── ownership check (Bug 3) ────────────────────────────────────────────────
# The new multi-node path (node/agent/services/limits.py) installs an htb
# root with a reserved default class and r2q 1000 on the same interface. If we see one of
# those we MUST NOT rebuild over it or tear it down — doing so wipes every
# per-IP class + the ingress→IFB redirect that path relies on. Log loudly
# and exit 0 so the timer keeps ticking without breaking the data plane.
QDISC_ROOT="$(tc qdisc show dev "$IFACE" 2>/dev/null | grep -m1 'htb 1:' || true)"
if [[ -n "$QDISC_ROOT" ]] && echo "$QDISC_ROOT" | grep -qE 'default (0x)?(fff0|9999)( |$)' && echo "$QDISC_ROOT" | grep -qE 'r2q 1000( |$)'; then
  echo "tc_limit: foreign htb root detected on $IFACE ('$QDISC_ROOT') — this box is running the new node/agent shaping path; run backend/uninstall.sh before re-enabling autoscript-ip-limit" >&2
  exit 0
fi
# The legacy path uses `default 999 r2q 10`. Anything else that isn't ours
# and isn't the new path means a third party owns the tree; leave it alone.
if [[ -n "$QDISC_ROOT" ]] && ! { echo "$QDISC_ROOT" | grep -qE 'default (0x)?999( |$)' && echo "$QDISC_ROOT" | grep -qE 'r2q 10( |$)'; }; then
  echo "tc_limit: unrecognised htb root on $IFACE ('$QDISC_ROOT') — refusing to modify" >&2
  exit 0
fi

restore_fq() {
  # Only tear down a root we recognise as ours — never blow away someone
  # else's htb tree from the cleanup path.
  local root
  root="$(tc qdisc show dev "$IFACE" 2>/dev/null | grep -m1 'htb 1:' || true)"
  if [[ -n "$root" ]] && ! { echo "$root" | grep -qE 'default (0x)?999( |$)' && echo "$root" | grep -qE 'r2q 10( |$)'; }; then
    echo "tc_limit: skipping restore_fq — root qdisc on $IFACE isn't ours ('$root')" >&2
    return 0
  fi
  tc qdisc del dev "$IFACE" root 2>/dev/null || true
  tc qdisc add dev "$IFACE" root fq 2>/dev/null || true
}


if ! UID_N=$(id -u "$USER" 2>/dev/null); then
  # Xray users are virtual users inside xray-core, not Linux accounts.  Older
  # versions accidentally treated a missing user as UID 0 and installed a tc
  # limit on root, throttling xray/nginx/ssh globally and making upload fail.
  # Remove that dangerous stale root rule and exit cleanly.
  ROOT_CLASSID="1:10"
  ROOT_HANDLE="10"
  tc filter del dev "$IFACE" parent 1: prio 1 handle "::${ROOT_HANDLE}" u32 2>/dev/null || true
  tc class  del dev "$IFACE" classid "$ROOT_CLASSID" 2>/dev/null || true
  iptables -t mangle -D OUTPUT -m owner --uid-owner 0 -j MARK --set-mark 16 2>/dev/null || true
  remaining=$(tc class show dev "$IFACE" 2>/dev/null | grep -c 'htb 1:' || true)
  if [[ "$remaining" -le 1 ]]; then
    restore_fq
  fi
  echo "tc_limit: $USER has no Linux UID; skipped safely"
  exit 0
fi
if [[ "$UID_N" -eq 0 ]]; then
  echo "tc_limit: refusing to shape UID 0/root"
  exit 0
fi
CLASSID=$(printf '1:%x' $(( 0x10 + UID_N % 0xFFEF )))
HANDLE=$(printf '%x' $(( 0x10 + UID_N % 0xFFEF )))

if [[ "$DN" -le 0 ]]; then
  # drop this user's class/filter, keep others intact
  tc filter del dev "$IFACE" parent 1: prio 1 handle "::$HANDLE" u32 2>/dev/null || true
  tc class  del dev "$IFACE" classid "$CLASSID" 2>/dev/null || true
  # also drop the packet mark so this user's traffic is no longer classified
  # into any (possibly deleted) class — it now falls through to the unshaped
  # default 1:999 (10gbit ceil + fq_codel = full line rate).
  iptables -t mangle -D OUTPUT -m owner --uid-owner "$UID_N" -j MARK --set-mark "$((0x10#$HANDLE))" 2>/dev/null || true
  # if no other user class remains, remove the htb root and put fq back
  remaining=$(tc class show dev "$IFACE" 2>/dev/null | grep -c 'htb 1:' || true)
  if [[ "$remaining" -le 1 ]]; then
    restore_fq
  fi
  echo "tc_limit: $USER unlimited (class $CLASSID removed)"
  exit 0
fi

# ensure root htb qdisc with a default catch-all class that is UNLIMITED,
# otherwise unclassified traffic gets pinned to the kernel's tiny default rate.
if ! tc qdisc show dev "$IFACE" | grep -q "htb 1:"; then
  tc qdisc del dev "$IFACE" root 2>/dev/null || true
  # r2q=10 lets HTB compute quantum accurately across a wide rate range
  # (a few Mbit up to multi-Gbit) without warning-clamping small classes.
  tc qdisc add dev "$IFACE" root handle 1: htb default 999 r2q 10
fi
if ! tc class show dev "$IFACE" 2>/dev/null | grep -q "class htb 1:3e7"; then
  # 1:3e7 == 1:999. Give it a fat ceiling (10 Gbit) so unshaped traffic is
  # effectively unlimited but still counted by htb.
  tc class add dev "$IFACE" parent 1: classid 1:999 htb rate 10000mbit ceil 10000mbit 2>/dev/null || true
  # fq_codel as leaf keeps BBR pacing working on the default (unshaped) path
  tc qdisc add dev "$IFACE" parent 1:999 handle 999: fq_codel 2>/dev/null || true
fi

# (re)create this user's class
tc class del dev "$IFACE" classid "$CLASSID" 2>/dev/null || true
#
# Two-layer headroom so what the user SEES on a speedtest matches the DB plan:
#   RATE_KBIT = DN * (1 + HEADROOM_PCT/100)   → covers TCP/IP/TLS/Xray overhead
#                                               + kernel tc accounting slack, so
#                                               a 200 Mbps plan actually clocks
#                                               ~200 Mbps end-to-end instead of
#                                               the usual ~170-190.
#   CEIL_KBIT = RATE_KBIT * (1 + BURST_PCT/100) → short bursts above the plan.
#
# Tune via env at rollout: HEADROOM_PCT (default 25), BURST_PCT (default 15).
HEADROOM_PCT=${HEADROOM_PCT:-25}
BURST_PCT=${BURST_PCT:-15}
RATE_KBIT=$(( DN * (100 + HEADROOM_PCT) / 100 ))
CEIL_KBIT=$(( RATE_KBIT * (100 + BURST_PCT) / 100 ))
# Burst sizing: BDP-ish. Default kernel burst is tiny (~1600B on fast classes),
# which makes TCP under-fill at high rates. Give each class ~1/8s of its rate
# as burst (min 32 KB, cap 4 MB) so the user can actually hit ceil.
BURST_BYTES=$(( RATE_KBIT * 1000 / 8 / 8 ))
[ "$BURST_BYTES" -lt 32768 ]   && BURST_BYTES=32768
[ "$BURST_BYTES" -gt 4194304 ] && BURST_BYTES=4194304
tc class add dev "$IFACE" parent 1: classid "$CLASSID" htb \
  rate "${RATE_KBIT}kbit" ceil "${CEIL_KBIT}kbit" \
  burst "${BURST_BYTES}b" cburst "${BURST_BYTES}b" \
  quantum 60000 \
  mpu 64 overhead 40
# Leaf qdisc: fq_codel keeps BBR pacing + avoids bufferbloat inside the shaped
# class, so throughput actually reaches ceil instead of oscillating below it.
tc qdisc del dev "$IFACE" parent "$CLASSID" 2>/dev/null || true
tc qdisc add dev "$IFACE" parent "$CLASSID" handle "${HANDLE}0:" \
  fq_codel quantum 1514 target 5ms interval 100ms 2>/dev/null || true

# filter by source UID (egress) so the class only catches this user's traffic
tc filter del dev "$IFACE" parent 1: prio 1 handle "::$HANDLE" u32 2>/dev/null || true
tc filter add dev "$IFACE" parent 1: protocol ip prio 1 \
  handle "$HANDLE" fw flowid "$CLASSID" 2>/dev/null || true

# mark this user's egress packets so the fw filter above matches them
iptables -t mangle -D OUTPUT -m owner --uid-owner "$UID_N" -j MARK --set-mark "$((0x10#$HANDLE))" 2>/dev/null || true
iptables -t mangle -A OUTPUT -m owner --uid-owner "$UID_N" -j MARK --set-mark "$((0x10#$HANDLE))" 2>/dev/null || true

echo "tc_limit: $USER up=${UP}kbps plan=${DN}kbps rate=${RATE_KBIT}kbit ceil=${CEIL_KBIT}kbit class=$CLASSID iface=$IFACE"
