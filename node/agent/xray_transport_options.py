import json
import re
from pathlib import Path

from .finalmask import valid_finalmask

_SCHEMA = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
_FINGERPRINTS = {
    "chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq",
    "random", "randomized", "randomizednoalpn", "unsafe",
    "hellofirefox_148", "hellochrome_131", "hellochrome_133", "hellochrome_155", "hellosafari_26_3",
}
_ALPN = {"h3", "h2", "http/1.1"}
_TOKEN = re.compile(r"[A-Za-z0-9!#$%&'*+.^_\x60|~-]+")
_RESERVED_HEADER = re.compile(r"(?:authorization|cookie|set-cookie|connection|content-length|transfer-encoding|upgrade|proxy-.+|x-forwarded-.+|forwarded|sec-websocket-.+|__proto__|constructor|prototype)", re.IGNORECASE)


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and not re.search(r"[\x00-\x1f\x7f]", value)


def _bounds(value):
    if type(value) is int:
        return [value]
    if isinstance(value, str) and re.fullmatch(r"\d{1,9}(?:-\d{1,9})?", value, re.ASCII):
        return list(map(int, value.split("-")))
    return []


def _valid_external_proxy(value):
    if not isinstance(value, list) or len(value) > 8:
        return False
    for entry in value:
        if not isinstance(entry, dict) or not isinstance(entry.get("dest"), str) or not entry["dest"].strip():
            return False
        if "forceTls" in entry and entry["forceTls"] not in ("same", "tls", "none"):
            return False
        if "port" in entry and not (type(entry["port"]) is int and 1 <= entry["port"] <= 65535):
            return False
        if "fingerprint" in entry and entry["fingerprint"] not in _FINGERPRINTS:
            return False
        if "alpn" in entry and not (isinstance(entry["alpn"], list) and len(entry["alpn"]) <= 3 and all(item in _ALPN for item in entry["alpn"])):
            return False
        pins = entry.get("pinnedPeerCertSha256")
        if "pinnedPeerCertSha256" in entry and not (isinstance(pins, list) and len(pins) <= 8 and all(isinstance(item, str) for item in pins)):
            return False
        if "vlessRoute" in entry and not _bounds(entry["vlessRoute"]):
            return False
        if "allowInsecure" in entry and type(entry["allowInsecure"]) is not bool:
            return False
    return True


def _check(value, rule, path):
    kind, *args = rule
    error = "Invalid Xray transport field " + path
    if kind == "object":
        _check_object(value, args[0], path)
        if path.endswith(".inbound.reverseProxy") and (
            not {"listenPort", "targetPort", "targetHost"} <= value.keys() or ":" in value["targetHost"]
        ):
            raise ValueError(error)
        if path.endswith(".finalmask") and not valid_finalmask(value):
            raise ValueError(error)
        if path.endswith(".externalProxy") and not _valid_external_proxy(value):
            raise ValueError(error)
        if path.endswith(".tlsSettings") and value.get("minVersion") == "1.3" and value.get("maxVersion") == "1.2":
            raise ValueError(error)
        if path.endswith(".outbound.xmux") and all(max(_bounds(value.get(field)), default=0) > 0 for field in ("maxConcurrency", "maxConnections")):
            raise ValueError(error)
        if re.search(r"\.inbound\.fallbacks\.\d+$", path) and ("profile" in value) == ("port" in value):
            raise ValueError(error)
        if path.endswith(".outbound.downloadSettings") and not (
            "address" in value and "port" in value and value.get("network") == "xhttp"
            and ("tlsSettings" not in value or value.get("security") == "tls")
        ):
            raise ValueError(error)
        if path.endswith(".shared.header") and not (value.get("type") == "http" or value == {"type": "none"}):
            raise ValueError(error)
        return
    if kind == "list":
        if not isinstance(value, list) or not 0 < len(value) <= args[1]:
            raise ValueError(error)
        for index, item in enumerate(value):
            _check(item, args[0], f"{path}.{index}")
        return
    if kind in ("headers", "rawHeaders"):
        if not isinstance(value, dict) or len(value) > args[0]:
            raise ValueError(error)
        for key, item in value.items():
            if len(key) > 64 or not _TOKEN.fullmatch(key) or _RESERVED_HEADER.fullmatch(key) or (kind == "headers" and key.lower() == "host"):
                raise ValueError(error)
            _check(item, ["list", ["text", 256], 8] if kind == "rawHeaders" else ["text", 256], path)
        return
    if kind == "range":
        parts = _bounds(value)
        valid = bool(parts) and parts == sorted(parts) and all(args[0] <= item <= args[1] for item in parts)
    elif kind == "int":
        valid = type(value) is int and args[0] <= value <= args[1]
    elif kind == "bool":
        valid = type(value) is bool
    elif kind == "sockvalue":
        valid = (type(value) is int and -2147483648 <= value <= 2147483647) or _text(value, 256)
    elif kind == "boolint":
        valid = type(value) is bool or (type(value) is int and 0 <= value <= 2147483647)
    elif kind == "json":
        valid = isinstance(value, dict)
    elif kind == "enum":
        valid = value in args
    else:
        valid = _text(value, args[0])
        if valid and kind == "token":
            valid = bool(_TOKEN.fullmatch(value)) and not _RESERVED_HEADER.fullmatch(value)
        elif valid and kind == "profile":
            valid = bool(re.fullmatch(r"[A-Za-z0-9_-]{4,64}", value))
        elif valid and kind == "hostname":
            valid = bool(re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", value, re.IGNORECASE))
        elif valid and kind == "authority":
            valid = bool(re.fullmatch(r"[a-z0-9.-]+(?::[0-9]{1,5})?", value, re.IGNORECASE))
        elif valid and kind == "path":
            valid = bool(re.fullmatch(r"/[!-~]*", value)) and not value.startswith("//")
    if not valid:
        raise ValueError(error)


def _check_object(value, entries, prefix):
    if not isinstance(value, dict):
        raise ValueError("Expected an Xray JSON object at " + prefix)
    for key, item in value.items():
        if key not in entries:
            raise ValueError("Unsupported Xray transport field " + prefix + "." + key)
        _check(item, entries[key], prefix + "." + key)


def validated_transport_options(transport, value, mode=None, security=None):
    schema = _SCHEMA[transport]
    if len(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) > 6000:
        raise ValueError("Xray transport options exceed the size limit")
    _check_object(value, {
        key: ["object", {**_SCHEMA["common"].get(key, {}), **schema[key]}]
        for key in ("shared", "inbound", "outbound")
    }, "transport")
    if security == "ntls" and any("finalmask" in value.get(direction, {}) for direction in ("shared", "outbound")):
        raise ValueError("FinalMask requires TLS or REALITY")
    if security != "tls" and any("tlsSettings" in value.get(direction, {}) for direction in ("inbound", "outbound")):
        raise ValueError("TLS settings require TLS security")
    if security != "reality" and "realitySettings" in value.get("inbound", {}):
        raise ValueError("REALITY settings require REALITY security")
    shared = value.get("shared", {})
    if security == "reality" and shared.get("header", {}).get("type") == "http":
        raise ValueError("Raw HTTP header is unavailable with REALITY")
    if transport == "xhttp" and mode != "packet-up" and (
        shared.get("uplinkHTTPMethod") in ("GET", "HEAD")
        or shared.get("uplinkDataPlacement") in ("header", "cookie")
    ):
        raise ValueError("The selected xHTTP uplink options require packet-up mode")
    if transport == "xhttp" and mode == "stream-one" and value.get("outbound", {}).get("downloadSettings"):
        raise ValueError("A separate xHTTP download endpoint requires a mode other than stream-one")
    if security == "reality" and transport == "tcp":
        for direction in ("shared", "outbound"):
            masks = (value.get(direction, {}).get("finalmask") or {}).get("tcp") or []
            if any(
                str(mask.get("type") or "").lower() not in ("filter", "proxy-protocol", "sudoku")
                for mask in masks if isinstance(mask, dict)
            ):
                raise ValueError("REALITY TCP listeners only accept filter, proxy-protocol or sudoku TCP masks")
    if transport == "tcp" and shared.get("externalProxy") and shared.get("header", {}).get("type") == "http":
        raise ValueError("Raw HTTP headers cannot be combined with external proxy fronts on a TCP profile")
    return value
