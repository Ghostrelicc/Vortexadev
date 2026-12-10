"""OS-level enforcement for the NON-Xray planes (SSH + ZIVPN).

Xray applies blocked ports / blocked domains / DoH blocking / torrent blocking
/ outbound routing inside its own routing table (see ``xray_config._routing``).
SSH and ZIVPN tunnels never touch Xray, so before this module they escaped the
whole policy. Here we reproduce the same rule set with iptables/ip so a user on
SSH or ZIVPN gets exactly the enforcement the panel configured.

DUAL STACK (do not regress to IPv4-only): every chain is built with BOTH
``iptables`` and ``ip6tables``. The node ships with
``net.ipv6.conf.all.forwarding = 1``, so a v4-only rule set meant a client that
merely preferred AAAA records walked straight past the blocked ports, blocked
domains, torrent rules and the forced resolver - and, worse, reached the agent
control port even when the panel allowlist said only the panel may. Address
literals are routed to the family they belong to; everything else is mirrored.

Everything is idempotent and best-effort: the chains are flushed and rebuilt on
each push, and a missing binary degrades to a no-op instead of breaking the
data plane.
"""
from __future__ import annotations

import shutil
import subprocess

CHAIN = "AUTOSCRIPT_POLICY"
DOH_HOSTS = (
    "1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "149.112.112.112",
    "94.140.14.14", "94.140.15.15", "208.67.222.222", "208.67.220.220",
)
DOH_HOSTS6 = (
    "2606:4700:4700::1111", "2606:4700:4700::1001",
    "2001:4860:4860::8888", "2001:4860:4860::8844",
    "2620:fe::fe", "2620:fe::9",
    "2a10:50c0::ad1:ff", "2a10:50c0::ad2:ff",
    "2620:119:35::35", "2620:119:53::53",
)
TORRENT_PATTERNS = (
    "BitTorrent", "BitTorrent protocol", "peer_id=", ".torrent",
    "announce.php?passkey=", "torrent", "announce", "info_hash", "tracker",
)

# (binary, REJECT type). ip6tables needs an ICMPv6 reject type; the v4 default
# `icmp-port-unreachable` does not exist there and makes the rule fail to load.
FAMILIES = (("iptables", "icmp-port-unreachable"), ("ip6tables", "icmp6-port-unreachable"))


def _has(binary: str) -> bool:
    return shutil.which(binary) is not None


def _families() -> list[tuple[str, str]]:
    return [f for f in FAMILIES if _has(f[0])]


def _is_v6(addr: str) -> bool:
    return ":" in addr


def _run(args: list[str], timeout: int = 8) -> bool:
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return r.returncode == 0
    except Exception:
        return False


def _sh(cmd: str, timeout: int = 15) -> bool:
    try:
        r = subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True, timeout=timeout)
        return r.returncode == 0
    except Exception:
        return False


def _reject(binary: str, reject_with: str, rule: list[str]) -> bool:
    """Append a REJECT rule, degrading to DROP when the reject module or type
    is unavailable (common on minimal container kernels)."""
    if _run([binary, "-A", *rule, "-j", "REJECT", "--reject-with", reject_with]):
        return True
    if _run([binary, "-A", *rule, "-j", "REJECT"]):
        return True
    return _run([binary, "-A", *rule, "-j", "DROP"])


def _ports(values) -> list[str]:
    """Normalise panel port entries ("443", "6881-6889") into multiport specs."""
    out: list[str] = []
    for v in values or []:
        s = str(v).strip().replace(" ", "")
        if not s:
            continue
        if "-" in s:
            a, _, b = s.partition("-")
            if a.isdigit() and b.isdigit():
                out.append(f"{a}:{b}")
        elif s.isdigit():
            out.append(s)
    return out


def _chunks(items: list[str], size: int = 15) -> list[list[str]]:
    return [items[i:i + size] for i in range(0, len(items), size)]


def apply(policy: dict | None, users: list[dict] | None = None) -> dict:
    """Rebuild the SSH/ZIVPN policy chain from the panel payload (v4 + v6)."""
    policy = policy or {}
    users = users or []
    applied: dict = {"ports": 0, "domains": 0, "doh": False, "torrent": False,
                     "dns": "", "families": []}
    fams = _families()
    if not fams:
        return applied
    applied["families"] = [b for b, _ in fams]

    ports = policy.get("ports") or {}
    tcp_specs = _ports(ports.get("tcp"))
    udp_specs = _ports(ports.get("udp"))
    domains = [str(d).strip().lstrip("*.") for d in (policy.get("blockedDomains") or []) if str(d).strip()]
    from . import torrent_policy
    block_torrent = torrent_policy.any_blocked(users, policy)
    dns = policy.get("dns") or {}
    primary = str(dns.get("primary") or "").strip()

    for binary, rej in fams:
        v6 = binary == "ip6tables"

        # Fresh chain every push - no drift, no duplicated rules.
        _sh(f"{binary} -N {CHAIN} 2>/dev/null; {binary} -F {CHAIN}")
        _sh(f"{binary} -C FORWARD -j {CHAIN} 2>/dev/null || {binary} -I FORWARD 1 -j {CHAIN}")
        _sh(f"{binary} -C OUTPUT -j {CHAIN} 2>/dev/null || {binary} -I OUTPUT 1 -j {CHAIN}")
        # Never filter the box's own server replies or loopback traffic. The
        # chain hangs off OUTPUT, so without this the torrent string patterns
        # ("torrent", "tracker", ...) REJECTed the panel's own web responses
        # whenever a page bundle contained those words, and the browser hung
        # forever on a half-downloaded file. Client-initiated tunnel traffic is
        # always ORIGINAL direction, so enforcement is unchanged.
        _run([binary, "-A", CHAIN, "-o", "lo", "-j", "RETURN"])
        _run([binary, "-A", CHAIN, "-m", "conntrack", "--ctdir", "REPLY", "-j", "RETURN"])
        # Same guarantee for the nat-table chain that carries the DNS DNAT: flush
        # it unconditionally so clearing the panel override removes the redirect
        # instead of leaving a stale DNAT pointed at a decommissioned resolver.
        _sh(f"{binary} -t nat -N {CHAIN} 2>/dev/null; {binary} -t nat -F {CHAIN}")
        _sh(f"{binary} -t nat -C PREROUTING -j {CHAIN} 2>/dev/null || {binary} -t nat -I PREROUTING 1 -j {CHAIN}")

        for proto, specs in (("tcp", tcp_specs), ("udp", udp_specs)):
            for group in _chunks(specs):
                if _reject(binary, rej, [CHAIN, "-p", proto, "-m", "multiport",
                                         "--dports", ",".join(group)]) and not v6:
                    applied["ports"] += len(group)

        # DoH / DoT: kill 853 outright and the well-known resolver IPs on 443.
        if dns.get("blockDoh"):
            applied["doh"] = True
            _reject(binary, rej, [CHAIN, "-p", "tcp", "--dport", "853"])
            _reject(binary, rej, [CHAIN, "-p", "udp", "--dport", "853"])
            for ip in (DOH_HOSTS6 if v6 else DOH_HOSTS):
                _reject(binary, rej, [CHAIN, "-p", "tcp", "-d", ip, "--dport", "443"])

        # Blocked domains - the string matcher is family-agnostic, so the same
        # SNI/Host patterns are installed on both stacks.
        for dom in domains[:200]:
            safe = "".join(ch for ch in dom if ch.isalnum() or ch in ".-_")
            if not safe:
                continue
            if _reject(binary, rej, [CHAIN, "-p", "tcp", "--dport", "443",
                                     "-m", "string", "--string", safe, "--algo", "bm"]) and not v6:
                applied["domains"] += 1
            _reject(binary, rej, [CHAIN, "-p", "tcp", "--dport", "80",
                                  "-m", "string", "--string", safe, "--algo", "bm"])

        # Torrent blocking - applied node-wide for the SSH/ZIVPN planes when ANY
        # attached user is flagged (those planes carry no per-user identity at the
        # packet level, and unlockAll users keep their Xray path untouched).
        if block_torrent:
            applied["torrent"] = True
            for pat in TORRENT_PATTERNS:
                _reject(binary, rej, [CHAIN, "-m", "string", "--string", pat, "--algo", "bm"])
            for spec in ("6881:6889", "6969"):
                _reject(binary, rej, [CHAIN, "-p", "tcp", "-m", "multiport", "--dports", spec])
                _reject(binary, rej, [CHAIN, "-p", "udp", "-m", "multiport", "--dports", spec])

        # DNS - force every non-Xray client onto the resolver the panel picked.
        # The DNAT only exists on the resolver's own family; on the other stack
        # we REJECT port 53 instead, otherwise a client just asks over IPv6 and
        # the forced resolver becomes advisory.
        if primary:
            applied["dns"] = primary
            same_family = _is_v6(primary) == v6
            for proto in ("udp", "tcp"):
                if same_family:
                    dest = f"[{primary}]:53" if v6 else f"{primary}:53"
                    _run([binary, "-t", "nat", "-A", CHAIN, "-p", proto, "--dport", "53",
                          "!", "-d", primary, "-j", "DNAT", "--to-destination", dest])
                else:
                    _reject(binary, rej, [CHAIN, "-p", proto, "--dport", "53"])
    return applied


def apply_panel_allowlist(port: int, allowed: list[str] | None) -> dict:
    """Live-reconcile the control-plane firewall (was install-time only).

    Empty list = leave the agent port open (matches the installer default).
    When an allowlist IS configured it is enforced on BOTH stacks: v4 entries
    open the port over IPv4, v6 entries over IPv6, and each family ends in a
    DROP. Previously the IPv6 stack had no chain at all, so the agent port
    stayed world-reachable over IPv6 on every dual-stack VPS.
    """
    allowed = [a.strip() for a in (allowed or []) if a and a.strip()]
    chain = "AUTOSCRIPT_CTRL"
    fams = _families()
    if not fams or not port:
        return {"ok": False, "allowed": allowed}

    for binary, _rej in fams:
        _sh(f"{binary} -N {chain} 2>/dev/null; {binary} -F {chain}")
        _sh(f"{binary} -C INPUT -j {chain} 2>/dev/null || {binary} -I INPUT 1 -j {chain}")
    if not allowed:
        return {"ok": True, "allowed": [], "detail": "open (no allowlist configured)",
                "families": [b for b, _ in fams]}

    for binary, _rej in fams:
        v6 = binary == "ip6tables"
        # Never lock the box out of its own loopback control path.
        _run([binary, "-A", chain, "-p", "tcp", "--dport", str(port),
              "-s", "::1/128" if v6 else "127.0.0.0/8", "-j", "ACCEPT"])
        for ip in allowed:
            if _is_v6(ip) != v6:
                continue
            safe = "".join(ch for ch in ip if ch.isdigit() or ch in "./:abcdefABCDEF")
            if safe:
                _run([binary, "-A", chain, "-p", "tcp", "--dport", str(port),
                      "-s", safe, "-j", "ACCEPT"])
        _run([binary, "-A", chain, "-p", "tcp", "--dport", str(port), "-j", "DROP"])
    return {"ok": True, "allowed": allowed, "port": int(port),
            "families": [b for b, _ in fams]}
