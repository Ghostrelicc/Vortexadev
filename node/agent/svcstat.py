"""Real service status for the panel's "Services & installers" card."""
from __future__ import annotations
import os
import shutil
import subprocess
import time


# panel service id -> candidate systemd units (first match wins) + binaries
UNITS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "ssh":   (("ssh", "sshd"), ("sshd",)),
    "xray":  (("xray",), ("xray",)),
    "zivpn": (("zivpn", "zivpn-udp"), ("zivpn",)),
    "nginx": (("nginx",), ("nginx",)),
    # Only enabled when the operator picked them at install time; a box that
    # never chose them has no enabled unit and is not reported as installed.
    "wireguard": (("wg-quick@grvpn-wg",), ("wg",)),
    "amneziawg": (("awg-quick@grvpn-awg",), ("awg",)),
    "mtproto": (("autoscript-mtproto",), ("python3",)),
}

# Template units (wg-quick@...) load even when the interface was never set up,
# so these planes only count as present once their config file exists.
CONF_REQUIRED: dict[str, str] = {
    "wireguard": "/etc/wireguard/grvpn-wg.conf",
    "amneziawg": "/etc/amnezia/amneziawg/grvpn-awg.conf",
    "mtproto": "/etc/grvpn-mtproto/config.py",
}

_CACHE: dict[str, object] = {"ts": 0.0, "data": {}}
_TTL = 12.0



def _show(unit: str) -> dict[str, str]:
    try:
        r = subprocess.run(
            ["systemctl", "show", unit,
             "--property=LoadState,ActiveState,SubState,UnitFileState,"
             "ExecMainStartTimestampMonotonic",
             "--no-pager"],
            capture_output=True, text=True, timeout=4,
        )
    except Exception:
        return {}
    out: dict[str, str] = {}
    for line in (r.stdout or "").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k] = v.strip()
    return out


def _probe(svc: str) -> dict:
    units, binaries = UNITS[svc]
    has_binary = any(shutil.which(b) for b in binaries)
    unit_name = ""
    active = False
    sub = ""
    uptime = 0
    unit_state = ""
    for u in units:
        info = _show(u)
        if not info or info.get("LoadState") in ("not-found", "masked", ""):
            continue
        unit_name = u
        unit_state = info.get("UnitFileState", "")
        # "activating"/"reloading" are healthy transitional states — a node
        # restarting Xray must not flip the whole fleet badge to degraded.
        active = info.get("ActiveState") in ("active", "activating", "reloading")
        sub = info.get("SubState", "")
        try:
            started_us = int(info.get("ExecMainStartTimestampMonotonic") or 0)
            if started_us and active:
                uptime = max(0, int(time.monotonic() - started_us / 1_000_000))
        except Exception:
            uptime = 0
        if active:
            break

    # "installed" drives the panel's degraded badge: a service only counts as
    # installed when a real systemd unit exists AND is meant to run. A bare
    # binary with no unit (e.g. a leftover zivpn build), or a unit that is
    # explicitly disabled/masked, is a deliberate opt-out — not a fault. Left
    # as "installed" it pinned the node to "degraded" forever with no way out.
    deliberately_off = (not active) and unit_state in ("disabled", "masked", "static", "")
    installed = bool(unit_name) and not deliberately_off
    from .services import svcoff
    return {
        "installed": bool(installed),
        "running": bool(active),
        "unit": unit_name,
        "state": sub or ("active" if active else "inactive"),
        "uptime": uptime,
        "enabled": unit_state,
        "binary": bool(has_binary),
        # The unit exists on disk (installed, maybe switched off) — lets the
        # panel offer "turn on" instead of "install" for a stopped protocol.
        "present": bool(unit_name) and (svc not in CONF_REQUIRED or os.path.exists(CONF_REQUIRED[svc])),
        # Switched off by the admin from the panel (service.manage).
        "disabled": svcoff.is_off(svc),
    }


def sample() -> dict:
    """{svc: {installed, running, unit, state, uptime}} — cached for 5 s."""
    now = time.monotonic()
    if now - float(_CACHE["ts"]) < _TTL and _CACHE["data"]:
        return _CACHE["data"]  # type: ignore[return-value]
    data = {}
    for svc in UNITS:
        try:
            data[svc] = _probe(svc)
        except Exception:
            data[svc] = {"installed": False, "running": False, "unit": "", "state": "unknown", "uptime": 0}
    _CACHE["ts"] = now
    _CACHE["data"] = data
    return data

