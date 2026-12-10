"""Admin "turned off" markers for individual protocols.

The panel can switch a protocol off on a node (service.manage disable or
uninstall). That writes ``<DIR>/<service>``; while the marker exists the agent
must never start, restart or heal that service on its own — otherwise the next
account push or health pass would quietly turn it back on. node-update.sh and
service-manage.sh read the same directory.
"""
from __future__ import annotations

import os
import pathlib

DIR = pathlib.Path(os.environ.get("GRVPN_SVC_OFF_DIR", "/var/lib/autoscript-node/svc-off"))

# Protocols the panel may switch off. SSH is not here: sshd is also the
# operator's own way into the server and is never stopped by the panel.
MANAGED = ("xray", "zivpn", "wireguard", "amneziawg", "mtproto")


def is_off(service: str) -> bool:
    if service not in MANAGED:
        return False
    try:
        return (DIR / service).exists()
    except Exception:
        return False


def off_list() -> list[str]:
    return [s for s in MANAGED if is_off(s)]
