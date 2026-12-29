"""FinalMask helpers shared by the transport-option validator and Xray config builder.

Mirrors the browser-side validation in ``src/lib/xray-transport-options.ts`` and the
share-link projection in ``src/lib/node-configs.ts`` (itself modelled on 3x-ui):

* ``valid_finalmask`` validates a raw ``finalmask`` object (tcp/udp mask lists plus
  ``quicParams``).
* ``drop_server_only_masks`` strips masks that only a listener can apply
  (``filter`` and ``proxy-protocol``) and the listener's xmc allow-list.
* ``client_final_mask`` projects a listener mask for client use and swaps the QUIC
  Brutal rates, because each side sends at its ``brutalUp`` and receives at its
  ``brutalDown``.
"""

import copy
import re

_TCP_TYPES = {"fragment", "sudoku", "header-custom", "xmc", "filter", "proxy-protocol"}
_UDP_TYPES = {
    "salamander", "mkcp-legacy", "header-custom", "xdns", "xicmp", "noise",
    "sudoku", "realm", "udphop", "filter", "turn",
}
_SERVER_ONLY = {"filter", "proxy-protocol"}
_SUDOKU_ASCII = re.compile(r"(?:prefer[_-])?ascii", re.IGNORECASE)
_RANGE_ENTRY = re.compile(r"(\d{1,9})(?:-(\d{1,9}))?", re.ASCII)
_RANGE_FIELD = re.compile(r"\d{1,9}(?:-\d{1,9})?", re.ASCII)


def _byte_length(value):
    return len(value.encode("utf-8"))


def _int_or(value, fallback=0):
    if type(value) is int:
        return value
    if isinstance(value, str) and re.fullmatch(r"\d+", value.strip(), re.ASCII):
        return int(value.strip())
    return fallback


def _fragment_packets(value):
    text = "" if value is None else str(value).strip()
    if not text or text == "tlshello":
        return True
    if not re.fullmatch(r"\d+(?:-\d+)?", text, re.ASCII):
        return False
    return min(int(part) for part in text.split("-")) > 0


def _fragment_ranges(value, allow_zero_min):
    if not isinstance(value, list) or len(value) > 128:
        return False
    for index, entry in enumerate(value):
        if not isinstance(entry, str):
            return False
        match = _RANGE_ENTRY.fullmatch(entry.strip())
        if not match:
            return False
        first = int(match.group(1))
        last = first if match.group(2) is None else int(match.group(2))
        if last > 65535:
            return False
        if not allow_zero_min and index == len(value) - 1 and first <= 0:
            return False
    return True


def _range_bounds(value):
    if type(value) is int:
        return [value]
    if isinstance(value, str) and _RANGE_FIELD.fullmatch(value):
        return [int(part) for part in value.split("-")]
    return []


def _valid_mask(value, layer):
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        return False
    mask_type = value["type"]
    if mask_type not in (_TCP_TYPES if layer == "tcp" else _UDP_TYPES):
        return False
    settings = value.get("settings")
    if settings is None:
        return True
    if not isinstance(settings, dict):
        return False
    s = settings
    if mask_type == "sudoku":
        password = s.get("password")
        password = password if isinstance(password, str) else ""
        size = _byte_length(password)
        if size < 12 or size > 128:
            return False
        if "ascii" in s and s["ascii"] not in ("", None) and not _SUDOKU_ASCII.fullmatch(str(s["ascii"])):
            return False
        return _int_or(s.get("paddingMin")) <= _int_or(s.get("paddingMax"))
    if layer == "tcp":
        if mask_type == "fragment":
            if not _fragment_packets(s.get("packets")):
                return False
            if "lengths" in s and not _fragment_ranges(s["lengths"], False):
                return False
            if "delays" in s and not _fragment_ranges(s["delays"], True):
                return False
        return True
    if mask_type == "salamander":
        password = s.get("password")
        password = password if isinstance(password, str) else ""
        size = _byte_length(password)
        return 4 <= size <= 256
    if mask_type == "noise":
        if "noise" in s and not isinstance(s["noise"], list):
            return False
        if "reset" in s:
            reset = s["reset"]
            if type(reset) is int:
                reset = str(reset)
            if not isinstance(reset, str) or not _RANGE_FIELD.fullmatch(reset.strip()):
                return False
        return True
    if mask_type == "udphop":
        if "mode" in s and str(s["mode"]) not in ("intervalRemote", "perConnRemote", "intervalLocal"):
            return False
        if "interval" in s and not _range_bounds(s["interval"]):
            return False
        return True
    if mask_type == "turn":
        if "servers" in s and not isinstance(s["servers"], list):
            return False
        if "timeout" in s and not (type(s["timeout"]) is int and 500 <= s["timeout"] <= 30000):
            return False
        if "lifetime" in s and not (type(s["lifetime"]) is int and 60 <= s["lifetime"] <= 3600):
            return False
        return True
    if mask_type == "mkcp-legacy":
        header = s.get("header", "")
        return header is None or str(header) in ("", "dns", "dtls", "srtp", "utp", "wechat", "wireguard")
    return True


def valid_finalmask(value):
    if not isinstance(value, dict):
        return False
    tcp = value.get("tcp", None)
    if "tcp" in value and not (
        isinstance(tcp, list) and len(tcp) <= 16 and all(_valid_mask(item, "tcp") for item in tcp)
    ):
        return False
    udp = value.get("udp", None)
    if "udp" in value and not (
        isinstance(udp, list) and len(udp) <= 16 and all(_valid_mask(item, "udp") for item in udp)
    ):
        return False
    if "quicParams" in value:
        q = value["quicParams"]
        if not isinstance(q, dict):
            return False
        if "congestion" in q and str(q["congestion"]) not in ("", "reno", "bbr", "brutal", "force-brutal"):
            return False
        if "bbrProfile" in q and str(q["bbrProfile"]) not in ("", "conservative", "standard", "aggressive"):
            return False
        for key in ("brutalUp", "brutalDown"):
            if key in q and not isinstance(q[key], str):
                return False
        for key in (
            "debug", "brutalDisableLossCompensation", "disablePathMTUDiscovery",
            "disableChromeParrot", "disableGSO", "disableStatelessReset",
        ):
            if key in q and type(q[key]) is not bool:
                return False
        if "udpHop" in q:
            hop = q["udpHop"]
            if not isinstance(hop, dict):
                return False
            if "ports" in hop and not _range_bounds(str(hop["ports"])):
                return False
            if "interval" in hop and not _range_bounds(str(hop["interval"])):
                return False
        for key in (
            "initStreamReceiveWindow", "maxStreamReceiveWindow",
            "initConnectionReceiveWindow", "maxConnectionReceiveWindow",
            "maxIncomingStreams",
        ):
            if key in q and not (type(q[key]) is int and 0 <= q[key] <= 2147483647):
                return False
        if "maxIdleTimeout" in q and not (
            type(q["maxIdleTimeout"]) is int
            and (q["maxIdleTimeout"] == 0 or 4 <= q["maxIdleTimeout"] <= 120)
        ):
            return False
        if "keepAlivePeriod" in q and not (
            type(q["keepAlivePeriod"]) is int
            and (q["keepAlivePeriod"] == 0 or 2 <= q["keepAlivePeriod"] <= 60)
        ):
            return False
    return True


def drop_server_only_masks(finalmask):
    """Remove listener-only masks from a shallow copy; mutates nested dicts in place."""
    if not isinstance(finalmask, dict):
        return {}
    for layer in ("tcp", "udp"):
        masks = finalmask.get(layer)
        if not isinstance(masks, list):
            continue
        kept = []
        for entry in masks:
            if isinstance(entry, dict):
                mask_type = str(entry.get("type") or "").lower()
                if mask_type == "xmc":
                    settings = entry.get("settings")
                    if isinstance(settings, dict) and isinstance(settings.get("yggdrasil"), dict):
                        settings["yggdrasil"].pop("allow", None)
                if mask_type in _SERVER_ONLY:
                    continue
            kept.append(entry)
        if kept:
            finalmask[layer] = kept
        else:
            finalmask.pop(layer, None)
    return finalmask


def _dialer_quic_params(listener):
    dialer = {}
    congestion_key = ""
    for key, value in listener.items():
        lower = key.lower()
        if lower == "brutalup":
            dialer["brutalDown"] = value
        elif lower == "brutaldown":
            dialer["brutalUp"] = value
        else:
            if lower == "congestion":
                congestion_key = key
            dialer[key] = value
    if congestion_key:
        congestion = dialer.get(congestion_key)
        if isinstance(congestion, str) and congestion.lower() == "force-brutal":
            rate = str(dialer.get("brutalUp") or "").strip()
            match = re.match(r"\s*(\d+(?:\.\d+)?)", rate)
            if not match or not (float(match.group(1)) > 0):
                dialer.pop(congestion_key, None)
    return dialer


def client_final_mask(finalmask):
    if not isinstance(finalmask, dict):
        return {}
    out = drop_server_only_masks(copy.deepcopy(finalmask))
    quic = out.get("quicParams")
    if isinstance(quic, dict):
        out["quicParams"] = _dialer_quic_params(quic)
    return out


def merge_final_masks(base, extra):
    out = copy.deepcopy(base) if isinstance(base, dict) else {}
    if not isinstance(extra, dict):
        return out
    for layer in ("tcp", "udp"):
        add = extra.get(layer)
        if isinstance(add, list) and add:
            out[layer] = [*(out.get(layer) or []), *copy.deepcopy(add)]
    if isinstance(extra.get("quicParams"), dict) and not isinstance(out.get("quicParams"), dict):
        out["quicParams"] = copy.deepcopy(extra["quicParams"])
    return out
