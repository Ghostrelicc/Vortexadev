"""This server's own public IPv4, for configs that dial the box directly.

WireGuard, AmneziaWG and the Telegram proxy use UDP / raw TCP straight to the
server, so their configs need the server's real address. The panel used to take
it from where the heartbeat came from, but heartbeats go to the panel domain:
when that domain is behind Cloudflare (or any CDN) the "source" is a CDN edge,
and every WireGuard config pointed at the CDN — connected, no handshake.

The node therefore reports its own address. Lookup order:
  1. the source address the kernel uses for the internet, when it is public
     (bare-metal / most VPS);
  2. a plain HTTPS "what is my IP" service (cloud NAT boxes such as Oracle,
     AWS, GCP, where the interface only has a private address).
The answer is cached for an hour and refreshed in a background thread, so a
slow lookup never delays a heartbeat.
"""
from __future__ import annotations

import ipaddress
import subprocess
import threading
import time
import urllib.request

REFRESH_SEC = 3600.0
RETRY_SEC = 120.0
LOOKUP_URLS = (
    "https://api.ipify.org",
    "https://ifconfig.me/ip",
    "https://icanhazip.com",
)

_state = {"ip": "", "at": 0.0, "tried": 0.0}
_lock = threading.Lock()
_busy = [False]


def is_public_v4(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(str(value or "").strip())
    except ValueError:
        return False
    return ip.version == 4 and ip.is_global


def _route_source() -> str:
    try:
        r = subprocess.run(["ip", "-4", "route", "get", "1.1.1.1"],
                           capture_output=True, text=True, timeout=2)
    except Exception:
        return ""
    parts = r.stdout.split()
    if "src" in parts:
        i = parts.index("src")
        if i + 1 < len(parts):
            return parts[i + 1]
    return ""


def _http_lookup() -> str:
    for url in LOOKUP_URLS:
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:  # noqa: S310
                val = resp.read(64).decode("ascii", "replace").strip()
            if is_public_v4(val):
                return val
        except Exception:
            continue
    return ""


def detect() -> str:
    src = _route_source()
    if is_public_v4(src):
        return src
    return _http_lookup()


def _refresh() -> None:
    try:
        ip = detect()
    except Exception:
        ip = ""
    with _lock:
        _state["tried"] = time.time()
        if ip:
            _state["ip"], _state["at"] = ip, time.time()
        _busy[0] = False


def get() -> str:
    """Cached public IPv4 ("" until the first lookup finishes)."""
    now = time.time()
    with _lock:
        ip, at, tried = _state["ip"], _state["at"], _state["tried"]
        stale = not ip or now - at > REFRESH_SEC
        due = stale and now - tried > (RETRY_SEC if not ip else 0)
        if due and not _busy[0]:
            _busy[0] = True
            _state["tried"] = now
            threading.Thread(target=_refresh, daemon=True).start()
    return ip
