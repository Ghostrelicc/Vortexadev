"""Directional client-leg byte accounting via iptables counters.

Why this exists
---------------
When the Xray stats API is unreachable the agent used to fall back to the raw
NIC deltas. That is wrong for a proxy node: every customer byte crosses the
wire TWICE (client <-> node, node <-> origin), and each leg lands in BOTH
counters. A pure download of D bytes shows up as rx = D (origin -> node) and
tx = D (node -> client), so "download" was reported as roughly D + U — about
double the real figure — while the upload figure was inflated the same way and
the two directions became meaningless.

The fix is to count only the CLIENT leg, and to keep it directional:

    client -> node   (INPUT,  dport in VPN ports) = customer UPLOAD
    node   -> client (OUTPUT, sport in VPN ports) = customer DOWNLOAD

The origin leg uses ephemeral ports on both sides, so it never matches and is
excluded automatically. Counters come straight from the kernel (iptables -x),
so there is no estimation involved.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import json
from pathlib import Path
from functools import lru_cache

CHAIN_IN = "AS_ACCT_IN"
CHAIN_OUT = "AS_ACCT_OUT"

# Per-plane chains. The aggregate AS_ACCT_* chains are kept for old callers and
# fallback accounting; these split the same client-leg view so Xray, SSH and
# ZIVPN are not blended together or counted twice.
PROTO_CHAINS = {
    "xray": ("AS_ACCT_XRAY_IN", "AS_ACCT_XRAY_OUT"),
    "ssh": ("AS_ACCT_SSH_IN", "AS_ACCT_SSH_OUT"),
    "zivpn": ("AS_ACCT_ZIVPN_IN", "AS_ACCT_ZIVPN_OUT"),
}

# Client-facing listeners. Kept in sync with heartbeat.VPN_TCP_PORTS.
TCP_PORTS = [22, 80, 443, 8080, 8880, 2052, 2082, 2086, 2095,
             2053, 2083, 2087, 2096, 2443, 2444, 2445, 2446, 2447, 2448, 2449, 2450, 8443]
UDP_PORTS = [5667]
XRAY_TCP_PORTS = [80, 443, 8080, 8880, 2052, 2082, 2086, 2095,
                  2053, 2083, 2087, 2096, 2443, 2444, 2445, 2446, 2447, 2448, 2449, 2450, 8443]
SSH_TCP_PORTS = [22]
ZIVPN_UDP_PORTS = [5667]
_XRAY_CONFIG = Path("/usr/local/etc/xray/config.json")


@lru_cache(maxsize=4)
def _xray_ports_from_config(revision: int) -> tuple[int, ...]:
    try:
        config = json.loads(_XRAY_CONFIG.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ()
    return tuple(sorted({inbound["port"] for inbound in config.get("inbounds", [])
                        if isinstance(inbound, dict)
                        and inbound.get("protocol") in {"vless", "vmess", "trojan"}
                        and inbound.get("listen", "0.0.0.0") not in {"127.0.0.1", "::1", "localhost"}
                        and type(inbound.get("port")) is int and 1 <= inbound["port"] <= 65535}))


def _live_xray_ports() -> list[int]:
    try:
        configured = _xray_ports_from_config(_XRAY_CONFIG.stat().st_mtime_ns)
    except OSError:
        configured = ()
    return sorted(set(XRAY_TCP_PORTS).union(configured))

_ready = False
# None = not probed yet; True/False = `-m addrtype` availability on this kernel.
_ADDRTYPE: bool | None = None



def _sh(cmd: list[str]) -> int:
    try:
        return subprocess.run(cmd, capture_output=True, timeout=10).returncode
    except Exception:
        return 1


def _rules(chain: str) -> str:
    try:
        return subprocess.run(["iptables", "-S", chain], capture_output=True,
                              text=True, timeout=10).stdout
    except Exception:
        return ""


def _chain_exists(chain: str) -> bool:
    return _sh(["iptables", "-n", "-L", chain]) == 0


def _add_counter_rules(in_chain: str, out_chain: str, tcp_ports: list[int], udp_ports: list[int]) -> None:
    # Only the CLIENT leg may be counted.
    #
    # Excluding loopback is not enough. A CDN/nginx-fronted node chains several
    # local listeners (nginx:443 -> stunnel:8443 -> xray:2053, ...) and those
    # internal hops frequently use the node's OWN public address instead of
    # 127.0.0.1. Every hop matches these client-facing ports on a real
    # interface, so a single 34 MB download was counted two or three times and
    # the Xray reconciliation happily released ~98 MB of pending stream bytes.
    #
    # `-m addrtype` fixes the whole class: a packet whose peer address is one of
    # the node's own addresses is a local hop, never a customer byte.
    #   INPUT  (client -> node): drop packets SOURCED from this node
    #   OUTPUT (node -> client): drop packets DESTINED to this node
    # Loopback carries LOCAL addresses too, so the `! -i/-o lo` guard is kept
    # only as a belt-and-braces match for exotic setups.
    # multiport accepts at most 15 ports per rule.
    def add(chain: str, iface_flag: str, addr_flag: str, proto: str, port_flag: str, ports: str) -> None:
        base = ["iptables", "-A", chain, "!", iface_flag, "lo"]
        rule = ["-p", proto, "-m", "multiport", port_flag, ports]
        if _addrtype_ok():
            if _sh(base + ["-m", "addrtype", "!", addr_flag, "LOCAL"] + rule) == 0:
                return
        _sh(base + rule)

    for i in range(0, len(tcp_ports), 15):
        ports = ",".join(str(p) for p in tcp_ports[i:i + 15])
        if ports:
            add(in_chain, "-i", "--src-type", "tcp", "--dports", ports)
            add(out_chain, "-o", "--dst-type", "tcp", "--sports", ports)
    if udp_ports:
        ports = ",".join(str(p) for p in udp_ports)
        add(in_chain, "-i", "--src-type", "udp", "--dports", ports)
        add(out_chain, "-o", "--dst-type", "udp", "--sports", ports)


def _addrtype_ok() -> bool:
    """True when this kernel/iptables build has the `addrtype` match.

    Probed once against a throwaway chain so a node without the module still
    gets working (loopback-only) counters instead of an empty chain.
    """
    global _ADDRTYPE
    if _ADDRTYPE is None:
        probe = "AS_ACCT_PROBE"
        _sh(["iptables", "-N", probe])
        ok = _sh(["iptables", "-A", probe, "-m", "addrtype", "!", "--dst-type", "LOCAL"]) == 0
        _sh(["iptables", "-F", probe])
        _sh(["iptables", "-X", probe])
        _ADDRTYPE = ok
    return bool(_ADDRTYPE)


def _needs_rebuild(in_chain: str, out_chain: str, tcp_ports: list[int] | None = None) -> bool:
    """True when the chains were built by an older agent that billed local
    hops (no loopback exclusion, or no addrtype exclusion) as client traffic.
    Those counters run 2-3x high, so the chains are flushed and re-added
    (counters restart at 0; `delta_since` already treats that as a reset)."""
    want_addrtype = _addrtype_ok()
    for chain, flag, addr in ((in_chain, "-i lo", "--src-type LOCAL"), (out_chain, "-o lo", "--dst-type LOCAL")):
        text = _rules(chain)
        if not text.strip():
            if tcp_ports:
                return True
            continue
        for line in text.splitlines():
            if not line.startswith("-A "):
                continue
            if f"! {flag}" not in line:
                return True
            if want_addrtype and f"! {addr}" not in line:
                return True
        if tcp_ports is not None:
            observed = {int(port) for chunk in re.findall(r"-p tcp .*?--[ds]ports ([0-9,]+)", text)
                        for port in chunk.split(",")}
            if observed != set(tcp_ports):
                return True
    return False



def _ensure_chain_pair(in_chain: str, out_chain: str, tcp_ports: list[int], udp_ports: list[int]) -> bool:
    fresh = not _chain_exists(in_chain)
    if fresh:
        _sh(["iptables", "-N", in_chain])
        _sh(["iptables", "-N", out_chain])
        _add_counter_rules(in_chain, out_chain, tcp_ports, udp_ports)
    elif _needs_rebuild(in_chain, out_chain, tcp_ports):
        _sh(["iptables", "-F", in_chain])
        _sh(["iptables", "-F", out_chain])
        _add_counter_rules(in_chain, out_chain, tcp_ports, udp_ports)
    if _sh(["iptables", "-C", "INPUT", "-j", in_chain]) != 0:
        _sh(["iptables", "-I", "INPUT", "1", "-j", in_chain])
    if _sh(["iptables", "-C", "OUTPUT", "-j", out_chain]) != 0:
        _sh(["iptables", "-I", "OUTPUT", "1", "-j", out_chain])
    return _chain_exists(in_chain) and _chain_exists(out_chain)



def raise_hooks() -> None:
    """Force the INPUT accounting jumps back to the TOP of the chain.

    Anything inserted at INPUT position 1 after us (the IP-limit DROP chain)
    would otherwise hide blocked packets from these counters, which starves the
    per-user Xray reconciliation of its wire allowance and freezes the account's
    usage while the block is in place. Deleting and re-inserting the jump is
    idempotent and costs two cheap iptables calls.
    """
    if not shutil.which("iptables"):
        return
    for in_chain in (CHAIN_IN, PROTO_CHAINS["xray"][0], PROTO_CHAINS["ssh"][0], PROTO_CHAINS["zivpn"][0]):
        if not _chain_exists(in_chain):
            continue
        _sh(["iptables", "-D", "INPUT", "-j", in_chain])
        _sh(["iptables", "-I", "INPUT", "1", "-j", in_chain])


def ensure() -> bool:
    """Create the accounting chains once. Returns False when unavailable."""
    global _ready
    if not shutil.which("iptables"):
        _ready = False
        return False
    # Firewall managers may reload INPUT/OUTPUT while leaving our custom
    # chains behind. A memoized success then reads frozen counters forever and
    # makes Xray reconciliation silently fall back to inflated stream bytes.
    # Re-assert every jump on every sample; `iptables -C` keeps this cheap and
    # idempotent, while `_ensure_chain_pair` repairs a missing hook immediately.
    xray_ports = _live_xray_ports()
    _ensure_chain_pair(CHAIN_IN, CHAIN_OUT, sorted(set(TCP_PORTS).union(xray_ports)), UDP_PORTS)
    _ensure_chain_pair(PROTO_CHAINS["xray"][0], PROTO_CHAINS["xray"][1], xray_ports, [])
    _ensure_chain_pair(PROTO_CHAINS["ssh"][0], PROTO_CHAINS["ssh"][1], SSH_TCP_PORTS, [])
    _ensure_chain_pair(PROTO_CHAINS["zivpn"][0], PROTO_CHAINS["zivpn"][1], [], ZIVPN_UDP_PORTS)
    _ready = (
        _chain_exists(CHAIN_IN)
        and _chain_exists(CHAIN_OUT)
        and _sh(["iptables", "-C", "INPUT", "-j", CHAIN_IN]) == 0
        and _sh(["iptables", "-C", "OUTPUT", "-j", CHAIN_OUT]) == 0
    )
    return _ready


_NUM = re.compile(r"^\s*(\d+)\s+(\d+)\s")

# iptables counts what the KERNEL put on the wire: every packet carries its
# IP + TCP/UDP headers (and pure ACKs are counted as whole packets even though
# they carry no customer data). Billing those headers is why a remote node read
# ~3.6% high — a 387 MB download was invoiced as 401 MB — while the local node,
# which bills Xray's stream bytes directly, matched the client app.
#
# Subtracting `packets x header size` converts the counters back to payload
# bytes, which is exactly what a client app measures. Values are the common
# case on Linux: IPv4 (20) + TCP (20) + timestamp/SACK options (12), and
# IPv4 (20) + UDP (8).
TCP_OVERHEAD_PER_PKT = 52
UDP_OVERHEAD_PER_PKT = 28


def _rule_proto(line: str) -> str:
    """Protocol column of an `iptables -nvxL` rule line ("tcp"/"udp"/"all")."""
    parts = line.split()
    # pkts bytes target prot ...
    return parts[3].lower() if len(parts) > 3 else "all"


def _chain_bytes(chain: str) -> int:
    """Customer PAYLOAD bytes counted by a chain (iptables -x = exact).

    Header bytes are removed per rule using that rule's packet counter, so the
    figure lines up with what the customer's app reports.
    """
    try:
        out = subprocess.run(["iptables", "-nvxL", chain], capture_output=True,
                             text=True, timeout=10).stdout
    except Exception:
        return -1
    total = 0
    seen = False
    for line in out.splitlines():
        m = _NUM.match(line)
        if not m:
            continue
        pkts = int(m.group(1))
        raw = int(m.group(2))
        proto = _rule_proto(line)
        per_pkt = UDP_OVERHEAD_PER_PKT if proto == "udp" else TCP_OVERHEAD_PER_PKT
        # Never go negative: a mis-parsed line must not subtract real traffic.
        total += max(0, raw - pkts * per_pkt)
        seen = True
    return total if seen else -1


def totals() -> tuple[int, int] | None:
    """(download_bytes, upload_bytes) from the customer's point of view.

    download = bytes the node sent to clients, upload = bytes clients sent in.
    Returns None when the counters are unavailable, so the caller can fall back.
    """
    if not ensure():
        return None
    up = _chain_bytes(CHAIN_IN)      # client -> node
    down = _chain_bytes(CHAIN_OUT)   # node -> client
    if up < 0 or down < 0:
        return None
    return down, up


def protocol_totals() -> dict[str, tuple[int, int]] | None:
    """Per-protocol (download_bytes, upload_bytes) client-leg counters.

    Xray's own stats API remains the per-user source of truth when available;
    these counters fill the gaps for planes without per-user stats (SSH/ZIVPN)
    and for node-level protocol cards. They count only client-facing ports, so
    origin/proxy legs cannot inflate the total.
    """
    if not ensure():
        return None
    out: dict[str, tuple[int, int]] = {}
    for proto, (in_chain, out_chain) in PROTO_CHAINS.items():
        up = _chain_bytes(in_chain)
        down = _chain_bytes(out_chain)
        if up < 0 or down < 0:
            return None
        out[proto] = (down, up)
    return out

