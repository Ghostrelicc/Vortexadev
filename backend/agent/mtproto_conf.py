"""Telegram MTProto proxy accounts built by the panel.

Each ``mtproto`` account owns one 32-hex client secret (stored in the account
``password`` column). Nodes that installed the proxy run one listener and
serve every account delivered to them as its own proxy user, keyed by the
account id, so usage, online state, expiry and quota stay per account.

Panel-wide settings (port, fake-TLS domain, sponsored-channel ad tag, link
modes) can be overridden per server. Everything here is pure (no DB, no
network) so it can be tested in isolation.
"""
from __future__ import annotations

import re
import secrets
from typing import Any
from urllib.parse import urlencode

PROTOCOL = "mtproto"
DEFAULT_PORT = 9443
DEFAULT_TLS_DOMAIN = "www.google.com"
# TCP ports the node already owns (SSH, nginx, stunnel, Cloudflare ports, agent).
RESERVED_TCP = {22, 80, 443, 445, 447, 777, 4001, 4002, 8080, 8443, 8880,
                2052, 2053, 2082, 2083, 2086, 2087, 2095, 2096, 9785}
# A Telegram app opens several TCP connections at once (media, uploads).
DEFAULT_CONNS_PER_DEVICE = 8

_HEX32 = re.compile(r"^[0-9a-f]{32}$")
_DOMAIN = re.compile(r"^(?=.{3,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$")


def new_secret() -> str:
    return secrets.token_hex(16)


def valid_secret(value: Any) -> bool:
    return bool(_HEX32.match(str(value or "").strip().lower()))


def clean_secret(value: Any) -> str:
    """Accept a raw 32-hex secret or a pasted dd/ee-prefixed one."""
    s = str(value or "").strip().lower()
    if len(s) >= 34 and s[:2] in ("dd", "ee") and _HEX32.match(s[2:34]):
        s = s[2:34]
    if not _HEX32.match(s):
        raise ValueError("Secret must be 32 hex characters (0-9, a-f)")
    return s


def clean_ad_tag(value: Any) -> str:
    s = str(value or "").strip().lower()
    if not s:
        return ""
    if not _HEX32.match(s):
        raise ValueError("Ad tag must be the 32 hex characters @MTProxybot gives you")
    return s


def clean_domain(value: Any) -> str:
    s = str(value or "").strip().lower().rstrip(".")
    if s.startswith(("http://", "https://")):
        s = s.split("://", 1)[1].split("/", 1)[0]
    if not _DOMAIN.match(s):
        raise ValueError("Fake-TLS domain must be a real website name, for example www.google.com")
    return s


def clean_port(value: Any, *, name: str = "Port") -> int:
    try:
        p = int(str(value).strip())
    except Exception:
        raise ValueError(f"{name} must be a number")
    if p < 1 or p > 65535:
        raise ValueError(f"{name} must be between 1 and 65535")
    if p in RESERVED_TCP:
        raise ValueError(f"{name} {p} is already used by the server; pick another")
    return p


def _blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def clean_panel_settings(raw: Any, *, strict: bool = True) -> dict:
    """Validate the Telegram proxy settings page. ``strict=False`` repairs bad
    stored values to defaults instead of raising."""
    raw = raw if isinstance(raw, dict) else {}

    def pick(fn, value, default):
        if _blank(value):
            return default
        try:
            return fn(value)
        except ValueError:
            if strict:
                raise
            return default

    out = {
        "port": pick(clean_port, raw.get("port"), DEFAULT_PORT),
        "tlsDomain": pick(clean_domain, raw.get("tlsDomain"), DEFAULT_TLS_DOMAIN),
        "adTag": pick(clean_ad_tag, raw.get("adTag"), ""),
        "tls": bool(raw.get("tls", True)),
        "secure": bool(raw.get("secure", False)),
        "connsPerDevice": DEFAULT_CONNS_PER_DEVICE,
        "nodes": {},
    }
    if not out["tls"] and not out["secure"]:
        if strict:
            raise ValueError("Turn on at least one link type (Fake-TLS or Secure)")
        out["tls"] = True
    cpd = raw.get("connsPerDevice")
    if not _blank(cpd):
        try:
            v = int(cpd)
            if v < 1 or v > 64:
                raise ValueError
            out["connsPerDevice"] = v
        except (TypeError, ValueError):
            if strict:
                raise ValueError("Connections per device must be 1-64")
    nodes = raw.get("nodes") if isinstance(raw.get("nodes"), dict) else {}
    for nid, row in nodes.items():
        nid = str(nid or "").strip()[:80]
        if not nid or not isinstance(row, dict):
            continue
        entry: dict = {}
        try:
            if not _blank(row.get("port")):
                entry["port"] = clean_port(row.get("port"), name=f"Port for {nid}")
            if not _blank(row.get("adTag")):
                entry["adTag"] = clean_ad_tag(row.get("adTag"))
        except ValueError:
            if strict:
                raise
            continue
        if entry:
            out["nodes"][nid] = entry
    return out


def node_settings(panel: dict, node_ids: list[str] | tuple[str, ...] = ()) -> dict:
    """What one node must run: panel values with that node's overrides."""
    panel = panel or clean_panel_settings({}, strict=False)
    over: dict = {}
    for nid in node_ids:
        row = (panel.get("nodes") or {}).get(str(nid or ""))
        if row:
            over = row
            break
    return {
        "port": int(over.get("port") or panel.get("port") or DEFAULT_PORT),
        "tlsDomain": panel.get("tlsDomain") or DEFAULT_TLS_DOMAIN,
        "adTag": over.get("adTag") or panel.get("adTag") or "",
        "tls": bool(panel.get("tls", True)),
        "secure": bool(panel.get("secure", False)),
        "connsPerDevice": int(panel.get("connsPerDevice") or DEFAULT_CONNS_PER_DEVICE),
    }


def clean_server_info(raw: Any) -> dict:
    """Public facts a node reports about its proxy (never a secret)."""
    if not isinstance(raw, dict) or not raw.get("installed"):
        return {}
    try:
        port = int(raw.get("port") or 0)
    except Exception:
        port = 0
    if port < 1 or port > 65535:
        return {}
    out = {"installed": True, "port": port, "running": bool(raw.get("running"))}
    try:
        out["tlsDomain"] = clean_domain(raw.get("tlsDomain"))
    except ValueError:
        pass
    out["adTag"] = bool(raw.get("adTag"))
    try:
        out["users"] = max(0, int(raw.get("users") or 0))
    except Exception:
        pass
    return out


def link_secret(secret: str, mode: str, tls_domain: str) -> str:
    if mode == "tls":
        return "ee" + secret + tls_domain.encode().hex()
    return "dd" + secret


def links(secret: str, *, host: str, port: int, tls_domain: str,
          tls: bool = True, secure: bool = False) -> list[dict]:
    """tg:// and https://t.me links for every enabled link type."""
    s = clean_secret(secret)
    out: list[dict] = []
    for mode, on in (("tls", tls), ("secure", secure)):
        if not on:
            continue
        q = urlencode({"server": host, "port": int(port), "secret": link_secret(s, mode, tls_domain)}, safe=":")
        out.append({
            "mode": mode,
            "label": "Fake-TLS" if mode == "tls" else "Secure",
            "tg": f"tg://proxy?{q}",
            "https": f"https://t.me/proxy?{q}",
            "secret": link_secret(s, mode, tls_domain),
        })
    return out
