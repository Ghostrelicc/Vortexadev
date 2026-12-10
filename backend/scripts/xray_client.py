#!/usr/bin/env python3
"""Idempotently add/remove Autoscript users across every Xray transport inbound
for a given protocol. Each protocol has one inbound per transport, and xHTTP
has one inbound PER MODE because Xray's `mode` is an inbound-level setting:
  <proto>-ws  (WebSocket)     -> path /<proto>
  <proto>-xh  (xHTTP stream-up)   -> path /<proto>-xh
  <proto>-xh1 (xHTTP stream-one)  -> path /<proto>-xh1
  <proto>-xhp (xHTTP packet-up)   -> path /<proto>-xhp
  <proto>-xha (xHTTP auto)        -> path /<proto>-xha
  <proto>-hu  (HTTPUpgrade)   -> path /<proto>-hu
Users are the same across all three; only the transport differs.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

CFG = Path(os.environ.get("XRAY_CFG", "/usr/local/etc/xray/config.json"))
PROTOCOLS = ("vmess", "vless", "trojan")
XH_TRANSPORTS = ("xh", "xh1", "xhp", "xha")
TRANSPORTS = ("ws", *XH_TRANSPORTS, "hu", "tcp", "gr")
# Map panel transport names → inbound suffixes used in setup_xray.sh.
# A grant of "xhttp" expands to every mode inbound so any client profile works.
TRANSPORT_ALIASES: dict[str, tuple[str, ...]] = {
    "ws": ("ws",),
    "xhttp": XH_TRANSPORTS, "xh": XH_TRANSPORTS,
    "httpupgrade": ("hu",), "hu": ("hu",),
    "tcp": ("tcp",), "raw": ("tcp",),
    "grpc": ("gr",), "gr": ("gr",),
}
TRUSTED_PROXY_HEADER = "X-GRVPN-Proxy"


def die(msg: str) -> None:
    print(msg, file=sys.stderr)
    raise SystemExit(1)


def load() -> dict:
    if not CFG.exists():
        die(f"xray config missing: {CFG}")
    try:
        return json.loads(CFG.read_text())
    except Exception as exc:
        die(f"invalid xray config: {exc}")


def inbound(cfg: dict, tag: str) -> dict | None:
    for item in cfg.get("inbounds", []):
        if item.get("tag") == tag:
            item.setdefault("settings", {}).setdefault("clients", [])
            return item
    return None


def client(proto: str, username: str, uuid: str) -> dict:
    if proto == "vmess":
        return {"id": uuid, "email": username, "alterId": 0, "level": 0}
    if proto == "vless":
        return {"id": uuid, "email": username, "level": 0}
    if proto == "trojan":
        return {"password": uuid, "email": username, "level": 0}
    die(f"unsupported protocol: {proto}")


def ensure_trusted_forwarded_for(ib: dict) -> None:
    """Allow Xray to record the real client IP passed by our nginx proxy.

    Older installed configs were created before trustedXForwardedFor existed in
    this panel, so repair the inbound whenever a user is provisioned. Nginx adds
    both X-Forwarded-For and this private marker header; Xray only trusts XFF
    when the marker is present, preventing clients from spoofing their IP.
    """
    stream = ib.setdefault("streamSettings", {})
    network = (stream.get("network") or "").lower()
    if network not in {"ws", "xhttp", "httpupgrade"}:
        return
    sockopt = stream.setdefault("sockopt", {})
    trusted = sockopt.get("trustedXForwardedFor")
    if not isinstance(trusted, list):
        trusted = []
    if TRUSTED_PROXY_HEADER not in trusted:
        trusted.append(TRUSTED_PROXY_HEADER)
    sockopt["trustedXForwardedFor"] = trusted


def save(cfg: dict) -> None:
    tmp = CFG.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, indent=2) + "\n")
    tmp.replace(CFG)


def main() -> None:
    if len(sys.argv) != 3 or sys.argv[1] not in {"add", "remove"} or sys.argv[2] not in PROTOCOLS:
        die("usage: xray_client.py add|remove vmess|vless|trojan")
    action, proto = sys.argv[1:3]
    username = os.environ.get("USERNAME", "").strip()
    uuid = os.environ.get("UUID", "").strip()
    if not username:
        die("USERNAME is required")
    # Optional allow-list of transports for `add`. When unset, add to all
    # transports (legacy). When set, only add to the picked transports and
    # actively REMOVE the user from the others so revoked transports stop
    # accepting connections.
    raw = os.environ.get("TRANSPORTS", "").strip()
    allow: set[str] | None = None
    if raw and action == "add":
        allow = set()
        for tok in raw.split(","):
            t = tok.strip().lower()
            allow.update(TRANSPORT_ALIASES.get(t, ()))
    cfg = load()
    touched = 0
    for tr in TRANSPORTS:
        ib = inbound(cfg, f"{proto}-{tr}")
        if not ib:
            continue
        ensure_trusted_forwarded_for(ib)
        clients = ib["settings"]["clients"]
        clients[:] = [c for c in clients if c.get("email") != username]
        if action == "add" and (allow is None or tr in allow):
            if not uuid:
                die("UUID is required")
            clients.append(client(proto, username, uuid))
        touched += 1
    if touched == 0:
        die(f"no xray inbounds found for {proto}")
    save(cfg)
    print(f"{action} {proto} user {username} across {touched} transport(s)"
          + (f" [allow={sorted(allow)}]" if allow is not None else ""))


if __name__ == "__main__":
    main()
