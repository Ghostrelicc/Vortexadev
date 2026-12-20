"""Per-protocol install / reinstall / uninstall / on / off / restart.

The panel calls /rpc/service.manage; the work itself is done by
scripts/service-manage.sh in its OWN transient systemd unit, because the agent
is sandboxed (read-only /usr, /etc/default, package database) and because an
install restarts the agent at the end. The panel polls
/rpc/service.manage.status for progress.
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import time

ROOT = pathlib.Path(os.environ.get("GRVPN_NODE_ROOT", "/opt/autoscript-node"))
SCRIPT = ROOT / "scripts" / "service-manage.sh"
STATE_DIR = pathlib.Path(os.environ.get("GRVPN_STATE_DIR", "/var/lib/autoscript-node"))
STATUS = STATE_DIR / "service-manage.json"
UNIT = "autoscript-node-svc-manage"

SERVICES = ("ssh", "xray", "zivpn", "wireguard", "amneziawg", "mtproto")
ACTIONS = ("install", "reinstall", "uninstall", "enable", "disable", "restart", "upgrade")
# SSH is the operator's own way into the server.
SSH_ACTIONS = ("install", "reinstall", "restart")
# A job that never reported back (power loss, OOM) stops blocking new jobs.
STALE_AFTER_SEC = 20 * 60


def validate(service: str, action: str) -> str:
    if service not in SERVICES:
        return "unknown service '%s'" % service
    if action not in ACTIONS:
        return "unknown action '%s'" % action
    if action == "upgrade" and service not in ("wireguard", "amneziawg", "mtproto"):
        return "use Protocol updates for Xray"
    if service == "ssh" and action not in SSH_ACTIONS:
        return "SSH is also how you log in to this server, so it cannot be turned off or removed from the panel"
    return ""


def status() -> dict:
    try:
        data = json.loads(STATUS.read_text())
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    return {"state": "idle"}


def _job_running(now: float | None = None) -> bool:
    st = status()
    if st.get("state") != "running":
        return False
    t = time.time() if now is None else now
    return t - float(st.get("startedAt") or 0) < STALE_AFTER_SEC


def start(service: str, action: str) -> dict:
    err = validate(service, action)
    if err:
        return {"ok": False, "error": err}
    if _job_running():
        cur = status()
        return {"ok": False, "busy": True,
                "error": "another change is still running on this server (%s %s)"
                         % (cur.get("action", "?"), cur.get("service", "?"))}
    if not SCRIPT.exists():
        return {"ok": False, "error": "this server's agent is too old for protocol management — update the node first"}
    cmd = ["bash", str(SCRIPT), service, action]
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        STATUS.write_text(json.dumps({"service": service, "action": action, "state": "running",
                                      "startedAt": int(time.time()), "finishedAt": 0,
                                      "error": "", "log": "queued\n"}))
    except Exception:
        pass
    try:
        if shutil.which("systemd-run"):
            subprocess.run(["systemctl", "reset-failed", UNIT + ".service"],
                           capture_output=True, timeout=10, check=False)
            r = subprocess.run(
                ["systemd-run", "--unit=" + UNIT, "--collect",
                 "--description=GRVPN protocol %s %s" % (action, service),
                 "--property=Type=oneshot", "--property=TimeoutStartSec=1500",
                 "--setenv=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                 "--no-block", *cmd],
                capture_output=True, text=True, timeout=20, check=False,
            )
            if r.returncode != 0:
                raise RuntimeError((r.stderr or r.stdout or "systemd-run failed").strip()[-300:])
        else:
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
    except Exception as e:  # noqa: BLE001
        msg = "could not start the job: %s" % e
        try:
            STATUS.write_text(json.dumps({"service": service, "action": action, "state": "failed",
                                          "startedAt": int(time.time()), "finishedAt": int(time.time()),
                                          "error": msg, "log": msg}))
        except Exception:
            pass
        return {"ok": False, "error": msg}
    return {"ok": True, "started": True, "service": service, "action": action}
