"""Per-client-IP byte accounting via a dedicated iptables chain.

The panel's device list knew WHICH IPs an account was using but not how much
each one moved. Xray only reports per-user totals and SSH sockets carry
per-connection counters, so the only place per-IP traffic exists on the box is
the packet filter. This module keeps one accounting rule per live client IP in
a dedicated chain and reads the byte counters once per heartbeat:

  * ``-s <ip>`` matches packets FROM the client  → upload
  * ``-d <ip>`` matches packets TO the client    → download

Rules are added when an IP first appears in the active set and removed when it
drops out, so the counters represent "this connection session", not all-time.
Everything is best-effort: any iptables failure degrades to "no per-IP usage"
and never breaks the heartbeat.
"""

from __future__ import annotations

import subprocess

CHAIN = "GRVPN-IPACCT"
_COMMENT = "grvpn-ipacct"

# IPs we currently account for, so sync() only touches iptables on change.
_known: set[str] = set()
_ready = False


def _run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["iptables", "-w", *args],
        capture_output=True,
        text=True,
        check=False,
        timeout=10,
    )


def _ensure_chain() -> bool:
    """Create the chain and hook it into INPUT/OUTPUT exactly once."""
    global _ready
    if _ready:
        return True
    if _run(["-N", CHAIN]).returncode not in (0,):
        # Chain may already exist; that is fine.
        pass
    ok = True
    for hook in ("INPUT", "OUTPUT"):
        check = _run(["-C", hook, "-j", CHAIN])
        if check.returncode != 0:
            if _run(["-I", hook, "-j", CHAIN]).returncode != 0:
                ok = False
    _ready = ok
    return ok


def _rule_exists(direction: str, ip: str) -> bool:
    return _run(["-C", CHAIN, direction, ip, "-m", "comment", "--comment", _COMMENT, "-j", "RETURN"]).returncode == 0


def sync(active_ips: set[str]) -> None:
    """Add accounting rules for new IPs, drop rules for gone IPs."""
    global _known
    try:
        if not active_ips and not _known:
            return
        if not _ensure_chain():
            return
        for ip in sorted(active_ips - _known):
            if not _rule_exists("-s", ip):
                _run(["-A", CHAIN, "-s", ip, "-m", "comment", "--comment", _COMMENT, "-j", "RETURN"])
            if not _rule_exists("-d", ip):
                _run(["-A", CHAIN, "-d", ip, "-m", "comment", "--comment", _COMMENT, "-j", "RETURN"])
        for ip in sorted(_known - active_ips):
            _run(["-D", CHAIN, "-s", ip, "-m", "comment", "--comment", _COMMENT, "-j", "RETURN"])
            _run(["-D", CHAIN, "-d", ip, "-m", "comment", "--comment", _COMMENT, "-j", "RETURN"])
        _known = set(active_ips)
    except Exception:
        pass


def read() -> dict[str, dict[str, int]]:
    """ip -> {"up": bytes, "down": bytes} from the chain's counters."""
    out: dict[str, dict[str, int]] = {}
    try:
        if not _known:
            return out
        r = _run(["-nvxL", CHAIN])
        if r.returncode != 0:
            return out
        for line in r.stdout.splitlines():
            parts = line.split()
            # pkts bytes target prot opt in out source destination
            if len(parts) < 9 or parts[2] != "RETURN":
                continue
            try:
                nbytes = int(parts[1])
            except ValueError:
                continue
            src, dst = parts[7], parts[8]
            for ip, key in ((src, "up"), (dst, "down")):
                addr = ip.split("/")[0]
                if addr in _known:
                    row = out.setdefault(addr, {"up": 0, "down": 0})
                    row[key] += nbytes
    except Exception:
        pass
    return out
