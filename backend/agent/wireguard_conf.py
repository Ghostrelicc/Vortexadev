"""WireGuard / AmneziaWG client configs built by the panel.

The panel owns each account's client key pair and a stable slot number
(``wgIndex``). Nodes only ever receive the PUBLIC key and the slot; they
publish their own public server facts in the heartbeat. Everything here is
pure (no DB, no network) so it can be tested in isolation.

WireGuard and AmneziaWG are separate account types (protocols ``wireguard``
and ``amneziawg``); both draw slots from one shared numbering.

Tunnel addresses: slot 1 -> x.y.0.2, the server is x.y.0.1. Plain WireGuard
uses 10.66.0.0/16 and AmneziaWG 10.67.0.0/16 (mirrors node/agent/services/wg.py).
"""
from __future__ import annotations

import base64
import json
import re
import struct
import subprocess
import zlib
from typing import Any

MAX_INDEX = 65000
# Account protocol -> interface flavour.
PROTOCOL_KIND = {"wireguard": "wg", "amneziawg": "awg"}
WG_PROTOCOLS = tuple(PROTOCOL_KIND)
NETS = {"wg": "10.66", "awg": "10.67"}
AWG_PARAMS = ("Jc", "Jmin", "Jmax", "S1", "S2", "H1", "H2", "H3", "H4")
DNS = ("1.1.1.1", "1.0.0.1")
KEEPALIVE = 25

_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$")


def valid_key(key: Any) -> bool:
    return bool(_KEY_RE.match(str(key or "").strip()))


def generate_keypair() -> tuple[str, str]:
    """(private, public) X25519 keys in WireGuard's base64 form."""
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

        priv = X25519PrivateKey.generate()
        raw_priv = priv.private_bytes(
            serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
            serialization.NoEncryption())
        raw_pub = priv.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        return base64.b64encode(raw_priv).decode(), base64.b64encode(raw_pub).decode()
    except ImportError:
        pass
    priv_s = subprocess.run(["wg", "genkey"], capture_output=True, text=True, check=True).stdout.strip()
    pub_s = subprocess.run(["wg", "pubkey"], input=priv_s + "\n", capture_output=True,
                           text=True, check=True).stdout.strip()
    return priv_s, pub_s


def public_key_of(private_key: str) -> str:
    """The WireGuard public key belonging to `private_key` ("" if unknown)."""
    priv = str(private_key or "").strip()
    if not valid_key(priv):
        return ""
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

        key = X25519PrivateKey.from_private_bytes(base64.b64decode(priv))
        raw = key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        return base64.b64encode(raw).decode()
    except ImportError:
        pass
    except Exception:
        return ""
    try:
        return subprocess.run(["wg", "pubkey"], input=priv + "\n", capture_output=True,
                              text=True, check=True, timeout=5).stdout.strip()
    except Exception:
        return ""


def next_index(used: set[int]) -> int:
    """Smallest free slot (slots of deleted accounts are reused)."""
    for i in range(1, MAX_INDEX + 1):
        if i not in used:
            return i
    raise ValueError("no free WireGuard address left")


def client_ip(kind: str, index: int) -> str:
    host = int(index) + 1
    if kind not in NETS or host < 2 or host > MAX_INDEX + 1:
        return ""
    return "%s.%d.%d" % (NETS[kind], host >> 8, host & 255)


def clean_server_info(raw: Any) -> dict:
    """Keep only well-formed PUBLIC server facts a node reported."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for kind in ("wg", "awg"):
        row = raw.get(kind)
        if not isinstance(row, dict):
            continue
        pub = str(row.get("publicKey") or "").strip()
        try:
            port = int(row.get("port") or 0)
            mtu = int(row.get("mtu") or 1420)
        except (TypeError, ValueError):
            continue
        if not valid_key(pub) or not (1 <= port <= 65535):
            continue
        clean = {"publicKey": pub, "port": port, "mtu": mtu if 1280 <= mtu <= 1500 else 1420}
        if kind == "awg":
            ok = True
            for p in AWG_PARAMS:
                try:
                    clean[p.lower()] = int(row.get(p.lower()))
                except (TypeError, ValueError):
                    ok = False
                    break
            if not ok:
                continue
        out[kind] = clean
    return out


# ── panel-wide settings + per-account client options ─────────────────────

# Ports the panel never hands to WireGuard: DNS, the ZIVPN UDP listener.
RESERVED_UDP = {53, 5667}
MTU_MIN, MTU_MAX = 1280, 1500
H_MAX = 4294967295

PANEL_DEFAULTS: dict = {
    "wgPort": 51820, "awgPort": 51821, "serverMtu": 1420,
    # Obfuscation the AmneziaWG server and every client must share. Empty
    # means "keep the random values each server generated at install".
    "awgS1": None, "awgS2": None, "awgH1": None, "awgH2": None, "awgH3": None, "awgH4": None,
    # Defaults for customer configs; each account may override any of them.
    "clientMtu": 1420, "dns1": DNS[0], "dns2": DNS[1], "keepalive": KEEPALIVE,
    "allowedIps": "0.0.0.0/0, ::/0",
    "jc": None, "jmin": None, "jmax": None,
}

def _ip_ok(v: str) -> bool:
    import ipaddress
    try:
        ipaddress.ip_address(v)
        return True
    except ValueError:
        return False


def _cidrs(v: Any) -> str:
    """Comma separated CIDR list, normalised; raises ValueError when invalid."""
    import ipaddress
    items = v if isinstance(v, list) else str(v or "").replace(";", ",").split(",")
    out = []
    for raw in items:
        raw = str(raw).strip()
        if not raw:
            continue
        net = ipaddress.ip_network(raw, strict=False)
        if str(net) not in out:
            out.append(str(net))
    if not out:
        raise ValueError("empty")
    return ", ".join(out)


def _int(v: Any, lo: int, hi: int, name: str) -> int:
    try:
        n = int(str(v).strip())
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number")
    if n < lo or n > hi:
        raise ValueError(f"{name} must be between {lo} and {hi}")
    return n


def _blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def clean_client_options(raw: Any, *, strict: bool = True) -> dict:
    """Per-account (or panel default) client options. Only keys that were
    given are kept, so an account inherits everything it leaves blank.

    ``strict`` raises ValueError on bad input (admin forms); otherwise bad
    values are dropped (rows read back from storage)."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    checks = {
        "clientMtu": lambda v: _int(v, MTU_MIN, MTU_MAX, "MTU"),
        "keepalive": lambda v: _int(v, 0, 600, "Keepalive"),
        "jc": lambda v: _int(v, 1, 128, "Jc"),
        "jmin": lambda v: _int(v, 0, 1280, "Jmin"),
        "jmax": lambda v: _int(v, 1, 1280, "Jmax"),
        "allowedIps": _cidrs,
    }
    if "mtu" in raw and "clientMtu" not in raw:
        raw = dict(raw, clientMtu=raw.get("mtu"))
    for key, fn in checks.items():
        if key not in raw or _blank(raw.get(key)):
            continue
        try:
            out[key] = fn(raw[key])
        except ValueError:
            if strict:
                raise
    for key in ("dns1", "dns2"):
        if key not in raw or _blank(raw.get(key)):
            continue
        v = str(raw[key]).strip()
        if _ip_ok(v):
            out[key] = v
        elif strict:
            raise ValueError(f"DNS {key[-1]} must be an IP address")
    if "jmin" in out and "jmax" in out and out["jmin"] >= out["jmax"]:
        if strict:
            raise ValueError("Jmin must be smaller than Jmax")
        out.pop("jmin"), out.pop("jmax")
    return out


def clean_panel_settings(raw: Any, *, strict: bool = True) -> dict:
    """Full panel-wide WireGuard settings (defaults filled in)."""
    src = raw if isinstance(raw, dict) else {}
    out = dict(PANEL_DEFAULTS)
    try:
        out.update(clean_client_options(src, strict=strict))
        for key in ("wgPort", "awgPort"):
            if not _blank(src.get(key)):
                port = _int(src[key], 1, 65535, "Port")
                if port in RESERVED_UDP:
                    raise ValueError(f"UDP port {port} is used by another service")
                out[key] = port
        if out["wgPort"] == out["awgPort"]:
            raise ValueError("WireGuard and AmneziaWG need different ports")
        if not _blank(src.get("serverMtu")):
            out["serverMtu"] = _int(src["serverMtu"], MTU_MIN, MTU_MAX, "Server MTU")
        obf = {k: src.get(k) for k in ("awgS1", "awgS2", "awgH1", "awgH2", "awgH3", "awgH4")}
        if any(not _blank(v) for v in obf.values()):
            if any(_blank(v) for v in obf.values()):
                raise ValueError("Fill in all of S1, S2, H1-H4 or leave them all empty")
            s1 = _int(obf["awgS1"], 0, 1132, "S1")
            s2 = _int(obf["awgS2"], 0, 1188, "S2")
            if s1 + 56 == s2:
                raise ValueError("S1 + 56 must not equal S2")
            hs = [_int(obf[f"awgH{i}"], 5, H_MAX, f"H{i}") for i in range(1, 5)]
            if len(set(hs)) != 4:
                raise ValueError("H1-H4 must all be different")
            out.update({"awgS1": s1, "awgS2": s2, "awgH1": hs[0], "awgH2": hs[1],
                        "awgH3": hs[2], "awgH4": hs[3]})
    except ValueError:
        if strict:
            raise
        return dict(PANEL_DEFAULTS)
    return out


def node_settings(panel: dict) -> dict:
    """What each node applies to its own interfaces (no secrets)."""
    p = clean_panel_settings(panel, strict=False)
    awg: dict = {"port": p["awgPort"], "mtu": p["serverMtu"]}
    if p.get("awgS1") is not None:
        for k in ("S1", "S2", "H1", "H2", "H3", "H4"):
            awg[k.lower()] = int(p["awg" + k])
    return {"wg": {"port": p["wgPort"], "mtu": p["serverMtu"]}, "awg": awg}


def effective_options(kind: str, server: dict, panel: dict | None = None,
                      account: dict | None = None) -> dict:
    """Merged client options: account override > panel default > built-in.
    Jc/Jmin/Jmax fall back to the server's own values (they may differ per
    client; S1/S2/H1-H4 never do)."""
    base = dict(PANEL_DEFAULTS)
    base.update({k: v for k, v in clean_panel_settings(panel or {}, strict=False).items()
                 if v is not None})
    base.update(clean_client_options(account or {}, strict=False))
    opts = {
        "mtu": int(base.get("clientMtu") or server.get("mtu") or 1420),
        "dns": [d for d in (base.get("dns1"), base.get("dns2")) if d],
        "keepalive": int(base.get("keepalive") if base.get("keepalive") is not None else KEEPALIVE),
        "allowedIps": str(base.get("allowedIps") or PANEL_DEFAULTS["allowedIps"]),
    }
    if kind == "awg":
        jc = base.get("jc") if base.get("jc") is not None else server.get("jc")
        jmin = base.get("jmin") if base.get("jmin") is not None else server.get("jmin")
        jmax = base.get("jmax") if base.get("jmax") is not None else server.get("jmax")
        jc, jmin, jmax = int(jc if jc is not None else 4), int(jmin if jmin is not None else 40), \
            int(jmax if jmax is not None else 70)
        if jmin >= jmax:
            jmin, jmax = int(server.get("jmin") or 40), int(server.get("jmax") or 70)
        opts.update({"jc": jc, "jmin": jmin, "jmax": jmax})
    return opts


def _awg_value(p: str, server: dict, opts: dict) -> int:
    low = p.lower()
    if low in ("jc", "jmin", "jmax") and low in opts:
        return int(opts[low])
    return int(server[low])


def _endpoint(host: str, port: int) -> str:
    host = str(host or "").strip()
    if ":" in host and not host.startswith("["):
        host = "[%s]" % host
    return "%s:%d" % (host, int(port))


def client_conf(kind: str, *, private_key: str, index: int, server: dict, host: str,
                opts: dict | None = None) -> str:
    """The .conf file a WireGuard / AmneziaWG app imports."""
    o = opts if opts is not None else effective_options(kind, server)
    lines = [
        "[Interface]",
        "PrivateKey = %s" % private_key,
        "Address = %s/32" % client_ip(kind, index),
    ]
    if o.get("dns"):
        lines.append("DNS = %s" % ", ".join(o["dns"]))
    lines.append("MTU = %d" % int(o.get("mtu") or 1420))
    if kind == "awg":
        for p in AWG_PARAMS:
            lines.append("%s = %d" % (p, _awg_value(p, server, o)))
    lines += [
        "",
        "[Peer]",
        "PublicKey = %s" % server["publicKey"],
        "AllowedIPs = %s" % (o.get("allowedIps") or PANEL_DEFAULTS["allowedIps"]),
        "Endpoint = %s" % _endpoint(host, server["port"]),
    ]
    if int(o.get("keepalive") or 0) > 0:
        lines.append("PersistentKeepalive = %d" % int(o["keepalive"]))
    lines.append("")
    return "\n".join(lines)


def amnezia_link(kind: str, *, private_key: str, public_key: str, index: int,
                 server: dict, host: str, name: str, opts: dict | None = None) -> str:
    """``vpn://`` import link for the AmneziaVPN app.

    Format: base64url( 4-byte big-endian length + zlib(json) ), the same
    framing as Qt's qCompress that the app uses for its own share links.
    """
    o = opts if opts is not None else effective_options(kind, server)
    conf = client_conf(kind, private_key=private_key, index=index, server=server, host=host, opts=o)
    container = "amnezia-awg" if kind == "awg" else "amnezia-wireguard"
    proto_key = "awg" if kind == "awg" else "wireguard"
    dns = list(o.get("dns") or [])
    last = {
        "client_ip": client_ip(kind, index),
        "client_priv_key": private_key,
        "client_pub_key": public_key,
        "config": conf,
        "hostName": host,
        "port": int(server["port"]),
        "server_pub_key": server["publicKey"],
        "mtu": str(int(o.get("mtu") or 1420)),
        "persistent_keep_alive": str(int(o.get("keepalive") or 0)),
        "allowed_ips": [x.strip() for x in str(o.get("allowedIps") or "").split(",") if x.strip()],
    }
    # No "psk_key" key at all: the AmneziaVPN iOS app writes
    # "PresharedKey = <value>" whenever the key exists, and an empty value
    # makes the tunnel config invalid, so it loops on "reconnecting" and never
    # passes traffic. Amnezia's own importer also omits it when there is none.
    if int(o.get("keepalive") or 0) <= 0:
        last.pop("persistent_keep_alive")
    block: dict = {"port": str(int(server["port"])), "transport_proto": "udp",
                   "isThirdPartyConfig": True}
    if kind == "awg":
        for p in AWG_PARAMS:
            last[p] = str(_awg_value(p, server, o))
            block[p] = str(_awg_value(p, server, o))
    block["last_config"] = json.dumps(last, indent=4)
    doc = {
        "containers": [{proto_key: block, "container": container}],
        "defaultContainer": container,
        "description": name,
        "dns1": dns[0] if dns else DNS[0],
        "dns2": dns[1] if len(dns) > 1 else (dns[0] if dns else DNS[1]),
        "hostName": host,
    }
    raw = json.dumps(doc, indent=4).encode()
    packed = struct.pack(">I", len(raw)) + zlib.compress(raw, 8)
    return "vpn://" + base64.urlsafe_b64encode(packed).decode().rstrip("=")


def decode_amnezia_link(link: str) -> dict:
    """Inverse of amnezia_link (used by tests and diagnostics)."""
    body = link[len("vpn://"):] if link.startswith("vpn://") else link
    data = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
    size = struct.unpack(">I", data[:4])[0]
    raw = zlib.decompress(data[4:])
    if len(raw) != size:
        raise ValueError("length mismatch")
    return json.loads(raw)
