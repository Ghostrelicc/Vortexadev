"""Per-node connected-user detail: username, client IP, protocol, transport.

Before the multi-node system, the panel could show "who is online, from which
IP, on which protocol" because everything ran on the panel VPS. This module
restores exactly that view *per node*:

  • Xray  → parse the tail of the access log. Every accepted connection line
            carries the client IP, the inbound tag and the user email, e.g.
            2026/07/26 10:00:00 1.2.3.4:51820 accepted tcp:example.com:443 [vless-ws >> direct] email: alice
            The inbound tag is what the panel names its inbounds after
            (`vless-ws`, `vmess-xhttp`, ...), so protocol/transport come for free.
  • SSH   → `who` gives user + IP for every interactive login.
  • ZIVPN → established UDP peers on the ZIVPN port (no per-user identity in
            the protocol itself, so the user is reported as the node's zivpn
            account when we cannot resolve it).

Everything is best-effort: a missing log or binary yields fewer rows, never an
exception.
"""
from __future__ import annotations

import ipaddress
import os
import re
import subprocess
import time

ACCESS_LOGS = (
    "/var/log/xray/access.log",
    "/usr/local/x-ui/access.log",
    "/var/log/xray-access.log",
)

# How far back a log line still counts as an active session.
WINDOW_SEC = 10
# Never read more than this from the end of the access log.
TAIL_BYTES = 512 * 1024

_LINE = re.compile(
    r"^(?P<ts>\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2})(?:\.\d+)?\s+"
    r"(?:from\s+)?(?:tcp:|udp:)?(?P<ip>[0-9a-fA-F:.\[\]]+):(?P<port>\d+)\s+"
    r"accepted.*?"
    r"(?:\[(?P<tag>[^\]]+)\])?"
    r"\s*email:\s*(?P<email>\S+)"
)

ZIVPN_UDP_PORT = 5667


def _tail(path: str) -> list[str]:
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as fh:
            if size > TAIL_BYTES:
                fh.seek(size - TAIL_BYTES)
                fh.readline()
            return fh.read().decode("utf-8", "replace").splitlines()
    except Exception:
        return []


def _parse_ts(raw: str) -> float:
    raw = (raw or "").split(".")[0]
    try:
        return time.mktime(time.strptime(raw, "%Y/%m/%d %H:%M:%S"))
    except Exception:
        return 0.0


def _inbound_tag(tag: str) -> str:
    return re.split(r"\s*(?:>>|->)\s*", tag or "", maxsplit=1)[0].strip().lower()


def _split_tag(tag: str) -> tuple[str, str]:
    """`vless-ws >> direct` / `inbound-vmess-tcp` → (protocol, transport)."""
    t = _inbound_tag(tag)
    t = t.replace("inbound-", "").replace("_", "-")
    parts = [p for p in t.split("-") if p]
    proto = parts[0] if parts else "xray"
    transport = "-".join(parts[1:]) if len(parts) > 1 else ""
    if proto not in {"vless", "vmess", "trojan", "shadowsocks", "ss"}:
        return "xray", t
    return proto, transport


def _socket_address(value: str) -> tuple[str, int]:
    host, port = value.rsplit(":", 1)
    address = ipaddress.ip_address(host.strip("[]"))
    return str(getattr(address, "ipv4_mapped", None) or address), int(port)


def kick_xray(account_id: str, ip: str) -> int:
    from .services.xray_config import front_ports

    now = time.time()
    peers: dict[int, tuple[float, str, str]] = {}
    for path in ACCESS_LOGS:
        for line in _tail(path):
            event = _LINE.match(line.strip())
            if not event:
                continue
            stamp = _parse_ts(event.group("ts"))
            if not 0 <= now - stamp <= WINDOW_SEC:
                continue
            try:
                host, port = _socket_address(f"{event.group('ip')}:{event.group('port')}")
            except ValueError:
                continue
            if host == ip and (port not in peers or stamp >= peers[port][0]):
                tag = _inbound_tag(event.group("tag") or "")
                peers[port] = stamp, event.group("email"), tag
    candidates = {
        port for port, (_, owner, tag) in peers.items()
        if owner == account_id and (
            tag in {"reality-tcp", "trojan-tcp", "vmess-tcp-tls", "vmess-tcp-plain"}
            or tag.startswith(("front-tls-", "front-plain-"))
        )
    }
    if not candidates:
        return 0

    ports = front_ports()
    inbound_ports = set(ports["tls"]) | set(ports["plain"]) | {ports["vmessTls"], ports["vmessPlain"]}
    sample = subprocess.run(["ss", "-tnpH", "state", "established", "dst", ip],
                            capture_output=True, text=True, timeout=3, check=True)
    count = 0
    for line in sample.stdout.splitlines():
        if '("xray",' not in line:
            continue
        addresses = []
        for field in line.split():
            try:
                addresses.append(_socket_address(field))
            except (ValueError, TypeError):
                continue
            if len(addresses) == 2:
                break
        if len(addresses) != 2:
            continue
        (local, local_port), (peer, peer_port) = addresses
        if peer != ip or peer_port not in candidates or local_port not in inbound_ports:
            continue
        result = subprocess.run(
            ["ss", "-KtnH", "state", "established",
             "src", local, "sport", "=", str(local_port),
             "dst", peer, "dport", "=", str(peer_port)],
            capture_output=True, text=True, timeout=3,
        )
        if result.returncode == 0 and result.stdout.strip():
            count += 1
    return count


def _xray_sessions(now: float) -> list[dict]:
    rows: dict[tuple[str, str, str, str], dict] = {}
    for path in ACCESS_LOGS:
        for line in _tail(path):
            m = _LINE.match(line.strip())
            if not m:
                continue
            ts = _parse_ts(m.group("ts"))
            if ts and now - ts > WINDOW_SEC:
                continue
            ip = m.group("ip").strip("[]")
            user = m.group("email")
            proto, transport = _split_tag(m.group("tag") or "")
            key = (user, ip, proto, transport)
            prev = rows.get(key)
            if not prev or ts > prev["at"]:
                rows[key] = {
                    "user": user,
                    "ip": ip,
                    "protocol": proto,
                    "transport": transport,
                    "service": "xray",
                    "at": ts or now,
                }
    for key, row in rows.items():
        _xray_known[key] = dict(row)
    for key, row in list(_xray_known.items()):
        if key in rows:
            continue
        if _still_live(row["user"], row["ip"]):
            # Not in the recent log: alive only on socket evidence. The
            # heartbeat requires measured traffic before counting it online.
            rows[key] = dict(row, cached=True)
        else:
            _xray_known.pop(key, None)
    return list(rows.values())


_xray_known: dict[tuple[str, str, str, str], dict] = {}


def _still_live(user: str, ip: str) -> bool:
    try:
        from .services import limits
        return bool(limits.is_live(user, ip))
    except Exception:
        return False


def _ssh_sessions(now: float, rows: list[dict] | None = None) -> list[dict]:
    """Live SSH sessions with the PANEL username and the real client IP.

    Panel SSH accounts are tunnel-only, so they never create a utmp record and
    `who` lists nothing for them. Read the live sshd sockets instead and fall
    back to `who` only for anything that somehow still has a terminal.
    """
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    try:
        from .services import sshsess
        for r in (rows if rows is not None else sshsess.sample()):
            user = str(r.get("user") or "")
            ip = str(r.get("ip") or "")
            key = (user, ip)
            if key in seen:
                continue
            seen.add(key)
            out.append({
                "user": user, "ip": ip, "protocol": "ssh",
                "transport": "tcp", "service": "ssh", "at": now,
            })
    except Exception:
        pass
    try:
        r = subprocess.run(["who"], capture_output=True, text=True, timeout=2)
        for line in r.stdout.splitlines():
            parts = line.split()
            if len(parts) < 2:
                continue
            user = parts[0]
            ip = ""
            for chunk in reversed(parts):
                c = chunk.strip("()")
                if re.match(r"^\d+\.\d+\.\d+\.\d+$", c) or ":" in c and "." not in c:
                    ip = c
                    break
            if (user, ip) in seen:
                continue
            seen.add((user, ip))
            out.append({
                "user": user, "ip": ip, "protocol": "ssh",
                "transport": "tcp", "service": "ssh", "at": now,
            })
    except Exception:
        pass
    return out


def _zivpn_sessions(now: float) -> list[dict]:
    out: list[dict] = []
    try:
        r = subprocess.run(
            ["ss", "-H", "-uan", "state", "established"],
            capture_output=True, text=True, timeout=2,
        )
        for line in r.stdout.splitlines():
            parts = line.split()
            if len(parts) < 5:
                continue
            local, peer = parts[3], parts[4]
            try:
                lport = int(local.rsplit(":", 1)[1])
            except Exception:
                continue
            if lport != ZIVPN_UDP_PORT:
                continue
            ip = peer.rsplit(":", 1)[0].strip("[]")
            out.append({
                "user": "", "ip": ip, "protocol": "zivpn",
                "transport": "udp", "service": "zivpn", "at": now,
            })
    except Exception:
        pass
    return out


# ── stable session start times ──────────────────────────────────────────
#
# Every sampler stamps `at = now` (SSH) or the newest log line (Xray), so the
# panel saw a brand-new `since` on every single beat and the account page reset
# "connected for" to 0s every few seconds. Remember when each (service, user,
# ip) session was FIRST observed and report that instead; the entry is dropped
# once the session disappears from a sample, so a genuine reconnect restarts
# the clock.
_first_seen: dict[tuple[str, str, str], float] = {}
# Grace period: a session that vanishes from one sample (log tail window, brief
# socket churn) and comes back keeps its original start time.
_SESSION_GRACE_SEC = 90.0
_last_seen: dict[tuple[str, str, str], float] = {}


def _stamp_since(rows: list[dict], now: float) -> list[dict]:
    for r in rows:
        key = (str(r.get("service") or ""), str(r.get("user") or ""), str(r.get("ip") or ""))
        started = _first_seen.get(key)
        if started is None:
            started = float(r.get("at") or now)
            _first_seen[key] = started
        _last_seen[key] = now
        r["at"] = started
    for key, seen in list(_last_seen.items()):
        if now - seen > _SESSION_GRACE_SEC:
            _last_seen.pop(key, None)
            _first_seen.pop(key, None)
    return rows


def sample(online_users: list[str] | None = None,
           ssh_rows: list[dict] | None = None) -> list[dict]:
    """Active sessions on this node, newest first.

    `online_users` (from Xray stats) is used to keep only users the node
    actually measured traffic for, so a stale log line cannot invent a session.
    """
    now = time.time()
    rows = _xray_sessions(now) + _ssh_sessions(now, ssh_rows) + _zivpn_sessions(now)
    rows = _stamp_since(rows, now)
    if online_users:
        allow = set(online_users)
        rows = [
            r for r in rows
            if r["service"] != "xray" or r["user"] in allow
        ]
    rows.sort(key=lambda r: r.get("at", 0), reverse=True)
    return [
        {
            "user": r["user"],
            "ip": r["ip"],
            "protocol": r["protocol"],
            "transport": r["transport"],
            "service": r["service"],
            "since": int(r.get("at") or now),
            **({"cached": True} if r.get("cached") else {}),
        }
        for r in rows[:200]
    ]
