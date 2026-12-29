"""Build the node's Xray config.

The node terminates nothing itself: nginx owns every Cloudflare-supported
port (TLS + plain) and reverse-proxies the transport paths to loopback Xray
inbounds — exactly the same layout the panel host uses, so a client link
works against a node without any change other than the address.

Local inbound map (127.0.0.1):
    10001 vmess-ws     10011 vmess-xh     10021 vmess-hu
    10002 vless-ws     10012 vless-xh     10022 vless-hu
    10003 trojan-ws    10013 trojan-xh    10023 trojan-hu
    10085 api-in (stats)
"""
from __future__ import annotations

import base64
import copy
import hashlib
import os
import stat
import ipaddress
import json
import pathlib
import re
import socket
import tempfile
from collections.abc import Callable


from ..xray_transport_options import validated_transport_options

CFG = pathlib.Path("/usr/local/etc/xray/config.json")
REALITY_TCP_USER_LEVEL = 2
ECH_KEY_DIR = pathlib.Path("/etc/autoscript/xray-ech")

PROTOS = ("vmess", "vless", "trojan")
# transport suffix -> base port.
#
# xHTTP is NOT one inbound: Xray's `mode` is an inbound-level setting, so a
# client asking for stream-one against a stream-up inbound simply fails to
# connect. Every mode therefore gets its OWN inbound, port and path, and the
# node always publishes all four so any client profile works out of the box.
KINDS = {
    "ws": 10000,
    "xh": 10010,      # xhttp · stream-up   (legacy tag/port kept stable)
    "hu": 10020,
    "tcp": 10030,
    "gr": 10040,
    "xh1": 10050,     # xhttp · stream-one
    "xhp": 10060,     # xhttp · packet-up
    "xha": 10070,     # xhttp · auto
    "rtcp": 10080,    # VLESS REALITY TCP (public front clients)
    "rxh": 10090,     # VLESS REALITY xHTTP stream-one (public front clients)
}
PROTO_INDEX = {"vmess": 1, "vless": 2, "trojan": 3}

# xHTTP kind <-> Xray mode.
XHTTP_KIND_MODES = {
    "xh": "stream-up",
    "xh1": "stream-one",
    "xhp": "packet-up",
    "xha": "auto",
}
XHTTP_KINDS = tuple(XHTTP_KIND_MODES)

# Panel transport names -> local inbound suffixes. A single grant can expand to
# several inbounds (xhttp -> all four modes).
ALIASES: dict[str, tuple[str, ...]] = {
    "ws": ("ws",),
    "xhttp": XHTTP_KINDS, "xh": XHTTP_KINDS,
    "httpupgrade": ("hu",), "hu": ("hu",),
    "tcp": ("tcp",), "raw": ("tcp",),
    "grpc": ("gr",), "gr": ("gr",),
    "reality-tcp": ("rtcp",), "rtcp": ("rtcp",),
    "reality-xhttp": ("rxh",), "rxh": ("rxh",),
}



# TLS 1.2 suites limited to 256-bit AEAD (Go always uses its own TLS 1.3 set).
TLS12_256_SUITES = (
    "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384:TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384:"
    "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256:TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256"
)

def local_port(proto: str, kind: str) -> int:
    return KINDS[kind] + PROTO_INDEX[proto]


# Website-looking front paths. These are the SAME strings nginx proxies and the
# panel puts in client configs — Xray itself listens on them, so there is no
# rewrite layer left that could drift (nginx rewrites used to turn /stream into
# /vless and any mismatch silently broke the handshake).
FRONT_PATHS: dict[str, dict[str, str]] = {
    "ws":  {"vmess": "/assets",    "vless": "/stream",   "trojan": "/media"},
    "xh":  {"vmess": "/upload",    "vless": "/download", "trojan": "/content"},
    "xh1": {"vmess": "/video",     "vless": "/playback", "trojan": "/manifest"},
    "xhp": {"vmess": "/telemetry", "vless": "/metrics",  "trojan": "/collect"},
    "xha": {"vmess": "/edge",      "vless": "/gateway",  "trojan": "/relay"},
    "hu":  {"vmess": "/live",      "vless": "/events",   "trojan": "/channel"},
    "gr":  {"vmess": "cdn",        "vless": "rpc",       "trojan": "static"},
}


def path_for(proto: str, kind: str) -> str:
    hit = FRONT_PATHS.get(kind, {}).get(proto)
    if hit:
        return hit
    if kind == "gr":
        return f"{proto}-gr"          # gRPC serviceName, no leading slash
    return f"/{proto}" if kind == "ws" else f"/{proto}-{kind}"



# ── Public raw-TCP / gRPC fronts ────────────────────────────────────────────
# Raw TCP carries no HTTP framing and no path, so nginx CANNOT reverse-proxy
# it. Xray therefore owns the two canonical public ports itself and hands
# everything that is not one of its own handshakes to nginx on loopback:
#
#   client :443 ──▶ Xray front-tls (VLESS raw TCP + TLS)
#                     ├─ ALPN h2      ──▶ nginx 127.0.0.1:8082 (h2c: gRPC)
#                     └─ anything else ─▶ Xray trojan-tcp (loopback)
#                                            └─ not trojan ─▶ nginx 127.0.0.1:8081
#   client :80  ──▶ Xray front-plain (VLESS raw TCP, no TLS) ─ same chain
#
# VMess has no fallback support in Xray (its handshake is undetectable before
# decryption), so raw-TCP VMess gets its own dedicated public ports.
#
# These values mirror src/lib/transport-ports.ts. render-config.sh removes the
# claimed ports from nginx's listener list and writes
# /etc/default/autoscript-node-front with a 0 for every port another vhost on
# the box (the panel, on a local node) already owns.
DEFAULT_FRONT_TLS_PORTS = (443, 2053, 2083, 2096, 8443)
# Plain :80 is never a raw-TCP front; nginx keeps it.
DEFAULT_FRONT_PLAIN_PORTS = (8080, 8880, 2052, 2082, 2095)
DEFAULT_VMESS_TCP_TLS_PORT = 2087
DEFAULT_VMESS_TCP_PLAIN_PORT = 2086
NGINX_FALLBACK_HTTP = 8081
NGINX_FALLBACK_H2C = 8082
# REALITY owns public 443 then falls through two loopback-only hops.
REALITY_XHTTP_LOOPBACK_PORT = 18445
FRONT_TLS_LOOPBACK_PORT = 18443
DIRECT_TROJAN_LOOPBACK_PORT = 18446
TRUSTED_PROXY_HEADER = "X-GRVPN-Proxy"
NGINX_VHOST = pathlib.Path("/etc/nginx/conf.d/grvpn-node.conf")
HTTP_KINDS = ("ws", "hu", "gr", "xh", "xh1", "xhp", "xha")


def nginx_fallback_proxy() -> bool:
    try:
        text = NGINX_VHOST.read_text(encoding="utf-8")
    except Exception:
        return False
    return (f"127.0.0.1:{NGINX_FALLBACK_HTTP} proxy_protocol" in text
            and f"127.0.0.1:{NGINX_FALLBACK_H2C} proxy_protocol" in text)


def _accept_proxy(stream: dict) -> dict:
    stream.setdefault("sockopt", {})["acceptProxyProtocol"] = True
    return stream


DEFAULT_FULLCHAIN = "/etc/autoscript/tls/fullchain.pem"
DEFAULT_CERTKEY = "/etc/autoscript/tls/privkey.pem"
# Later file wins: the generated REALITY file comes first so values set by hand
# in /etc/default/autoscript-node override it.
ENV_FILES = ("/etc/default/autoscript-node-reality", "/etc/default/autoscript-node", "/etc/default/autoscript-node-front")


def _env_values() -> dict:
    """KEY=VALUE pairs from the installer env files (later file wins)."""
    vals: dict[str, str] = {}
    for path in ENV_FILES:
        try:
            text = pathlib.Path(path).read_text()
        except Exception:
            continue
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            key = key.strip()
            if key.startswith("export "):
                key = key[len("export "):].strip()

            val = val.strip().strip('"').strip("'")
            if key:
                vals[key] = val
    return vals


def front_ports(env: dict | None = None) -> dict:
    """Public ports Xray may bind directly; omitted ports stay with nginx."""
    return _configured_front_ports(_env_values() if env is None else env)


def _configured_front_ports(env: dict) -> dict:
    def nums(key: str, legacy_key: str, defaults: tuple[int, ...]) -> list[int]:
        # An explicitly empty plural value is meaningful: render-config.sh
        # writes it when nginx (for example the co-located panel) owns every
        # candidate port. Do not turn that empty ownership set back into the
        # defaults or Xray will steal nginx's 443/2096/8443 listeners.
        if key in env:
            raw = str(env.get(key) or "").strip()
            values = raw.replace(",", " ").split()
        elif legacy_key in env:
            raw = str(env.get(legacy_key) or "").strip()
            values = raw.replace(",", " ").split()
        else:
            values = [str(v) for v in defaults]
        out: list[int] = []
        for item in values:
            try:
                val = int(item)
            except ValueError:
                continue
            if val > 0 and val not in out:
                out.append(val)
        return out

    def num(key: str, dflt: int) -> int:
        raw = str(env.get(key, "")).strip()
        try:
            val = int(raw) if raw else dflt
        except ValueError:
            val = dflt
        return val if val > 0 else 0

    ports = {
        "tls": nums("XRAY_FRONT_TLS_PORTS", "XRAY_FRONT_TLS_PORT", DEFAULT_FRONT_TLS_PORTS),
        "plain": nums("XRAY_FRONT_PLAIN_PORTS", "XRAY_FRONT_PLAIN_PORT", DEFAULT_FRONT_PLAIN_PORTS),
        "vmessTls": num("XRAY_VMESS_TCP_TLS_PORT", DEFAULT_VMESS_TCP_TLS_PORT),
        "vmessPlain": num("XRAY_VMESS_TCP_PLAIN_PORT", DEFAULT_VMESS_TCP_PLAIN_PORT),
    }
    direct = num("XRAY_DIRECT_TCP_TLS_PORT", 0)
    if direct:
        ports["directTls"] = direct
    if "XRAY_DIRECT_REALITY_TCP_PORT" in env:
        ports["directRealityTcp"] = num("XRAY_DIRECT_REALITY_TCP_PORT", 0)
    return ports


def cert_paths(env: dict | None = None) -> tuple[str, str]:
    """Certificate + key for the TLS fronts, or ("","") when none exists yet."""
    env = _env_values() if env is None else env
    fullchain = str(env.get("FULLCHAIN") or "").strip() or DEFAULT_FULLCHAIN
    key = str(env.get("CERTKEY") or "").strip() or DEFAULT_CERTKEY
    try:
        if pathlib.Path(fullchain).is_file() and pathlib.Path(key).is_file():
            return fullchain, key
    except Exception:
        pass
    return "", ""


FAST_SOCKOPT = {

    "tcpNoDelay": True,
    "tcpFastOpen": True,
    "tcpcongestion": "bbr",
    "tcpKeepAliveIdle": 30,
    "tcpKeepAliveInterval": 15,
}

# Panel-wide Xray protocol defaults (policy["xraySettings"]). Every value is
# validated again here so an old or malformed policy can never break a node.
_GS_SNIFF_PROTOCOLS = ("http", "tls", "quic", "fakedns")
_GS_CURVES = ("X25519", "X25519MLKEM768", "CurveP256", "CurveP384", "CurveP521")
_GS_TPROXY = ("off", "redirect", "tproxy")
_GS_DOMAIN_STRATEGIES = (
    "AsIs", "UseIP", "UseIPv4", "UseIPv6", "UseIPv4v6", "UseIPv6v4",
    "ForceIP", "ForceIPv4", "ForceIPv6", "ForceIPv4v6", "ForceIPv6v4",
)
_GS_LOG_RE = re.compile(r"^[A-Za-z0-9._/-]{1,512}$")
_GS_CONGESTION_RE = re.compile(r"^[a-z0-9_]{1,24}$")


def _gs_int(value, lo, hi, fallback=None):
    return value if type(value) is int and lo <= value <= hi else fallback


def _gs_shape(value):
    if not isinstance(value, dict):
        return None
    out = {}
    for key, lo, hi in (
        ("afterBytes", 0, 1000000000000),
        ("bytesPerSec", 1, 1000000000000),
        ("burstBytesPerSec", 1, 1000000000000),
    ):
        item = value.get(key)
        if type(item) is not int or item < lo or item > hi:
            return None
        out[key] = item
    return out


def _gs_custom_sockopt(value):
    if not isinstance(value, list):
        return []
    out = []
    for item in value[:16]:
        if not isinstance(item, dict):
            continue
        level, opt = item.get("level"), item.get("opt")
        if type(level) is not int or type(opt) is not int or not (0 <= level <= 65535 and 0 <= opt <= 65535):
            continue
        kind = "str" if item.get("type") == "str" else "int"
        raw = item.get("value")
        if kind == "int":
            if type(raw) is not int or not (-2147483648 <= raw <= 2147483647):
                continue
            normalized = raw
        else:
            if not isinstance(raw, str) or not raw or len(raw) > 256 or re.search(r"[\x00-\x1f\x7f]", raw):
                continue
            normalized = raw
        entry = {"level": level, "opt": opt, "type": kind, "value": normalized}
        system = item.get("system")
        if system is True or system in ("linux", "windows", "darwin"):
            entry["system"] = system
        elif system is False:
            entry["system"] = False
        if item.get("network") in ("tcp", "udp", "tcp4", "tcp6", "udp4", "udp6"):
            entry["network"] = item["network"]
        out.append(entry)
    return out


def _gs_testseed(value):
    if not isinstance(value, (list, tuple)) or len(value) != 4:
        return []
    seed = list(value)
    if any(type(entry) is not int or not (0 <= entry <= 2147483647) for entry in seed):
        return []
    return seed if seed[1] > 0 and seed[3] > 0 else []


def _global_xray(policy) -> dict:
    raw = (policy or {}).get("xraySettings")
    r = raw if isinstance(raw, dict) else {}

    def safe_log(value):
        text = value.strip() if isinstance(value, str) else ""
        return text if text and _GS_LOG_RE.fullmatch(text) else ""

    dest = []
    for item in (r.get("sniffingDest") if isinstance(r.get("sniffingDest"), list) else []):
        proto = str(item).strip().lower()
        if proto in _GS_SNIFF_PROTOCOLS and proto not in dest:
            dest.append(proto)
    if not dest:
        dest = list(_GS_SNIFF_PROTOCOLS)
    curves = []
    for item in (r.get("tlsCurvePreferences") if isinstance(r.get("tlsCurvePreferences"), list) else []):
        if item in _GS_CURVES and item not in curves:
            curves.append(item)
    defects = [
        rule for rule in (r.get("sniffingDomainsExcluded") if isinstance(r.get("sniffingDomainsExcluded"), list) else [])
        if isinstance(rule, str) and rule.strip()
    ]
    ips = [
        rule for rule in (r.get("sniffingIpsExcluded") if isinstance(r.get("sniffingIpsExcluded"), list) else [])
        if isinstance(rule, str) and rule.strip()
    ]
    minv = "1.3" if r.get("tlsMinVersion") == "1.3" else "1.2"
    maxv = "1.3" if minv == "1.3" else ("1.2" if r.get("tlsMaxVersion") == "1.2" else "1.3")
    cipher = r.get("tlsCipherSuites") if isinstance(r.get("tlsCipherSuites"), str) else ""
    cipher = cipher.strip()
    if len(cipher) > 2048 or re.search(r"[\x00-\x1f\x7f]", cipher):
        cipher = ""
    congestion = str(r.get("sockoptTcpCongestion") or "").strip().lower()
    return {
        "sniffingMode": r.get("sniffingMode") if r.get("sniffingMode") in ("auto", "on", "off") else "auto",
        "sniffingDest": dest,
        "sniffingMetadataOnly": r.get("sniffingMetadataOnly") is True,
        "sniffingRouteOnly": r.get("sniffingRouteOnly") is True,
        "sniffingDomainsExcluded": defects[:64],
        "sniffingIpsExcluded": ips[:64],
        "vlessVision": r.get("vlessVision") is not False,
        "vlessDisableFlow": r.get("vlessDisableFlow") is True,
        "vlessTestseed": _gs_testseed(r.get("vlessTestseed")),
        "tlsMinVersion": minv,
        "tlsMaxVersion": maxv,
        "tlsCipherSuites": cipher,
        "tlsCurvePreferences": curves,
        "tlsSessionResumption": r.get("tlsSessionResumption") is True,
        "tlsRejectUnknownSni": r.get("tlsRejectUnknownSni") is True,
        "tlsMasterKeyLog": safe_log(r.get("tlsMasterKeyLog")),
        "realityMasterKeyLog": safe_log(r.get("realityMasterKeyLog")),
        "realityFallbackUpload": _gs_shape(r.get("realityFallbackUpload")),
        "realityFallbackDownload": _gs_shape(r.get("realityFallbackDownload")),
        "sockoptTcpFastOpen": r.get("sockoptTcpFastOpen") is not False,
        "sockoptTcpNoDelay": r.get("sockoptTcpNoDelay") is not False,
        "sockoptTcpMptcp": r.get("sockoptTcpMptcp") is True,
        "sockoptTcpCongestion": congestion if _GS_CONGESTION_RE.fullmatch(congestion) else "bbr",
        "sockoptTcpKeepAliveIdle": _gs_int(r.get("sockoptTcpKeepAliveIdle"), -1, 86400, 30),
        "sockoptTcpKeepAliveInterval": _gs_int(r.get("sockoptTcpKeepAliveInterval"), -1, 86400, 15),
        "sockoptTcpUserTimeout": _gs_int(r.get("sockoptTcpUserTimeout"), 0, 3600000),
        "sockoptTcpWindowClamp": _gs_int(r.get("sockoptTcpWindowClamp"), 0, 1048576),
        "sockoptTcpMaxSeg": _gs_int(r.get("sockoptTcpMaxSeg"), 536, 8960),
        "sockoptMark": _gs_int(r.get("sockoptMark"), 0, 2147483647),
        "sockoptTproxy": r.get("sockoptTproxy") if r.get("sockoptTproxy") in _GS_TPROXY else "off",
        "sockoptCustom": _gs_custom_sockopt(r.get("sockoptCustom")),
    }


def _base_sockopt(gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    out = {
        "tcpNoDelay": gs["sockoptTcpNoDelay"],
        "tcpFastOpen": gs["sockoptTcpFastOpen"],
        "tcpcongestion": gs["sockoptTcpCongestion"],
        "tcpKeepAliveIdle": gs["sockoptTcpKeepAliveIdle"],
        "tcpKeepAliveInterval": gs["sockoptTcpKeepAliveInterval"],
    }
    if gs["sockoptTcpMptcp"]:
        out["tcpMptcp"] = True
    for key, field in (("tcpUserTimeout", "sockoptTcpUserTimeout"), ("tcpWindowClamp", "sockoptTcpWindowClamp"),
                       ("tcpMaxSeg", "sockoptTcpMaxSeg"), ("mark", "sockoptMark")):
        if gs[field] is not None:
            out[key] = gs[field]
    if gs["sockoptTproxy"] != "off":
        out["tproxy"] = gs["sockoptTproxy"]
    if gs["sockoptCustom"]:
        out["customSockopt"] = copy.deepcopy(gs["sockoptCustom"])
    return out


def _builtin_sniffing(sniff: bool, gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    mode = gs["sniffingMode"]
    enabled = False if mode == "off" else (True if mode == "on" else bool(sniff))
    out = {"enabled": enabled, "destOverride": list(gs["sniffingDest"])}
    if gs["sniffingMetadataOnly"]:
        out["metadataOnly"] = True
    if gs["sniffingRouteOnly"]:
        out["routeOnly"] = True
    if gs["sniffingDomainsExcluded"]:
        out["domainsExcluded"] = list(gs["sniffingDomainsExcluded"])
    if gs["sniffingIpsExcluded"]:
        out["ipsExcluded"] = list(gs["sniffingIpsExcluded"])
    return out


def _vision_enabled(gs: dict) -> bool:
    return bool(gs["vlessVision"]) and not bool(gs["vlessDisableFlow"])


VALID_XHTTP_MODES = {"auto", "packet-up", "stream-up", "stream-one"}
PREFERRED_XHTTP_MODES = ("stream-up", "stream-one", "packet-up", "auto")


def _normalize_xhttp_mode(raw) -> str:
    """Pick one upload-safe xHTTP mode for the node inbound.

    Xray's xHTTP mode is an inbound setting, while the panel can send either a
    string or a list from node/account forms. Keep a single valid value and
    prefer stream-up because packet-up/auto can create many small upload POSTs
    through nginx/CDN edges and is the common cause of speedtest upload falling
    to a few Mbps while direct server upload is fast.
    """
    values: list[str] = []
    if isinstance(raw, (list, tuple, set)):
        values = [str(v).strip().lower() for v in raw]
    else:
        values = [v.strip().lower() for v in str(raw or "").split(",")]
    allowed = {v for v in values if v in VALID_XHTTP_MODES}
    if not allowed or allowed == {"auto"}:
        return "stream-up"
    for mode in PREFERRED_XHTTP_MODES:
        if mode in allowed:
            return mode
    return "stream-up"


def _stream(kind: str, path: str, mode: str = "stream-up", gs: dict | None = None) -> dict:
    sockopt = _base_sockopt(gs)
    if kind == "ws":
        return {
            "network": "ws",
            "wsSettings": {"path": path, "headers": {}},
            "sockopt": dict(sockopt),
        }
    if kind == "hu":
        return {
            "network": "httpupgrade",
            "httpupgradeSettings": {"path": path},
            "sockopt": dict(sockopt),
        }
    if kind == "tcp":
        # Raw TCP behind nginx stream / direct port — HTTP-camouflage header
        # so a plain-port listener still looks like web traffic.
        return {
            "network": "tcp",
            "tcpSettings": {"header": {"type": "none"}},
            "sockopt": dict(sockopt),
        }
    if kind == "gr":
        return {
            "network": "grpc",
            "grpcSettings": {"serviceName": path, "multiMode": True},
            "sockopt": dict(sockopt),
        }
    # Every xHTTP inbound pins the exact mode its kind stands for, so all four
    # modes are always connectable side by side.
    return {
        "network": "xhttp",
        "xhttpSettings": {
            "path": path,
            "mode": XHTTP_KIND_MODES.get(kind) or _normalize_xhttp_mode(mode),
        },
        "sockopt": dict(sockopt),
    }


def _inbound(proto: str, kind: str, clients: list[dict], sniff: bool = False, xhttp_mode: str = "stream-up",
             gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    settings: dict = {"clients": clients}
    if proto == "vmess":
        settings["disableInsecureEncryption"] = False
    elif proto == "vless":
        settings["decryption"] = "none"
        if gs["vlessTestseed"]:
            settings["testseed"] = list(gs["vlessTestseed"])
    if kind == "tcp" and proto == "trojan":
        # Last hop of the raw-TCP chain: anything that is not a trojan
        # handshake goes to nginx, so WS / xHTTP / gRPC keep working on the
        # same public port Xray fronts for raw TCP.
        settings["fallbacks"] = [{"dest": f"127.0.0.1:{NGINX_FALLBACK_HTTP}", "xver": 1 if nginx_fallback_proxy() else 0}]

    stream = _stream(kind, path_for(proto, kind), XHTTP_KIND_MODES.get(kind, xhttp_mode), gs)
    if kind in HTTP_KINDS:
        stream.setdefault("sockopt", {})["trustedXForwardedFor"] = [TRUSTED_PROXY_HEADER]
    if kind == "tcp" and proto == "trojan":
        _accept_proxy(stream)
    return {
        "tag": f"{proto}-{kind}",
        "listen": "127.0.0.1",
        "port": local_port(proto, kind),
        "protocol": proto,
        "settings": settings,
        "streamSettings": stream,
        "sniffing": _builtin_sniffing(sniff, gs),
    }


def _builtin_tls_settings(tls: tuple[str, str], alpn: list[str] | None = None, gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    out: dict = {
        "alpn": alpn or ["h2", "http/1.1"],
        "minVersion": gs["tlsMinVersion"],
        "maxVersion": gs["tlsMaxVersion"],
        "cipherSuites": gs["tlsCipherSuites"] or TLS12_256_SUITES,
        "certificates": [{"certificateFile": tls[0], "keyFile": tls[1]}],
    }
    if gs["tlsCurvePreferences"]:
        out["curvePreferences"] = list(gs["tlsCurvePreferences"])
    if gs["tlsMasterKeyLog"]:
        out["masterKeyLog"] = gs["tlsMasterKeyLog"]
    if gs["tlsRejectUnknownSni"]:
        out["rejectUnknownSni"] = True
    if gs["tlsSessionResumption"]:
        out["enableSessionResumption"] = True
    return out


def _tcp_stream(tls: tuple[str, str] | None, alpn: list[str] | None = None, gs: dict | None = None) -> dict:
    """Raw TCP stream settings — never a path, never HTTP framing."""
    stream: dict = {
        "network": "tcp",
        "tcpSettings": {"header": {"type": "none"}},
        "sockopt": _base_sockopt(gs),
    }
    if tls and tls[0] and tls[1]:
        stream["security"] = "tls"
        stream["tlsSettings"] = _builtin_tls_settings(tls, alpn, gs)
    return stream


def reality_settings(env: dict | None = None) -> dict[str, dict] | None:
    """Return both REALITY hop settings only when the complete pair is safe.

    Keys are deliberately supplied by the installer environment, never baked
    into source.  A malformed/missing value disables *both* hops so the normal
    TLS listener remains the last-known safe public :443 configuration.
    """
    env = _env_values() if env is None else env
    hops: dict[str, dict] = {}
    for name, prefix in (("tcp", "REALITY_TCP"), ("xhttp", "REALITY_XHTTP")):
        private = str(env.get(f"{prefix}_PRIVATE_KEY") or "").strip()
        public = str(env.get(f"{prefix}_PUBLIC_KEY") or "").strip()
        short_ids = [x.strip() for x in str(env.get(f"{prefix}_SHORT_IDS") or "").split(",") if re.fullmatch(r"[0-9a-fA-F]{2,16}", x.strip())]
        names = [x.strip() for x in str(env.get(f"{prefix}_SERVER_NAMES") or "").split(",") if re.fullmatch(r"[A-Za-z0-9.-]+", x.strip())]
        fingerprint = str(env.get(f"{prefix}_FINGERPRINT") or "chrome").strip()
        # Xray REALITY keys are url-safe base64-like curve25519 strings.
        if not (re.fullmatch(r"[-_A-Za-z0-9]{20,128}", private) and re.fullmatch(r"[-_A-Za-z0-9]{20,128}", public) and short_ids and names):
            return None
        spx = str(env.get(f"{prefix}_SPIDER_X") or "").strip()
        try:
            mtd = int(str(env.get(f"{prefix}_MAX_TIME_DIFF") or "0").strip() or 0)
        except ValueError:
            mtd = 0
        hops[name] = {"privateKey": private, "publicKey": public, "shortIds": short_ids, "serverNames": names, "fingerprint": fingerprint,
                      "spiderX": spx if spx.startswith("/") else "", "maxTimeDiff": max(0, min(mtd, 600000))}
    dest = str(env.get("REALITY_DEST") or "").strip().lower()
    try:
        xver = int(str(env.get("REALITY_XVER") or "0").strip() or 0)
    except ValueError:
        xver = 0
    # A custom camouflage dest is NOT wired into the :443 chain. Every hop must
    # end at the local TLS front (127.0.0.1:18443), otherwise TCP-TLS, WS/xHTTP
    # TLS and gRPC clients on :443 were forwarded to the external site and
    # silently broke whenever REALITY was enabled with a dest set. Same for
    # xver: the loopback TLS front does not speak PROXY protocol.
    del dest, xver
    # Per-port camouflage destinations. Their SNI names are accepted by both
    # hops. Only with REALITY_FORWARD=1 does the :443 destination replace the
    # local TLS front as the end of the chain (plain TLS on 443 then stops).
    forward_dest = ""
    for entry in str(env.get("REALITY_DESTS") or "").split(","):
        parts = entry.strip().split("|")
        if len(parts) != 3:
            continue
        port, target, names = parts
        if not re.fullmatch(r"[a-z0-9.-]+:\d{1,5}", target):
            continue
        for n in names.split(";"):
            n = n.strip()
            if re.fullmatch(r"[A-Za-z0-9.-]+", n):
                for hop in hops.values():
                    if n not in hop["serverNames"]:
                        hop["serverNames"].append(n)
        if port == "443" and target.rsplit(":", 1)[-1] != "80" and not forward_dest:
            forward_dest = target
            selected_names = [n.strip() for n in names.split(";") if re.fullmatch(r"[A-Za-z0-9.-]+", n.strip())]
    if str(env.get("REALITY_FORWARD") or "").strip() == "1" and forward_dest and 443 in _configured_front_ports(env)["tls"]:
        hops["xhttp"]["forwardDest"] = forward_dest
        for hop in hops.values():
            hop["serverNames"] = selected_names + [n for n in hop["serverNames"] if n not in selected_names]
    return hops


def reality_front_port(ports: dict) -> int:
    tls = ports["tls"]
    return 443 if 443 in tls else (tls[0] if tls else 0)


def _front_inbounds(buckets: dict, sniff: bool, gs: dict | None = None) -> list[dict]:
    """Public inbounds, with an all-or-nothing REALITY chain on port 443."""
    gs = gs or _global_xray({})
    ports, cert, reality = front_ports(), cert_paths(), reality_settings()
    sniffing = _builtin_sniffing(sniff, gs)
    vision = _vision_enabled(gs)
    seed = list(gs["vlessTestseed"])
    trojan_dest, out = local_port("trojan", "tcp"), []
    split = "directRealityTcp" in ports
    direct_tls = ports.get("directTls") or 0
    direct_reality = ports.get("directRealityTcp") or 0

    nginx_xver = 1 if nginx_fallback_proxy() else 0

    def vless_extra() -> dict:
        return {"testseed": list(seed)} if seed else {}

    def vless_front(tag: str, port: int, tls: bool, listen: str = "0.0.0.0", *, dedicated: bool = False) -> dict:
        fallback = DIRECT_TROJAN_LOOPBACK_PORT if dedicated else trojan_dest
        fallbacks = ([{"alpn": "h2", "dest": f"127.0.0.1:{NGINX_FALLBACK_H2C}", "xver": nginx_xver}] if tls and not dedicated else []) + [{"dest": f"127.0.0.1:{fallback}", "xver": 1}]
        clients = copy.deepcopy(buckets[("vless", "tcp")]) if not split or dedicated else []
        # XTLS Vision needs TLS (or REALITY); on a plaintext front it is invalid.
        if not tls or not vision:
            for client in clients: client["flow"] = ""
        stream = _tcp_stream(cert if tls else None, gs=gs)
        if listen == "127.0.0.1":
            _accept_proxy(stream)
        return {"tag": tag, "listen": listen, "port": port, "protocol": "vless", "settings": {"clients": clients, "decryption": "none", "fallbacks": fallbacks, **vless_extra()}, "streamSettings": stream, "sniffing": sniffing}

    def reality_front(tag: str, port: int, kind: str, hop: dict, dest: int) -> dict:
        target = hop.get("forwardDest") if kind == "rxh" and hop.get("forwardDest") else f"127.0.0.1:{dest}"
        stream = {"network": "xhttp" if kind == "rxh" else "tcp", "security": "reality", "realitySettings": {"show": False, "dest": target, "xver": 1 if str(target).startswith("127.0.0.1:") else 0, "serverNames": hop["serverNames"], "privateKey": hop["privateKey"], "shortIds": hop["shortIds"]}, "sockopt": _base_sockopt(gs)}
        if kind == "rxh":
            _accept_proxy(stream)
        if hop.get("maxTimeDiff"): stream["realitySettings"]["maxTimeDiff"] = int(hop["maxTimeDiff"])
        if gs["realityMasterKeyLog"]:
            stream["realitySettings"]["masterKeyLog"] = gs["realityMasterKeyLog"]
        if gs["realityFallbackUpload"]:
            stream["realitySettings"]["limitFallbackUpload"] = dict(gs["realityFallbackUpload"])
        if gs["realityFallbackDownload"]:
            stream["realitySettings"]["limitFallbackDownload"] = dict(gs["realityFallbackDownload"])
        if kind == "rxh": stream["xhttpSettings"] = {"mode": "stream-one", "path": path_for("vless", "xh1")}
        else: stream["tcpSettings"] = {"header": {"type": "none"}}
        clients = copy.deepcopy(buckets[("vless", kind)])
        if kind == "rtcp":
            for client in clients:
                client["flow"] = "xtls-rprx-vision" if vision else ""
                client["level"] = REALITY_TCP_USER_LEVEL
        else:
            for client in clients: client.pop("flow", None)
        return {"tag": tag, "listen": "127.0.0.1" if kind == "rxh" else "0.0.0.0", "port": port, "protocol": "vless", "settings": {"clients": clients, "decryption": "none", **vless_extra()}, "streamSettings": stream, "sniffing": sniffing}

    if cert[0]:
        reality_port = reality_front_port(ports)
        for port in ports["tls"]:
            # Only :443 is moved behind REALITY, and only when BOTH hop envs validate.
            if port == reality_port and reality:
                if reality["tcp"]["privateKey"] == reality["xhttp"]["privateKey"]:
                    # Shared fleet credentials authenticate at the first TLS hop.
                    # Dispatch decrypted HTTP to XHTTP rather than asking a second
                    # REALITY hop to authenticate the identical ClientHello.
                    tcp = reality_front("reality-tcp", port, "rtcp", reality["tcp"], FRONT_TLS_LOOPBACK_PORT)
                    if split:
                        tcp["settings"]["clients"] = []
                    tcp["settings"]["fallbacks"] = [{"dest": f"127.0.0.1:{REALITY_XHTTP_LOOPBACK_PORT}", "xver": 1}]
                    tls_settings = tcp["streamSettings"]["realitySettings"]
                    for key in ("serverNames", "shortIds"):
                        tls_settings[key] = list(dict.fromkeys(tls_settings[key] + reality["xhttp"][key]))
                    xh = reality_front("reality-xhttp", REALITY_XHTTP_LOOPBACK_PORT, "rxh", reality["xhttp"], FRONT_TLS_LOOPBACK_PORT)
                    xh["streamSettings"]["security"] = "none"
                    xh["streamSettings"].pop("realitySettings", None)
                    if reality["xhttp"].get("forwardDest"):
                        tcp["streamSettings"]["realitySettings"]["dest"] = reality["xhttp"]["forwardDest"]
                        tcp["streamSettings"]["realitySettings"]["xver"] = 0
                    out += [tcp, xh, vless_front("front-tls-443", FRONT_TLS_LOOPBACK_PORT, True, "127.0.0.1")]
                else:
                    tcp = reality_front("reality-tcp", port, "rtcp", reality["tcp"], REALITY_XHTTP_LOOPBACK_PORT)
                    if split:
                        tcp["settings"]["clients"] = []
                    out += [tcp, reality_front("reality-xhttp", REALITY_XHTTP_LOOPBACK_PORT, "rxh", reality["xhttp"], FRONT_TLS_LOOPBACK_PORT), vless_front("front-tls-443", FRONT_TLS_LOOPBACK_PORT, True, "127.0.0.1")]
            else: out.append(vless_front(f"front-tls-{port}", port, True))
        if direct_tls and direct_tls not in ports["tls"]:
            out.append(vless_front(f"front-tls-{direct_tls}", direct_tls, True, dedicated=split))
            if split:
                trojan = _inbound("trojan", "tcp", buckets[("trojan", "tcp")], sniff, gs=gs)
                trojan.update(tag="trojan-tcp-dedicated", port=DIRECT_TROJAN_LOOPBACK_PORT)
                trojan["settings"].pop("fallbacks", None)
                out.append(trojan)
        if direct_reality and direct_tls and reality:
            inbound = reality_front("reality-tcp-dedicated", direct_reality, "rtcp", reality["tcp"], direct_tls)
            settings = inbound["streamSettings"]["realitySettings"]
            settings["xver"] = 0
            if reality["xhttp"].get("forwardDest"):
                settings["dest"] = reality["xhttp"]["forwardDest"]
            out.append(inbound)
    for port in ports["plain"]: out.append(vless_front(f"front-plain-{port}", port, False))
    if ports["vmessTls"] and cert[0]: out.append({"tag":"vmess-tcp-tls","listen":"0.0.0.0","port":ports["vmessTls"],"protocol":"vmess","settings":{"clients":buckets[("vmess","tcp")],"disableInsecureEncryption":False},"streamSettings":_tcp_stream(cert,["http/1.1"],gs),"sniffing":sniffing})
    if ports["vmessPlain"]: out.append({"tag":"vmess-tcp-plain","listen":"0.0.0.0","port":ports["vmessPlain"],"protocol":"vmess","settings":{"clients":buckets[("vmess","tcp")],"disableInsecureEncryption":False},"streamSettings":_tcp_stream(None,gs=gs),"sniffing":sniffing})
    return out



def _client(user: dict, proto: str) -> dict | None:
    # Xray uses `email` as the stats/accounting identity. Usernames are display
    # labels and may legitimately collide across protocol accounts, so expose
    # the panel's stable account UUID to Xray instead.
    email = str(user.get("accountId") or user.get("username") or "").strip()
    if not email:
        return None
    if proto == "trojan":
        pw = str(user.get("password") or user.get("uuid") or "").strip()
        return {"password": pw, "email": email} if pw else None
    uuid = str(user.get("uuid") or "").strip()
    if not uuid:
        return None
    entry: dict = {"id": uuid, "email": email}
    if proto == "vmess":
        entry["alterId"] = 0
    else:
        # Baseline: no flow. build() re-stamps the admin-selected VLESS flow on
        # the raw-TCP / REALITY-TCP buckets, where XTLS Vision is legal.
        entry["flow"] = ""
    return entry


# VLESS flow values Xray accepts. Anything else is coerced to "" so a bad
# payload can never make the whole config invalid.
VALID_FLOWS = ("xtls-rprx-vision", "xtls-rprx-vision-udp443")


def _wanted_flow(user: dict, proto: str) -> str:
    if proto != "vless":
        return ""
    v = str(user.get("flow") or "").strip().lower()
    return v if v in VALID_FLOWS else ""


def _user_level(user: dict) -> int:
    """Keep data-plane users on the fast default level unless a future native
    Xray policy needs a separate level. IP limits and tc speed limits are
    enforced outside Xray; moving those users to level 1 only applied extra
    one-way idle timers inside Xray and made uploads oscillate under load.
    """
    return 0


def _identity(user: dict) -> str:
    """The value Xray sees as the client email for this account.

    _client() emits `accountId` (falling back to username), and Xray matches
    routing `user` entries against that email — so every routing rule that
    targets an account MUST use this, never the display username.
    """
    u = user or {}
    return str(u.get("accountId") or u.get("username") or "").strip()


def _apply_fast_sockopt(entry: dict) -> dict:
    """Return an outbound with upload-safe sockopt defaults merged in.

    Admin-supplied custom outbounds may carry legacy tcpMptcp or no sockopt at
    all; normalize them here without clobbering their protocol-specific fields.
    """
    out = dict(entry)
    stream = dict(out.get("streamSettings") or {})
    sockopt = {**FAST_SOCKOPT, **(stream.get("sockopt") or {})}
    sockopt.pop("tcpMptcp", None)
    sockopt["tcpcongestion"] = "bbr"
    stream["sockopt"] = sockopt
    out["streamSettings"] = stream
    return out


def _freedom_outbound(tag: str) -> dict:
    return _apply_fast_sockopt({
        "tag": tag,
        "protocol": "freedom",
        "settings": {"domainStrategy": "UseIPv4"},
    })


def _reserved_from_client_id(client_id: str) -> list[int]:
    """Cloudflare's 3 `reserved` bytes are the base64 device id decoded.

    wgcf writes the device/client id, not the reserved triplet, so a profile
    that looked complete still produced a tunnel Cloudflare silently dropped —
    "WARP assigned but no internet". Decoding it here fixes that.
    """
    try:
        import base64
        raw = base64.b64decode(str(client_id).strip() + "==", validate=False)
        return [int(b) for b in raw[:3]] if len(raw) >= 3 else []
    except Exception:
        return []


def _parse_wg_profile(text: str) -> dict:
    """Parse a wg-quick / wgcf profile into the fields Xray's wireguard
    outbound needs. Returns empty strings when a key is absent."""
    out = {"private_key": "", "address": [], "peer_public_key": "",
           "endpoint": "", "allowed_ips": [], "mtu": 0, "reserved": []}
    for raw in (text or "").splitlines():
        line = raw.strip().lstrip("#").strip()
        if not line or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip().lower().replace("_", "")
        val = val.strip()
        if key == "privatekey":
            out["private_key"] = val
        elif key == "publickey":
            out["peer_public_key"] = val
        elif key == "endpoint":
            out["endpoint"] = val
        elif key == "mtu":
            try:
                out["mtu"] = int(val)
            except ValueError:
                pass
        elif key == "address":
            out["address"] = [a.strip() for a in val.split(",") if a.strip()]
        elif key == "allowedips":
            out["allowed_ips"] = [a.strip() for a in val.split(",") if a.strip()]
        elif key == "reserved":
            try:
                out["reserved"] = [int(b) for b in re.split(r"[,\s\[\]]+", val) if b][:3]
            except ValueError:
                pass
        elif key in ("clientid", "deviceid") and not out["reserved"]:
            out["reserved"] = _reserved_from_client_id(val)
    return out



def _wireguard_outbound(tag: str, cfg: dict) -> dict | None:
    """Build a WireGuard (Cloudflare WARP) outbound from a stored profile.

    The panel provisions WARP with wgcf and stores the wg-quick profile plus
    the three `reserved` bytes on the outbound. Earlier node builds assumed
    WARP was a local SOCKS proxy on 127.0.0.1:40000 — nothing listens there on
    a node, so every user assigned to WARP lost internet access entirely.

    The panel may also send the fields directly (privateKey / publicKey /
    endpoint / address / reserved) instead of a wg-quick blob; both shapes are
    accepted so a node without `/etc/wireguard/*.conf` still gets a working
    outbound from the pushed bundle.
    """
    prof = cfg.get("wg_profile") or cfg.get("profile") or ""
    if not str(prof).strip():
        for path in (
            "/etc/wireguard/wgcf-profile.conf",
            "/etc/wireguard/warp.conf",
            "/etc/wireguard/wg0.conf",
        ):
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    prof = fh.read()
                    break
            except Exception:
                pass
    wg = _parse_wg_profile(str(prof))
    # Explicit panel fields override / fill in whatever the blob lacked.
    direct_addr = cfg.get("address") or cfg.get("addresses")
    if isinstance(direct_addr, str):
        direct_addr = [a.strip() for a in direct_addr.split(",") if a.strip()]
    for key, src in (("private_key", cfg.get("privateKey") or cfg.get("secretKey")),
                     ("peer_public_key", cfg.get("publicKey") or cfg.get("peerPublicKey")),
                     ("endpoint", cfg.get("endpoint"))):
        if str(src or "").strip():
            wg[key] = str(src).strip()
    if direct_addr:
        wg["address"] = list(direct_addr)
    # A wgcf profile that omits Endpoint is still a valid WARP identity: the
    # peer is always Cloudflare's anycast address. Refusing it here is what
    # made "WARP installed" nodes silently egress direct.
    if wg["private_key"] and wg["peer_public_key"] and not wg["endpoint"]:
        wg["endpoint"] = "engage.cloudflareclient.com:2408"
    if not (wg["private_key"] and wg["peer_public_key"] and wg["endpoint"]):
        return None
    reserved = (cfg.get("reserved")
                or wg.get("reserved")
                or _reserved_from_client_id(str(cfg.get("clientId") or cfg.get("client_id") or ""))
                or [])

    settings: dict = {
        "secretKey": wg["private_key"],
        "address": wg["address"] or ["172.16.0.2/32"],
        "peers": [{
            "publicKey": wg["peer_public_key"],
            "endpoint": wg["endpoint"],
            "allowedIPs": wg["allowed_ips"] or ["0.0.0.0/0", "::/0"],
            "keepAlive": 25,
        }],
        "mtu": wg["mtu"] or 1280,
        # ForceIP means Xray must resolve the destination itself before it can
        # send the packet into the tunnel. That only works when the config has
        # a `dns` section — without one, resolution inside the tunnel fails and
        # the user sees "connected but no internet". build() guarantees a DNS
        # block whenever a wireguard outbound is present.
        "domainStrategy": "ForceIP",
    }
    if reserved:
        # Cloudflare silently drops WARP packets without these bytes.
        settings["reserved"] = [int(b) for b in reserved][:3]
    return {"tag": tag, "protocol": "wireguard", "settings": settings}



def _outbounds(policy: dict) -> list[dict]:
    outs = [
        {
            "tag": "direct",
            "protocol": "freedom",
            "settings": {"domainStrategy": "UseIPv4"},
            "streamSettings": {"sockopt": dict(FAST_SOCKOPT)},
        },
        {"tag": "blocked", "protocol": "blackhole", "settings": {}},
    ]
    for ob in policy.get("outbounds") or []:
        oid = str(ob.get("id") or "").strip()
        if not oid:
            continue
        kind = str(ob.get("kind") or "direct")
        cfg = ob.get("config") or {}
        if not isinstance(cfg, dict):
            cfg = {}
        tag = "ob-%s" % oid
        if isinstance(cfg, dict) and cfg.get("protocol"):
            entry = dict(cfg)
            entry["tag"] = tag
            outs.append(_apply_fast_sockopt(entry))
        elif kind in ("warp", "warp_cf"):
            wg = _wireguard_outbound(tag, cfg)
            if wg is not None:
                outs.append(wg)
            elif cfg.get("socksPort") or cfg.get("port"):
                # Some deployments front WARP with a local SOCKS proxy instead.
                outs.append({
                    "tag": tag,
                    "protocol": "socks",
                    "settings": {"servers": [{"address": "127.0.0.1",
                                              "port": int(cfg.get("socksPort") or cfg.get("port"))}]},
                })
            else:
                # Never silently turn an assigned WARP user into Direct egress.
                # A missing profile is a provisioning error, not permission to
                # leak the user's traffic through the node IP. Keep this tag
                # blocked until the node receives a usable WARP profile.
                print("[warn] xray: WARP outbound %s has no usable WireGuard "
                      "profile on this node; blocking assigned traffic" % tag,
                      flush=True)
                outs.append({"tag": tag, "protocol": "blackhole", "settings": {}})

        else:
            outs.append({
                "tag": tag,
                "protocol": "freedom",
                "settings": {"domainStrategy": "UseIPv4"},
                "streamSettings": {"sockopt": dict(FAST_SOCKOPT)},
            })
    return outs


def _speed_capped(u: dict) -> bool:
    try:
        return int(u.get("speedUpKbps") or 0) > 0 or int(u.get("speedDnKbps") or 0) > 0
    except Exception:
        return False


def _user_rule_index(rules: list[dict]) -> int:
    """Index of the first per-user/protocol OUTBOUND rule.

    Everything before it is API + blocking policy, which must keep winning.
    Our per-user marked rules go here so they override the plain outbound
    assignment but never override a block.
    """
    for i, r in enumerate(rules):
        tag = r.get("outboundTag")
        if tag in (None, "blocked", "api") or (isinstance(tag, str) and tag.startswith("reverse-out-")):
            continue
        return i
    return len(rules)


def _apply_speed_marks(users: list[dict], outs: list[dict], routing: dict, policy: dict) -> None:
    """Give every speed-capped account its own SO_MARK-stamped outbound.

    This is what makes the panel's Mbps limit actually bite. Shaping used to
    be matched on the client's IP address, which fails whenever the client
    arrives through a CDN/proxy hop, from IPv6, or simply before their first
    packet has been logged — that is why a 10 Mbps account speed-tested at
    line rate. The mark travels with the socket Xray opens on the user's
    behalf, so `tc` can classify it with no knowledge of the client address.

    Preserve the same account, protocol, and default outbound precedence
    used by the ordinary routing rules.
    """
    try:
        from . import marks
    except Exception:
        return
    by_tag = {str(o.get("tag") or ""): o for o in outs}
    rules = routing.get("rules") or []
    insert_at = _user_rule_index(rules)
    new_rules: list[dict] = []
    defaults = policy.get("policy") or {}

    for u in users or []:
        name = str(u.get("username") or "").strip()
        identity = _identity(u)
        if not identity or not _speed_capped(u):
            continue
        mark = marks.mark_for(identity, marks.PLANE_XRAY)
        if not mark:
            continue
        proto = str(u.get("protocol") or "").lower()
        oid = str(u.get("outboundId") or (defaults.get("byProtocol") or {}).get(proto)
                  or defaults.get("default") or "").strip()
        src = by_tag.get("ob-%s" % oid) if oid else None
        if src is None:
            src = by_tag.get("direct")
        if not isinstance(src, dict):
            print("[warn] speed cap: no outbound for Xray user %s (outboundId=%s)"
                  % (name, oid or "direct"), flush=True)
            continue

        # Xray's WireGuard outbound has no streamSettings/sockopt schema.
        # Adding the TCP SO_MARK block below makes Xray reject the entire
        # generated config, which leaves a WARP-assigned account disconnected
        # whenever it also has a speed limit.  Keep the valid WARP outbound
        # selected; tc cannot classify that encrypted UDP socket by this Xray
        # TCP-mark mechanism, but working private egress is non-negotiable.
        if src.get("protocol") in ("wireguard", "blackhole"):
            new_rules.append({"type": "field", "user": [identity],
                              "outboundTag": str(src.get("tag") or "direct")})
            continue

        tag = "mk-%d" % mark
        if tag not in by_tag:
            entry = copy.deepcopy(src)
            entry["tag"] = tag
            stream = dict(entry.get("streamSettings") or {})
            sockopt = dict(stream.get("sockopt") or FAST_SOCKOPT)
            sockopt["mark"] = int(mark)
            stream["sockopt"] = sockopt
            entry["streamSettings"] = stream
            outs.append(entry)
            by_tag[tag] = entry
        # Xray matches routing `user` against the CLIENT EMAIL, and _client()
        # sets that email to the account UUID (`identity`), not the display
        # username. Emitting the username here meant the rule matched nothing:
        # every capped user kept using the unmarked outbound, no packet ever
        # carried SO_MARK, and `tc` had nothing to classify — which is exactly
        # why a 5 Mbps account speed-tested at line rate in both directions.
        new_rules.append({"type": "field", "user": [identity], "outboundTag": tag})

    if new_rules:
        routing["rules"] = rules[:insert_at] + new_rules + rules[insert_at:]



def _ports_csv(values) -> str:
    out = []
    for v in values or []:
        v = str(v).strip()
        if v:
            out.append(v.replace("-", "-"))
    return ",".join(out)


def _geo_rule_tags(policy: dict, field: str) -> list[str]:
    sets = policy.get("xrayRuleSet")
    values = sets.get(field) if isinstance(sets, dict) else None
    if not isinstance(values, list):
        return []
    prefix = "geosite" if field == "domains" else "geoip"
    allowed = rf"(?:{prefix}:|ext:[a-z0-9][a-z0-9_-]{{0,63}}\.dat:)[a-z0-9][a-z0-9_-]{{0,63}}"
    if field == "domains":
        allowed += r"(?:@[a-z0-9_-]{1,32})?"
    return list(dict.fromkeys(tag for tag in values[:64] if isinstance(tag, str) and re.fullmatch(allowed, tag)))


def _routing(users: list[dict], policy: dict) -> dict:
    rules: list[dict] = [{"type": "field", "inboundTag": ["api-in"], "outboundTag": "api"}]
    # Tags that actually exist in this config. Routing a user to a tag that was
    # never built (outbound deleted panel-side, or not yet pushed to this node)
    # black-holes their traffic, so unknown tags fall back to `direct`.
    known = {"ob-%s" % str(o.get("id") or "").strip()
             for o in (policy.get("outbounds") or []) if str(o.get("id") or "").strip()}

    def ob_tag(oid) -> str:
        tag = "ob-%s" % str(oid)
        return tag if tag in known else "direct"

    # 1. Blocked ports (per node override or global) — TCP and UDP.
    tcp = _ports_csv((policy.get("ports") or {}).get("tcp"))
    udp = _ports_csv((policy.get("ports") or {}).get("udp"))
    if tcp:
        rules.append({"type": "field", "network": "tcp", "port": tcp, "outboundTag": "blocked"})
    if udp:
        rules.append({"type": "field", "network": "udp", "port": udp, "outboundTag": "blocked"})

    # 2. Blocked domains (global blocklist).
    domains = [str(d).strip() for d in (policy.get("blockedDomains") or []) if str(d).strip()]
    if domains:
        exempt = {_identity(u) for u in users if u.get("bypassSiteBlocks") is True and _identity(u)}
        restricted = sorted({_identity(u) for u in users if _identity(u)} - exempt)
        if not exempt or restricted:
            rule = {"type": "field", "domain": domains, "outboundTag": "blocked"}
            if exempt:
                rule["user"] = restricted
            rules.append(rule)
    geo_domains = _geo_rule_tags(policy, "domains")
    if geo_domains:
        rules.append({"type": "field", "domain": geo_domains, "outboundTag": "blocked"})
    ips = _geo_rule_tags(policy, "ips")
    if ips:
        rules.append({"type": "field", "ip": ips, "outboundTag": "blocked"})

    # 3. DoH blocking — force clients onto the node resolver.
    if (policy.get("dns") or {}).get("blockDoh"):
        rules.append({
            "type": "field",
            "domain": ["domain:dns.google", "domain:cloudflare-dns.com", "domain:doh.opendns.com",
                       "domain:dns.quad9.net", "domain:mozilla.cloudflare-dns.com", "domain:dns.adguard.com"],
            "outboundTag": "blocked",
        })
        rules.append({"type": "field", "network": "udp", "port": "853", "outboundTag": "blocked"})

    # 4. Torrent blocking — per user (only those flagged), else skipped.
    # Xray matches `user` against the CLIENT EMAIL, which _client() sets to the
    # account identity (accountId), not the display username — see the comment
    # in _apply_speed_marks(). Emitting usernames here matched nothing.
    from . import torrent_policy
    torrent_users = [
        _identity(u) for u in users
        if torrent_policy.user_blocked(u, policy) and _identity(u)
    ]
    if torrent_users:
        rules.append({"type": "field", "protocol": ["bittorrent"], "user": torrent_users, "outboundTag": "blocked"})

    # 5. Per-user outbound assignment (bypass / WARP / custom).
    # Same identity rule as above: key on accountId, username only as fallback.
    by_outbound: dict[str, list[str]] = {}
    for u in users:
        oid = u.get("outboundId")
        identity = _identity(u)
        if oid and identity:
            by_outbound.setdefault("ob-%s" % oid, []).append(identity)
    for tag, emails in by_outbound.items():
        rules.append({"type": "field", "user": emails,
                      "outboundTag": tag if tag in known else "direct"})

    # 6. Protocol-level default outbound, then the node default.
    pol = policy.get("policy") or {}
    for proto, oid in (pol.get("byProtocol") or {}).items():
        if not oid:
            continue
        identities = [_identity(u) for u in users
                      if str(u.get("protocol") or "").lower() == proto and _identity(u)]
        if identities:
            rules.append({"type": "field", "user": identities, "outboundTag": ob_tag(oid)})

    return {"domainStrategy": "IPOnDemand" if ips else "AsIs", "rules": rules}


def _needs_sniffing(users: list[dict], policy: dict) -> bool:
    """Sniff only when a feature needs L7 metadata.

    Full-time sniffing makes every flow pay parsing overhead and can reduce
    throughput on high-speed uploads/downloads. Port-only routing, per-user
    outbounds and default routing do not require sniffing. Domain blocking, DoH
    domain blocking and bittorrent protocol detection do.
    """
    if (policy.get("blockedDomains") or []) or _geo_rule_tags(policy, "domains"):
        return True
    if (policy.get("dns") or {}).get("blockDoh"):
        return True
    from . import torrent_policy
    return torrent_policy.any_blocked(users, policy)


def _dns(policy: dict) -> dict | None:
    d = policy.get("dns") or {}
    servers = [s for s in (str(d.get("primary") or "").strip(), str(d.get("secondary") or "").strip()) if s]
    if not servers:
        return None
    return {"servers": servers, "queryStrategy": "UseIPv4"}


def build(users: list[dict] | None, policy: dict | None = None, *, build_errors: dict | None = None) -> dict:
    """Full config with every managed inbound; users are placed only on the
    protocol + transports the panel granted them."""
    if build_errors is None:
        build_errors = LAST_BUILD_ERRORS
        build_errors.clear()
    buckets: dict[tuple[str, str], list[dict]] = {
        (p, k): [] for p in PROTOS for k in KINDS
    }
    policy = policy or {}
    gs = _global_xray(policy)

    for user in users or []:
        proto = str(user.get("protocol") or "").lower()
        if proto not in PROTOS:
            continue
        raw = user.get("transports") or []
        kinds: set[str] = set()
        for t in (str(x).lower() for x in raw):
            kinds.update(ALIASES.get(t, ()))
        if not kinds:
            kinds = set(KINDS)  # no explicit grant → all managed transports
        entry = _client(user, proto)
        if not entry:
            continue
        entry = dict(entry)
        entry["level"] = _user_level(user)
        vision = _vision_enabled(gs)
        flow = _wanted_flow(user, proto) if vision else ""
        for kind in kinds:
            # Each bucket gets its own copy: XTLS Vision is only legal on raw
            # TCP + TLS / REALITY-TCP inbounds; WS / xHTTP / gRPC must stay
            # flowless or Xray rejects the client.
            per = dict(entry)
            if proto == "vless":
                # Server side is ALWAYS plain Vision: a server-side
                # `-udp443` breaks UDP/443 for every client (tested on Xray
                # 26.3.27). `-udp443` only lives in the client link.
                if kind == "tcp":
                    per["flow"] = "xtls-rprx-vision" if flow else ""
                elif kind == "rtcp":
                    per["flow"] = "xtls-rprx-vision" if vision else ""
                else:
                    per["flow"] = ""
            buckets[(proto, kind)].append(per)

    pol = (policy.get("policy") or {})
    default_ob = pol.get("default")
    # Prefer the node-wide value when present; otherwise derive one from the
    # accounts on this node. Default to stream-up to avoid packet-up/auto upload
    # stalls through nginx on consumer ISPs.
    raw_modes = policy.get("xhttpMode")
    if raw_modes is None:
        raw_modes = [
            u.get("xhttpMode")
            for u in (users or [])
            if "xhttp" in [str(t).lower() for t in (u.get("transports") or [])]
            and u.get("xhttpMode")
        ]
    xhttp_mode = _normalize_xhttp_mode(raw_modes)
    sniff = _needs_sniffing(list(users or []), policy)

    inbounds = [
        {
            "tag": "api-in",
            "listen": "127.0.0.1",
            "port": 10085,
            "protocol": "dokodemo-door",
            "settings": {"address": "127.0.0.1", "port": 10085, "network": "tcp"},
        }
    ]
    split_fronts = "directRealityTcp" in front_ports()
    listener_tuning = policy.get("builtinListeners") or {}
    if not isinstance(listener_tuning, dict):
        listener_tuning = {}
    for proto in PROTOS:
        for kind in KINDS:
            # REALITY is VLESS-only and is exposed by the chained public fronts.
            if kind in ("rtcp", "rxh"):
                continue
            clients = buckets[(proto, kind)]
            if kind == "tcp" and split_fronts:
                clients = []
            inbound = _inbound(proto, kind, clients, sniff, xhttp_mode, gs)
            stream = inbound["streamSettings"]
            network = stream["network"]
            tuning = listener_tuning.get(f"{proto}|{network}")
            if isinstance(tuning, dict):
                if network == "ws":
                    heartbeat = tuning.get("heartbeatPeriod")
                    if type(heartbeat) is int and 0 <= heartbeat <= 600:
                        stream["wsSettings"]["heartbeatPeriod"] = heartbeat
                elif network == "xhttp":
                    extra = {}
                    for field, maximum in (("scMaxBufferedPosts", 512), ("serverMaxHeaderBytes", 1048576)):
                        value = tuning.get(field)
                        if type(value) is int and 0 <= value <= maximum:
                            extra[field] = value
                    if extra:
                        stream["xhttpSettings"]["extra"] = extra
            inbounds.append(inbound)
    # Public raw-TCP fronts (443 / 80 / dedicated VMess ports). Appended last so
    # the loopback map above stays byte-stable for the path audit.
    inbounds.extend(_front_inbounds(buckets, sniff, gs))
    inbounds.extend(custom_inbounds(users or [], policy, sniff, build_errors))
    inbounds[:] = attach_shared_fallbacks(inbounds, build_errors)


    routing = _routing(list(users or []), policy)
    routing["rules"][:0] = [
        {"type": "field", "inboundTag": [entry["tag"]],
         "outboundTag": entry["tag"].replace("reverse-entry-", "reverse-out-", 1)}
        for entry in inbounds if entry["tag"].startswith("reverse-entry-")
    ]
    cfg_outbounds = _outbounds(policy)
    if default_ob:
        _tags = {o.get("tag") for o in cfg_outbounds}
        _tag = "ob-%s" % default_ob
        routing["rules"].append({"type": "field", "network": "tcp,udp",
                                 "outboundTag": _tag if _tag in _tags else "direct"})
    _apply_speed_marks(list(users or []), cfg_outbounds, routing, policy)


    cfg: dict = {
        # Logs are ephemeral on a node (services/logclean.py truncates the
        # access log at ACCESS_CAP_BYTES). The error log is silenced outright.
        # The access log has TWO consumers: limits.py (IP-limit enforcement)
        # and sessions.py (`_xray_sessions()` — the primary "who's connected
        # right now" feed powering panel session/presence). Enable it
        # whenever the node has ANY Xray users, not just IP-limited ones —
        # otherwise session tracking silently goes dark fleet-wide on any
        # node without an opt-in IP-limited user.
        "log": (
            {"loglevel": "warning", "access": "/var/log/xray/access.log", "error": "none"}
            if (users or [])
            else {"loglevel": "none", "access": "none", "error": "none"}
        ),

        "api": {"tag": "api", "services": ["HandlerService", "StatsService"]},
        "stats": {},
        "policy": {
            "levels": {
                # 4 MiB per connection keeps WS/xHTTP/HTTPUpgrade upload and
                # download windows open without the severe memory blow-up of
                # older 16 MiB configs. Tiny buffers were a common cause of
                # VLESS-WS uploads flattening at a few Mbps on fast clients.
                "0": {"statsUserUplink": True, "statsUserDownlink": True, "bufferSize": 4096},
                "1": {"statsUserUplink": True, "statsUserDownlink": True, "bufferSize": 4096},
            },
            "system": {
                "statsInboundUplink": True,
                "statsInboundDownlink": True,
                "statsOutboundUplink": True,
                "statsOutboundDownlink": True,
            },
        },
        "inbounds": inbounds,
        "outbounds": cfg_outbounds,
        "routing": routing,
    }
    rule_set = policy.get("xrayRuleSet")
    if isinstance(rule_set, dict) and rule_set.get("autoRefresh") is True:
        minute = hashlib.sha256(socket.gethostname().encode()).digest()[0] % 60
        base = "https://github.com/XTLS/Xray-rules-dat/releases/latest/download/"
        cfg["geodata"] = {
            "cron": f"{minute} 4 * * 0",
            "outbound": "direct",
            "assets": [
                {"url": base + "geoip-lite.dat.gz", "file": "geoip.dat"},
                {"url": base + "geosite.dat.gz", "file": "geosite.dat"},
            ],
        }
    if any(client.get("level") == REALITY_TCP_USER_LEVEL
           for inbound in inbounds for client in inbound.get("settings", {}).get("clients", [])):
        cfg["policy"]["levels"][str(REALITY_TCP_USER_LEVEL)] = {
            "statsUserUplink": True, "statsUserDownlink": True, "bufferSize": 4096,
            "uplinkOnly": 60, "downlinkOnly": 120,
        }
    dns = _dns(policy)
    if any(o.get("protocol") == "wireguard" for o in cfg_outbounds):
        # A wireguard outbound resolves destinations itself (domainStrategy
        # ForceIP). With no `dns` section Xray has no resolver to use inside
        # the tunnel, every lookup fails and the user is "connected with no
        # internet" — the exact WARP symptom. Guarantee a resolver, and send
        # queries through the tunnel so they are not answered by the node's
        # own (non-WARP) egress.
        servers = list((dns or {}).get("servers") or ["1.1.1.1", "8.8.8.8"])
        dns = {"servers": servers, "queryStrategy": "UseIPv4", "disableCache": False}
    if dns:
        cfg["dns"] = dns
    return cfg



CUSTOM_TRANSPORTS = {"ws", "grpc", "tcp", "httpupgrade", "xhttp"}
CUSTOM_XHTTP_MODES = ("auto", "packet-up", "stream-up", "stream-one")
_CUSTOM_SECRET_RE = re.compile(r"^[A-Za-z0-9._+/-]{1,2048}={0,2}$")
_CUSTOM_HEADER_HOST_RE = re.compile(r"^[a-z0-9.-]{1,253}(?::\d{1,5})?$")
_CUSTOM_SNIFF_PROTOCOLS = ("http", "tls", "quic", "fakedns")
_CUSTOM_SNIFF_DEFAULT = ["http", "tls", "quic", "fakedns"]
_CUSTOM_CONGESTION_RE = re.compile(r"^[a-z0-9_]{1,24}$")
_CUSTOM_DOMAIN_RULE_RE = re.compile(r"^[a-z0-9*_.-]{1,253}$", re.IGNORECASE)
_CUSTOM_REGEXP_RULE_RE = re.compile(r"^regexp:.+$", re.IGNORECASE)
_XMUX_RANGE_RE = re.compile(r"^(?:0|[1-9]\d{0,6})(?:-(?:0|[1-9]\d{0,6}))?$")
_XMUX_DEFAULTS = {
    "maxConcurrency": "16-32",
    "maxConnections": "0",
    "cMaxReuseTimes": "0",
    "hMaxRequestTimes": "600-900",
    "hMaxReusableSecs": "1800-3000",
    "hKeepAlivePeriod": 0,
}
LAST_BUILD_ERRORS: dict[str, str] = {}
_CFG_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")


def _clean_header_host(value: object) -> str:
    s = str(value or "").strip().lower()
    if not s or not _CUSTOM_HEADER_HOST_RE.fullmatch(s):
        return ""
    host, _, port = s.partition(":")
    if not _SNI_RE.fullmatch(host):
        return ""
    if port and not (port.isdigit() and 1 <= int(port) <= 65535):
        return ""
    return s


def _clean_secret(value: object) -> str:
    s = str(value or "").strip()
    if not s or s.lower() == "none":
        return ""
    return s if _CUSTOM_SECRET_RE.fullmatch(s) else ""


def _clean_toggle(value: object) -> str:
    s = str(value or "").strip().lower()
    return s if s in ("on", "off") else "default"


def _clean_sockopt_mode(value: object) -> str:
    s = str(value or "").strip().lower()
    return s if s in ("custom", "off") else "default"


def _clean_allocate_strategy(value: object) -> str:
    s = str(value or "").strip().lower()
    return s if s in ("always", "random") else "default"


def _clean_opt_int(value: object, lo: int, hi: int) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float):
        if not value.is_integer():
            return None
        value = int(value)
    if isinstance(value, str):
        value = value.strip()
        if not re.fullmatch(r"-?\d+", value):
            return None
        value = int(value)
    if not isinstance(value, int):
        return None
    return value if lo <= value <= hi else None


def _clean_sniff_dest(value: object) -> list[str]:
    raw = value if isinstance(value, (list, tuple)) else []
    out: list[str] = []
    for item in raw:
        s = str(item).strip().lower()
        if s in _CUSTOM_SNIFF_PROTOCOLS and s not in out:
            out.append(s)
    return out


def _clean_domain_rules(value: object) -> list[str]:
    raw = value if isinstance(value, (list, tuple)) else []
    out: list[str] = []
    for item in raw:
        s = str(item).strip()
        if not s or len(s) > 512 or s in out:
            continue
        if _CUSTOM_REGEXP_RULE_RE.fullmatch(s) or _CUSTOM_DOMAIN_RULE_RE.fullmatch(s):
            out.append(s)
    return out[:64]


def _valid_ip_rule(s: str) -> bool:
    try:
        if "/" in s:
            ipaddress.ip_network(s, strict=False)
        else:
            ipaddress.ip_address(s)
        return True
    except ValueError:
        return False


def _clean_ip_rules(value: object) -> list[str]:
    raw = value if isinstance(value, (list, tuple)) else []
    out: list[str] = []
    for item in raw:
        s = str(item).strip()
        if not s or s in out or not _valid_ip_rule(s):
            continue
        out.append(s)
    return out[:64]


def _clean_congestion(value: object) -> str:
    s = str(value or "").strip().lower()
    return s if _CUSTOM_CONGESTION_RE.fullmatch(s) else ""


def _clean_gs_path(value: object) -> str:
    s = str(value or "").strip()
    return s if s and _GS_LOG_RE.fullmatch(s) else ""


def _clean_sockopt_name(value: object) -> str:
    s = str(value or "").strip()
    return s if _GS_CONGESTION_RE.fullmatch(s) or re.fullmatch(r"[A-Za-z0-9_.:@-]{1,64}", s) else ""


def _clean_trusted_proxies(value: object) -> list[str]:
    raw = value if isinstance(value, (list, tuple)) else []
    out: list[str] = []
    for item in raw:
        s = str(item).strip()
        if s and len(s) <= 64 and re.fullmatch(r"[A-Za-z0-9.:/_-]+", s) and s not in out:
            out.append(s)
    return out[:16]


def _clean_toggle_str(value: object) -> str:
    return "on" if value == "on" else ("off" if value == "off" else "default")


def _clean_xmux_range(value: object, fallback: str) -> str:
    s = str(value or "").strip()
    return s if _XMUX_RANGE_RE.fullmatch(s) else fallback


def _custom_core_fields(c: dict, transport: str, proto: str) -> dict:
    allocate = _clean_allocate_strategy(c.get("allocateStrategy"))
    mux_mode = "default" if transport == "xhttp" else _clean_toggle(c.get("muxMode"))
    xmux_on = transport == "xhttp" and proto != "vmess" and str(c.get("xmuxMode") or "").strip().lower() == "on"
    keep_alive = _clean_opt_int(c.get("xmuxHKeepAlivePeriod"), -1, 86400)
    return {
        "sniffingMode": _clean_toggle(c.get("sniffingMode")),
        "sniffingDestOverride": _clean_sniff_dest(c.get("sniffingDestOverride")),
        "sniffingMetadataOnly": _clean_toggle(c.get("sniffingMetadataOnly")),
        "sniffingRouteOnly": _clean_toggle(c.get("sniffingRouteOnly")),
        "sniffingDomainsExcluded": _clean_domain_rules(c.get("sniffingDomainsExcluded")),
        "sniffingIpsExcluded": _clean_ip_rules(c.get("sniffingIpsExcluded")),
        "sockoptMode": _clean_sockopt_mode(c.get("sockoptMode")),
        "sockoptTcpFastOpen": _clean_toggle(c.get("sockoptTcpFastOpen")),
        "sockoptTcpNoDelay": _clean_toggle(c.get("sockoptTcpNoDelay")),
        "sockoptTcpMptcp": _clean_toggle(c.get("sockoptTcpMptcp")),
        "sockoptTcpCongestion": _clean_congestion(c.get("sockoptTcpCongestion")),
        "sockoptTcpKeepAliveIdle": _clean_opt_int(c.get("sockoptTcpKeepAliveIdle"), -1, 86400),
        "sockoptTcpKeepAliveInterval": _clean_opt_int(c.get("sockoptTcpKeepAliveInterval"), -1, 86400),
        "sockoptAcceptProxyProtocol": _clean_toggle(c.get("sockoptAcceptProxyProtocol")),
        "sockoptTcpWindowClamp": _clean_opt_int(c.get("sockoptTcpWindowClamp"), 0, 1048576),
        "sockoptTcpUserTimeout": _clean_opt_int(c.get("sockoptTcpUserTimeout"), 0, 3600000),
        "sockoptTcpMaxSeg": _clean_opt_int(c.get("sockoptTcpMaxSeg"), 536, 8960),
        "sockoptMark": _clean_opt_int(c.get("sockoptMark"), 0, 2147483647),
        "sockoptTproxy": c.get("sockoptTproxy") if c.get("sockoptTproxy") in _GS_TPROXY else "off",
        "sockoptPenetrate": _clean_toggle(c.get("sockoptPenetrate")),
        "sockoptV6Only": _clean_toggle(c.get("sockoptV6Only")),
        "sockoptInterface": _clean_sockopt_name(c.get("sockoptInterface")),
        "sockoptDialerProxy": _clean_sockopt_name(c.get("sockoptDialerProxy")),
        "sockoptDomainStrategy": c.get("sockoptDomainStrategy") if c.get("sockoptDomainStrategy") in _GS_DOMAIN_STRATEGIES else "",
        "sockoptTrustedXForwardedFor": _clean_trusted_proxies(c.get("sockoptTrustedXForwardedFor")),
        "sockoptCustom": _gs_custom_sockopt(c.get("sockoptCustom")),
        "vlessDisableFlow": c.get("vlessDisableFlow") is True,
        "vlessTestseed": _gs_testseed(c.get("vlessTestseed")),
        "tlsMaxVersion": c.get("tlsMaxVersion") if c.get("tlsMaxVersion") in ("1.2", "1.3") else "",
        "tlsCipherSuites": (
            c.get("tlsCipherSuites").strip()
            if isinstance(c.get("tlsCipherSuites"), str) and len(c.get("tlsCipherSuites").strip()) <= 2048
            and not re.search(r"[\x00-\x1f\x7f]", c.get("tlsCipherSuites"))
            else ""
        ),
        "tlsMasterKeyLog": _clean_gs_path(c.get("tlsMasterKeyLog")),
        "tlsCurvePreferences": [x for x in (c.get("tlsCurvePreferences") or []) if x in _GS_CURVES] if isinstance(c.get("tlsCurvePreferences"), list) else [],
        "realityMasterKeyLog": _clean_gs_path(c.get("realityMasterKeyLog")),
        "realityLimitFallbackUpload": _gs_shape(c.get("realityLimitFallbackUpload")),
        "realityLimitFallbackDownload": _gs_shape(c.get("realityLimitFallbackDownload")),
        "allocateStrategy": allocate,
        "allocateRefresh": _clean_opt_int(c.get("allocateRefresh"), 1, 1440) if allocate != "default" else None,
        "allocateConcurrency": _clean_opt_int(c.get("allocateConcurrency"), 1, 1024) if allocate != "default" else None,
        "muxMode": mux_mode,
        "muxConcurrency": _clean_opt_int(c.get("muxConcurrency"), 1, 128) if mux_mode == "on" else None,
        "xmuxMode": "on" if xmux_on else "default",
        "xmuxMaxConcurrency": _clean_xmux_range(c.get("xmuxMaxConcurrency"), _XMUX_DEFAULTS["maxConcurrency"]) if xmux_on else _XMUX_DEFAULTS["maxConcurrency"],
        "xmuxMaxConnections": _clean_xmux_range(c.get("xmuxMaxConnections"), _XMUX_DEFAULTS["maxConnections"]) if xmux_on else _XMUX_DEFAULTS["maxConnections"],
        "xmuxCMaxReuseTimes": _clean_xmux_range(c.get("xmuxCMaxReuseTimes"), _XMUX_DEFAULTS["cMaxReuseTimes"]) if xmux_on else _XMUX_DEFAULTS["cMaxReuseTimes"],
        "xmuxHMaxRequestTimes": _clean_xmux_range(c.get("xmuxHMaxRequestTimes"), _XMUX_DEFAULTS["hMaxRequestTimes"]) if xmux_on else _XMUX_DEFAULTS["hMaxRequestTimes"],
        "xmuxHMaxReusableSecs": _clean_xmux_range(c.get("xmuxHMaxReusableSecs"), _XMUX_DEFAULTS["hMaxReusableSecs"]) if xmux_on else _XMUX_DEFAULTS["hMaxReusableSecs"],
        "xmuxHKeepAlivePeriod": (keep_alive if keep_alive is not None else _XMUX_DEFAULTS["hKeepAlivePeriod"]) if xmux_on else _XMUX_DEFAULTS["hKeepAlivePeriod"],
    }


def reserved_ports(env: dict | None = None) -> set[int]:
    out = {22, 53, 80, 443, 5667, 10085, NGINX_FALLBACK_HTTP, NGINX_FALLBACK_H2C,
           REALITY_XHTTP_LOOPBACK_PORT, FRONT_TLS_LOOPBACK_PORT,
           DEFAULT_VMESS_TCP_TLS_PORT, DEFAULT_VMESS_TCP_PLAIN_PORT}
    out.update(DEFAULT_FRONT_TLS_PORTS)
    out.update(DEFAULT_FRONT_PLAIN_PORTS)
    for base in KINDS.values():
        for idx in PROTO_INDEX.values():
            out.add(base + idx)
    try:
        fp = front_ports(env)
        for v in fp.values():
            for x in (v if isinstance(v, (list, tuple)) else [v]):
                try:
                    out.add(int(x))
                except Exception:
                    pass
    except Exception:
        pass
    try:
        out.add(int((env or _env_values()).get("AGENT_PORT") or 0))
    except Exception:
        pass
    out.discard(0)
    return out


SHARED_TRANSPORTS = {"ws", "httpupgrade", "xhttp"}
REALITY_TRANSPORTS = {"tcp", "xhttp", "grpc"}
SHARED_LOOPBACK_BASE = 32000
_SID_RE = re.compile(r"^(?:[0-9a-f]{2}){4,8}$")
_DEST_RE = re.compile(r"^[a-z0-9.-]{1,253}:\d{1,5}$")
_SNI_RE = re.compile(r"^[a-z0-9.-]{1,253}$")


def _builtin_paths() -> set[str]:
    out: set[str] = set()
    for per in FRONT_PATHS.values():
        out.update(per.values())
    for p in PROTOS:
        out.add(f"/{p}")
    return out


def _shared_front(c: dict, fp: dict) -> bool:
    if c.get("security") == "tls":
        return c["port"] in [int(x) for x in fp.get("tls") or []]
    if c.get("security") in ("ntls", "none", ""):
        return c["port"] in [int(x) for x in fp.get("plain") or []]
    return False


def custom_configs_detailed(policy: dict | None, env: dict | None = None) -> tuple[list[dict], dict[str, str]]:
    reserved = reserved_ports(env)
    front_env = _env_values() if env is None else env
    nginx_ports = {
        key: {int(token) for token in str(front_env.get(variable) or "").replace(",", " ").split() if token.isdecimal()}
        for key, variable in (("tls", "NGINX_TLS_PORTS"), ("ntls", "NGINX_PLAIN_PORTS"))
    }
    try:
        fp = front_ports(env)
    except Exception:
        fp = {"tls": list(DEFAULT_FRONT_TLS_PORTS), "plain": list(DEFAULT_FRONT_PLAIN_PORTS)}
    builtin = _builtin_paths()
    dedicated: dict[int, str] = {}
    shared_keys: dict[tuple[int, str], str] = {}
    seen_ids: set[str] = set()
    ok: list[dict] = []
    errors: dict[str, str] = {}
    for c in (policy or {}).get("customConfigs") or []:
        if not isinstance(c, dict) or not c.get("enabled", True):
            continue
        cid = str(c.get("id") or "")
        proto = str(c.get("protocol") or "").lower()
        transport = str(c.get("transport") or "").lower()
        security = str(c.get("security") or "tls").lower()
        try:
            port = int(c.get("port") or 0)
        except Exception:
            port = 0
        name = str(c.get("name") or cid)
        key = cid or name
        if not _CFG_ID_RE.match(cid) or cid in seen_ids:
            errors[key] = f"config {name!r}: invalid or duplicate id"
            continue
        if proto not in PROTOS or transport not in CUSTOM_TRANSPORTS:
            errors[cid] = f"config {name!r}: unsupported {proto}/{transport}"
            continue
        if not (1 <= port <= 65535):
            errors[cid] = f"config {name!r}: port {port} is out of range"
            continue
        entry = {**c, "id": cid, "protocol": proto, "transport": transport, "security": security, "port": port}
        xmode = str(c.get("xhttpMode") or "auto").strip().lower()
        entry["xhttpMode"] = xmode if transport == "xhttp" and xmode in CUSTOM_XHTTP_MODES else "auto"
        entry["headerHost"] = "" if transport == "tcp" else _clean_header_host(c.get("headerHost"))
        try:
            entry["advancedTransport"] = validated_transport_options(
                transport, c.get("advancedTransport") or {}, entry["xhttpMode"], security,
            )
        except ValueError as exc:
            errors[cid] = str(exc)
            continue
        entry["grpcMultiMode"] = c.get("grpcMultiMode") is not False
        if proto == "vless":
            enc = _clean_secret(c.get("vlessEncryption"))
            dec = _clean_secret(c.get("vlessDecryption"))
            entry["vlessEncryption"] = enc if enc and dec else ""
            entry["vlessDecryption"] = dec if enc and dec else ""
        else:
            entry["vlessEncryption"] = ""
            entry["vlessDecryption"] = ""
        entry.update(_custom_core_fields(c, transport, proto))
        if security == "reality":
            if transport not in REALITY_TRANSPORTS:
                errors[cid] = f"config {name!r}: REALITY requires TCP, xHTTP or gRPC"
                continue
            dest = str(c.get("realityDest") or "").strip().lower()
            names = [str(x).strip().lower() for x in c.get("realityServerNames") or [] if _SNI_RE.match(str(x).strip().lower())]
            if not _DEST_RE.match(dest) or not names:
                errors[cid] = f"config {name!r}: REALITY needs a dest host:port and at least one serverName"
                continue
            sids = [str(x).strip().lower() for x in c.get("realityShortIds") or []]
            bad = [x for x in sids if not _SID_RE.match(x)]
            if bad:
                errors[cid] = f"config {name!r}: invalid shortId {bad[0]!r}"
                continue
            entry.update(realityDest=dest, realityServerNames=names, realityShortIds=sids)
        direct_frontend = entry.get("directFrontend") is True
        if direct_frontend and not any(port in ports for ports in nginx_ports.values()):
            errors[cid] = f"Port {port} is not exclusively managed by the node's Nginx frontend"
            continue
        nginx_shared = not direct_frontend and port in nginx_ports.get(security, set())
        shared = not direct_frontend and (nginx_shared or (security != "reality" and _shared_front(entry, fp)))
        tls_override = entry["advancedTransport"].get("inbound", {}).get("tlsSettings", {})
        if shared and tls_override:
            errors[cid] = "Inbound TLS settings require a dedicated TLS listener"
            continue
        if tls_override.get("maxVersion") == "1.2" and (c.get("echMode") == "node" or tls_override.get("minVersion", c.get("tlsMinVersion")) == "1.3"):
            errors[cid] = "This listener requires TLS 1.3"
            continue
        if shared:
            path = str(c.get("path") or "").strip()
            if port in dedicated:
                errors[cid] = f"Port {port} is reserved by an exclusive Xray profile"
                continue
            if transport not in SHARED_TRANSPORTS:
                errors[cid] = f"config {name!r}: port {port} is shared with the built-in front; only WS, HTTPUpgrade or xHTTP can share it by path"
                continue
            if not path.startswith("/") or path in builtin or (nginx_shared and (
                not re.fullmatch(r"/[a-zA-Z0-9._/-]{1,200}", path) or "//" in path or
                any(part in (".", "..") for part in path.split("/")) or
                any(path.startswith(existing + "/") for existing in builtin) or
                path.startswith(("/.well-known/", "/cdn/", "/rpc/", "/static/")) or path == "/health"
            )):
                errors[cid] = f"config {name!r}: path {path or '(empty)'} is used by the built-in front on port {port}"
                continue
            other = shared_keys.get((port, path))
            if other:
                errors[cid] = f"config {name!r}: port {port} path {path} is already routed to config {other!r}"
                continue
            shared_keys[(port, path)] = name
            entry["shared"] = True
            entry["nginxShared"] = nginx_shared
        else:
            if port in reserved and not direct_frontend:
                errors[cid] = f"config {name!r}: port {port} is used by the node's built-in services"
                continue
            if port in dedicated:
                errors[cid] = f"config {name!r}: port {port} already used by config {dedicated[port]!r}"
                continue
            if any(shared_port == port for shared_port, _ in shared_keys):
                errors[cid] = f"Port {port} is already used by shared profiles"
                continue
            dedicated[port] = name
            entry["shared"] = False
        seen_ids.add(cid)
        ok.append(entry)
    nxt = SHARED_LOOPBACK_BASE
    taken = reserved | set(dedicated)
    for e in sorted((x for x in ok if x["shared"]), key=lambda x: x["id"]):
        while nxt in taken:
            nxt += 1
        e["listenPort"] = nxt
        taken.add(nxt)
    return ok, errors


def custom_configs(policy: dict | None, env: dict | None = None) -> tuple[list[dict], list[str]]:
    ok, errors = custom_configs_detailed(policy, env)
    return ok, list(errors.values())


def _custom_sniffing(c: dict, sniff: bool, gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    dest = list(c.get("sniffingDestOverride") or gs["sniffingDest"] or _CUSTOM_SNIFF_DEFAULT)
    mode = c.get("sniffingMode") or "default"
    global_mode = gs["sniffingMode"]
    if mode == "off" or (mode == "default" and global_mode == "off"):
        return {"enabled": False, "destOverride": dest}
    if mode == "on":
        enabled = True
    elif global_mode == "on":
        enabled = True
    else:
        enabled = bool(sniff)
    out: dict = {"enabled": enabled, "destOverride": dest}
    for field, key, global_key in (
        ("sniffingMetadataOnly", "metadataOnly", "sniffingMetadataOnly"),
        ("sniffingRouteOnly", "routeOnly", "sniffingRouteOnly"),
    ):
        toggle = c.get(field) or "default"
        if toggle == "on":
            out[key] = True
        elif toggle == "off":
            out[key] = False
        elif gs[global_key]:
            out[key] = True
    domains = c.get("sniffingDomainsExcluded") or gs["sniffingDomainsExcluded"]
    if domains:
        out["domainsExcluded"] = list(domains)
    ips = c.get("sniffingIpsExcluded") or gs["sniffingIpsExcluded"]
    if ips:
        out["ipsExcluded"] = list(ips)
    return out


def _custom_sockopt(c: dict, gs: dict | None = None) -> dict | None:
    gs = gs or _global_xray({})
    mode = c.get("sockoptMode") or "default"
    if mode == "off":
        return None
    out = _base_sockopt(gs)
    if mode != "custom":
        return out
    for field, key in (
        ("sockoptTcpFastOpen", "tcpFastOpen"),
        ("sockoptAcceptProxyProtocol", "acceptProxyProtocol"),
        ("sockoptTcpNoDelay", "tcpNoDelay"),
        ("sockoptTcpMptcp", "tcpMptcp"),
        ("sockoptV6Only", "V6Only"),
        ("sockoptPenetrate", "penetrate"),
    ):
        toggle = c.get(field) or "default"
        if toggle == "on":
            out[key] = True
        elif toggle == "off":
            out[key] = False
    congestion = _clean_congestion(c.get("sockoptTcpCongestion"))
    if congestion:
        out["tcpcongestion"] = congestion
    for field, key in (
        ("sockoptTcpKeepAliveIdle", "tcpKeepAliveIdle"),
        ("sockoptTcpKeepAliveInterval", "tcpKeepAliveInterval"),
        ("sockoptTcpWindowClamp", "tcpWindowClamp"),
        ("sockoptTcpUserTimeout", "tcpUserTimeout"),
        ("sockoptTcpMaxSeg", "tcpMaxSeg"),
        ("sockoptMark", "mark"),
    ):
        value = c.get(field)
        if type(value) is int:
            out[key] = value
    tproxy = c.get("sockoptTproxy")
    if tproxy in ("redirect", "tproxy"):
        out["tproxy"] = tproxy
    elif tproxy == "off":
        out.pop("tproxy", None)
    for field, key in (("sockoptInterface", "interface"), ("sockoptDialerProxy", "dialerProxy"),
                       ("sockoptDomainStrategy", "domainStrategy")):
        value = c.get(field)
        if isinstance(value, str) and value:
            out[key] = value
    trusted = c.get("sockoptTrustedXForwardedFor") or []
    if trusted:
        out["trustedXForwardedFor"] = list(trusted)
    custom = c.get("sockoptCustom") or []
    if custom:
        out["customSockopt"] = copy.deepcopy(custom)
    return out


def _custom_allocate(c: dict) -> dict | None:
    strategy = c.get("allocateStrategy") or "default"
    if strategy not in ("always", "random"):
        return None
    out: dict = {"strategy": strategy}
    for field, key in (("allocateRefresh", "refresh"), ("allocateConcurrency", "concurrency")):
        value = c.get(field)
        if isinstance(value, int) and not isinstance(value, bool):
            out[key] = value
    return out


def _custom_stream(c: dict, tls: tuple[str, str] | None, reality_key: str = "", ech_server_keys: str = "",
                   gs: dict | None = None) -> dict:
    gs = gs or _global_xray({})
    transport = c["transport"]
    path = str(c.get("path") or "").strip()
    hh = _clean_header_host(c.get("headerHost"))
    if transport == "ws":
        ws: dict = {"path": path or "/", "headers": {}}
        heartbeat = c.get("wsHeartbeatPeriod")
        if type(heartbeat) is int and 0 <= heartbeat <= 600:
            ws["heartbeatPeriod"] = heartbeat
        if hh:
            ws["host"] = hh
        stream = {"network": "ws", "wsSettings": ws}
    elif transport == "httpupgrade":
        hu: dict = {"path": path or "/"}
        if hh:
            hu["host"] = hh
        stream = {"network": "httpupgrade", "httpupgradeSettings": hu}
    elif transport == "grpc":
        stream = {
            "network": "grpc",
            "grpcSettings": {
                "serviceName": path.lstrip("/") or "grpc",
                "multiMode": c.get("grpcMultiMode") is not False,
            },
        }
    elif transport == "xhttp":
        xh: dict = {"path": path or "/", "mode": c.get("xhttpMode") if c.get("xhttpMode") in CUSTOM_XHTTP_MODES else "auto"}
        if hh:
            xh["host"] = hh
        extra = {}
        buffered = c.get("xhttpBufferedPosts")
        header_limit = c.get("xhttpHeaderBytes")
        if type(buffered) is int and 1 <= buffered <= 512 and xh["mode"] in ("auto", "packet-up"):
            extra["scMaxBufferedPosts"] = buffered
        if type(header_limit) is int and 1024 <= header_limit <= 1048576:
            extra["serverMaxHeaderBytes"] = header_limit
        if c.get("xhttpSseHeader") in ("on", "off"):
            extra["noSSEHeader"] = c["xhttpSseHeader"] == "off"
        if extra:
            xh["extra"] = extra
        stream = {"network": "xhttp", "xhttpSettings": xh}
    else:
        stream = {"network": "tcp", "tcpSettings": {"header": {"type": "none"}}}
    options = c.get("advancedTransport") or {}
    settings = stream[f"{transport}Settings"]
    inbound = {**options.get("shared", {}), **options.get("inbound", {})}
    inbound.pop("fallbacks", None)
    inbound.pop("reverseProxy", None)
    inbound.pop("externalProxy", None)
    finalmask = inbound.pop("finalmask", None)
    if finalmask:
        stream["finalmask"] = finalmask
    socket_override = inbound.pop("sockopt", {})
    tls_override = inbound.pop("tlsSettings", {})
    reality_override = inbound.pop("realitySettings", {})
    if transport == "xhttp" and inbound:
        settings["extra"] = {**settings.get("extra", {}), **inbound}
    else:
        settings.update(inbound)
    sockopt = _custom_sockopt(c, gs)
    if sockopt is not None or socket_override:
        stream["sockopt"] = {**(sockopt or {}), **socket_override}
    if c.get("shared"):
        return stream
    if c.get("security") == "reality" and reality_key:
        stream["security"] = "reality"
        stream["realitySettings"] = {
            "show": False,
            "dest": c["realityDest"],
            "xver": reality_override.get("xver", 0),
            "serverNames": c["realityServerNames"],
            "privateKey": reality_key,
            "shortIds": c.get("realityShortIds") or [],
        }
        versions = {}
        for option, field in (("realityMinClientVersion", "minClientVer"), ("realityMaxClientVersion", "maxClientVer")):
            version = str(c.get(option) or "")
            if re.fullmatch(r"\d{1,3}\.\d{1,3}\.\d{1,3}", version):
                values = tuple(map(int, version.split(".")))
                if max(values) <= 255:
                    versions[field] = values
        if versions.get("minClientVer", (0, 0, 0)) <= versions.get("maxClientVer", (255, 255, 255)):
            stream["realitySettings"].update({key: ".".join(map(str, parts)) for key, parts in versions.items()})
        seed = str(c.get("realityMldsaSeed") or "")
        verify = str(c.get("realityMldsaVerify") or "")
        if re.fullmatch(r"[A-Za-z0-9_-]{43}", seed) and re.fullmatch(r"[A-Za-z0-9_-]{2603}", verify):
            stream["realitySettings"]["mldsa65Seed"] = seed
        tolerance = c.get("realityMaxTimeDiff")
        if type(tolerance) is int and 0 <= tolerance <= 300000:
            stream["realitySettings"]["maxTimeDiff"] = tolerance
        key_log = c.get("realityMasterKeyLog") or gs["realityMasterKeyLog"]
        if key_log:
            stream["realitySettings"]["masterKeyLog"] = key_log
        for field, global_key in (("realityLimitFallbackUpload", "realityFallbackUpload"),
                                  ("realityLimitFallbackDownload", "realityFallbackDownload")):
            shape = c.get(field) or gs[global_key]
            if shape:
                stream["realitySettings"][field] = dict(shape)
        for key, value in reality_override.items():
            if key != "xver":
                stream["realitySettings"][key] = value
        return stream
    if c.get("security") == "tls" and tls and tls[0] and tls[1]:
        alpn = ["h2"] if transport == "grpc" else (["http/1.1"] if transport in ("ws", "httpupgrade") else ["h2", "http/1.1"])
        stream["security"] = "tls"
        profile_min = c.get("tlsMinVersion") if c.get("tlsMinVersion") in ("1.2", "1.3") else ""
        profile_max = c.get("tlsMaxVersion") if c.get("tlsMaxVersion") in ("1.2", "1.3") else ""
        min_version = profile_min or gs["tlsMinVersion"]
        max_version = profile_max or gs["tlsMaxVersion"]
        if min_version == "1.3":
            max_version = "1.3"
        elif max_version == "1.2":
            max_version = "1.2"
        else:
            max_version = "1.3"
        cipher_suites = c.get("tlsCipherSuites") or gs["tlsCipherSuites"] or TLS12_256_SUITES
        tls_settings: dict = {
            "alpn": alpn,
            "minVersion": min_version,
            "maxVersion": max_version,
            "cipherSuites": cipher_suites,
            "certificates": [{"certificateFile": tls[0], "keyFile": tls[1]}],
        }
        curves = c.get("tlsCurvePreferences") or gs["tlsCurvePreferences"]
        if curves:
            tls_settings["curvePreferences"] = list(curves)
        key_log = c.get("tlsMasterKeyLog") or gs["tlsMasterKeyLog"]
        if key_log:
            tls_settings["masterKeyLog"] = key_log
        reject = c.get("tlsRejectUnknownSni")
        if reject in ("on", "off"):
            tls_settings["rejectUnknownSni"] = reject == "on"
        elif gs["tlsRejectUnknownSni"]:
            tls_settings["rejectUnknownSni"] = True
        resumption = c.get("tlsSessionResumption")
        if resumption in ("on", "off"):
            tls_settings["enableSessionResumption"] = resumption == "on"
        elif gs["tlsSessionResumption"]:
            tls_settings["enableSessionResumption"] = True
        tls_settings.update(tls_override)
        if ech_server_keys:
            tls_settings.update(minVersion="1.3", maxVersion="1.3", echServerKeys=ech_server_keys)
        stream["tlsSettings"] = tls_settings
    return stream


def _reality_private(env: dict | None = None) -> tuple[str, list[str]]:
    try:
        hops = reality_settings(env)
    except Exception:
        hops = None
    if not hops:
        return "", []
    return hops["tcp"]["privateKey"], list(hops["tcp"]["shortIds"])


def _local_ech_key(config_id: str, public_config: str) -> str:
    if not hasattr(os, "O_NOFOLLOW"):
        return ""
    try:
        fd = os.open(ECH_KEY_DIR / f"{config_id}.key", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as key_file:
            info = os.fstat(key_file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
                return ""
            value = key_file.read(4097).decode("ascii").strip()
    except (OSError, ValueError):
        return ""
    return _matching_ech_key(value, public_config)


def _matching_ech_key(value: str, public_config: str) -> str:
    if len(value) > 4096 or len(public_config) > 2048:
        return ""
    try:
        key_data = base64.b64decode(value, validate=True)
        public_data = base64.b64decode(public_config, validate=True)
    except ValueError:
        return ""
    public_records = bytearray()
    cursor = 0
    while cursor < len(key_data):
        key_size = int.from_bytes(key_data[cursor:cursor + 2], "big")
        cursor += 2 + key_size
        if not key_size or cursor + 2 > len(key_data):
            return ""
        config_size = int.from_bytes(key_data[cursor:cursor + 2], "big")
        start = cursor + 2
        cursor = start + config_size
        if not config_size or cursor > len(key_data):
            return ""
        public_records.extend(key_data[start:cursor])
    return value if public_records and public_data == len(public_records).to_bytes(2, "big") + public_records else ""


def custom_inbounds(users: list[dict], policy: dict | None, sniff: bool = False, errors: dict | None = None) -> list[dict]:
    cfgs, validation_errors = custom_configs_detailed(policy)
    gs = _global_xray(policy)
    vision = _vision_enabled(gs)
    if errors is not None:
        errors.update(validation_errors)
    if not cfgs:
        return []
    tls = cert_paths()
    rkey, rsids = ("", [])
    if any(c["security"] == "reality" for c in cfgs):
        rkey, rsids = _reality_private()
    out: list[dict] = []
    by_profile = {config["id"]: config for config in cfgs}
    occupied_ports = {config.get("listenPort", config["port"]) for config in cfgs}
    for c in cfgs:
        if c["security"] == "reality":
            if not rkey:
                if errors is not None:
                    errors[c["id"]] = f"config {c.get('name')!r}: REALITY keys are not generated on this node yet"
                continue
            if not c.get("realityShortIds"):
                c = {**c, "realityShortIds": rsids}
        elif c["security"] == "tls" and not c.get("shared") and not (tls and tls[0]):
            if errors is not None:
                errors[c["id"]] = f"config {c.get('name')!r}: the node has no TLS certificate yet"
            continue
        ech_server_keys = ""
        if c["security"] == "tls" and c.get("echMode") == "node":
            if not c.get("shared"):
                public = str(c.get("echConfigList") or "")
                managed = str(c.get("echServerKey") or "")
                ech_server_keys = _matching_ech_key(managed, public) if managed else _local_ech_key(c["id"], public)
            if not ech_server_keys:
                if errors is not None:
                    errors[c["id"]] = "Node ECH requires a dedicated TLS port and a matching root-only ECH key for this profile"
                continue
        clients: list[dict] = []
        for u in users:
            if str(u.get("protocol") or "").lower() != c["protocol"]:
                continue
            if c["id"] not in [str(x) for x in (u.get("configIds") or [])]:
                continue
            entry = _client(u, c["protocol"])
            if not entry:
                continue
            entry = dict(entry)
            entry["level"] = _user_level(u)
            if c["protocol"] == "vless":
                flow = _wanted_flow(u, c["protocol"]) if vision and not c.get("vlessDisableFlow") else ""
                entry["flow"] = ""
                raw_http = ((c.get("advancedTransport") or {}).get("shared", {}).get("header") or {}).get("type") == "http"
                if not raw_http and c["transport"] == "tcp" and c["security"] in ("reality", "tls"):
                    if c["security"] == "reality":
                        entry["level"] = REALITY_TCP_USER_LEVEL
                    if flow in ("xtls-rprx-vision", "xtls-rprx-vision-udp443"):
                        entry["flow"] = "xtls-rprx-vision"
            clients.append(entry)
        options = c.get("advancedTransport") or {}
        reverse = options.get("inbound", {}).get("reverseProxy")
        if reverse:
            listen_port = reverse["listenPort"]
            if (c["protocol"] != "vless" or c["transport"] not in ("tcp", "ws", "xhttp") or c["security"] == "ntls"
                    or c.get("shared") or len(clients) != 1 or listen_port in occupied_ports):
                if errors is not None:
                    errors[c["id"]] = "Reverse proxy requires one assigned VLESS account, dedicated TLS or REALITY, and a free loopback port"
                continue
            occupied_ports.add(listen_port)
            clients[0]["reverse"] = {"tag": f"reverse-out-{c['id']}"}
            out.append({
                "tag": f"reverse-entry-{c['id']}", "listen": "127.0.0.1", "port": listen_port,
                "protocol": "dokodemo-door",
                "settings": {"address": reverse["targetHost"], "port": reverse["targetPort"], "network": "tcp"},
            })
        settings: dict = {"clients": clients}
        if c["protocol"] == "vless":
            settings["decryption"] = _clean_secret(c.get("vlessDecryption")) or "none"
            seed = c.get("vlessTestseed") or gs["vlessTestseed"]
            if seed:
                settings["testseed"] = list(seed)
        elif c["protocol"] == "vmess":
            settings["disableInsecureEncryption"] = False
        fallback_rules = options.get("inbound", {}).get("fallbacks") or []
        if fallback_rules:
            raw_header = options.get("shared", {}).get("header", {}).get("type")
            if (c["protocol"] not in ("vless", "trojan") or c["transport"] != "tcp" or c["security"] == "ntls"
                    or _clean_secret(c.get("vlessDecryption")) or raw_header == "http"):
                if errors is not None:
                    errors[c["id"]] = "Fallbacks require VLESS or Trojan on raw TCP with TLS or REALITY and VLESS encryption off"
            else:
                routes = {}
                for rule in fallback_rules:
                    target = by_profile.get(rule.get("profile"))
                    port = rule.get("port")
                    match = (rule.get("name", "").lower(), rule.get("alpn", ""), rule.get("path", ""))
                    if port is not None:
                        valid = port != c["port"] and port not in occupied_ports
                    else:
                        valid = bool(target and target["security"] == "ntls" and not target.get("shared"))
                        port = target["port"] if valid else None
                    if not valid or match in routes:
                        if errors is not None:
                            errors[c["id"]] = "Fallback target is unavailable, loops to an Xray listener, or has a duplicate match"
                        continue
                    routes[match] = {"name": match[0], "alpn": match[1], "path": match[2],
                                     "dest": "127.0.0.1:" + str(port), "xver": 0}
                if routes:
                    settings["fallbacks"] = list(routes.values())
        shared = bool(c.get("shared"))
        inbound = {
            "tag": f"cfg-{c['id']}",
            "listen": "127.0.0.1" if shared else "0.0.0.0",
            "port": c["listenPort"] if shared else c["port"],
            "protocol": c["protocol"],
            "settings": settings,
            "streamSettings": _custom_stream(c, tls, rkey, ech_server_keys, gs),
            "sniffing": _custom_sniffing(c, sniff, gs),
            "_shared": {"port": c["port"], "path": c.get("path"), "security": c["security"], "nginx": c.get("nginxShared")} if shared else None,
        }
        allocate = _custom_allocate(c)
        if allocate is not None:
            inbound["allocate"] = allocate
        out.append(inbound)
    return out


def attach_shared_fallbacks(inbounds: list[dict], errors: dict | None = None) -> list[dict]:
    fronts = {}
    for i in inbounds:
        tag = str(i.get("tag") or "")
        if tag.startswith("front-tls-"):
            fronts[("tls", int(tag.rsplit("-", 1)[-1]))] = i
        elif tag.startswith("front-plain-"):
            fronts[("ntls", int(tag.rsplit("-", 1)[-1]))] = i
    keep: list[dict] = []
    for i in inbounds:
        meta = i.pop("_shared", None)
        if not meta:
            keep.append(i)
            continue
        if meta.get("nginx"):
            i["streamSettings"].setdefault("sockopt", {})["trustedXForwardedFor"] = [TRUSTED_PROXY_HEADER]
            keep.append(i)
            continue
        front = fronts.get((meta["security"], meta["port"]))
        if not front:
            if errors is not None:
                errors[i["tag"][4:]] = f"port {meta['port']} front is not active on this node"
            continue
        fb = front.setdefault("settings", {}).setdefault("fallbacks", [])
        fb.insert(0, {"path": meta["path"], "dest": "127.0.0.1:" + str(i["port"]), "xver": 1})
        _accept_proxy(i.setdefault("streamSettings", {}))
        keep.append(i)
    return keep


def write(users: list[dict] | None, policy: dict | None = None, *,
          validate: Callable[[pathlib.Path], tuple[bool, str]] | None = None) -> bool:
    """Render the config to disk. Returns True when the file changed."""
    cfg = build(users, policy)
    CFG.parent.mkdir(parents=True, exist_ok=True)
    new = json.dumps(cfg, indent=2)
    try:
        if CFG.is_file() and CFG.read_text() == new:
            CFG.chmod(0o600)
            return False
    except Exception:
        pass
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=CFG.parent, suffix=".json", mode="w", encoding="utf-8", delete=False) as handle:
            temp = pathlib.Path(handle.name)
            handle.write(new)
        if validate is not None:
            ok, detail = validate(temp)
            if not ok:
                raise ValueError(detail or "Xray rejected the generated configuration")
        temp.replace(CFG)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)
    return True
