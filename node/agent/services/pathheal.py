"""Self-healing for client-path drift.

Every node is supposed to serve the exact same client-facing path table as the
panel hands out (see pathaudit.PATH_TABLE). A node installed before a path was
added — or one whose rendered nginx/Xray config went stale — keeps answering
those paths with an HTML error page, and the client fails with
"unexpected response version. Expecting 0 but actually 111".

Waiting for an admin to press "Rebuild config" in the panel means the drift can
live for weeks. This module runs the same audit in the background and, when a
path is *structurally* missing (no nginx location, no resolvable upstream, or
the Xray inbound is not listening), re-renders the managed config and reloads
nginx + Xray. Transient conditions (a probe that failed once) are ignored: only
structural drift triggers a repair, and repairs are rate-limited.
"""
from __future__ import annotations

import os
import subprocess
import time

RENDER_SCRIPT = "/opt/autoscript-node/render-config.sh"
ENV_FILE = "/etc/default/autoscript-node"
NODE_VHOST = "/etc/nginx/conf.d/grvpn-node.conf"

# Only these statuses mean "the box is rendered wrong", as opposed to a probe
# that flaked once.
STRUCTURAL = ("missing", "unmapped", "down")

_last_repair = 0.0
MIN_REPAIR_INTERVAL = 900.0  # seconds


def _render_cmd() -> list[str]:
    if os.path.isfile(ENV_FILE):
        return ["bash", "-lc", f"set -a; . {ENV_FILE}; set +a; exec bash {RENDER_SCRIPT}"]
    return ["bash", RENDER_SCRIPT]


def _run(cmd: list[str], timeout: int) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except Exception:
        return None


def _nginx_ok() -> bool:
    r = _run(["systemctl", "is-active", "nginx"], 10)
    return bool(r and (r.stdout or "").strip() == "active")


def repair() -> dict:
    """Re-render managed config and reload nginx + Xray. Returns a step map.

    Safety: the rendered vhost is written into the SAME nginx as the panel when
    the node is installed next to it. A render that nginx rejects — or one that
    leaves nginx dead — used to take the whole panel offline minutes after an
    install. So we keep a backup of the previous managed vhost and roll it back
    the moment validation or the reload fails.
    """
    global _last_repair
    steps: dict[str, dict] = {}
    if not os.path.isfile(RENDER_SCRIPT):
        return {"ok": False, "error": f"{RENDER_SCRIPT} is missing; update the node agent first"}

    backup = None
    try:
        if os.path.isfile(NODE_VHOST):
            with open(NODE_VHOST, "r", encoding="utf-8") as fh:
                backup = fh.read()
    except Exception:
        backup = None

    def _rollback(reason: str) -> None:
        if backup is None:
            return
        try:
            with open(NODE_VHOST, "w", encoding="utf-8") as fh:
                fh.write(backup)
        except Exception:
            return
        _run(["systemctl", "reload-or-restart", "nginx"], 30)
        print(f"[warn] path repair rolled back ({reason}); previous nginx config restored", flush=True)

    _last_repair = time.time()
    rendered = _run(_render_cmd(), 120)
    steps["configRendered"] = {"ok": bool(rendered and rendered.returncode == 0),
                               "stderr": (rendered.stderr or "")[-2000:] if rendered else "render failed"}
    if not steps["configRendered"]["ok"]:
        _rollback("render failed")
        return {"ok": False, "steps": steps, "error": steps["configRendered"]["stderr"]}

    test = _run(["nginx", "-t"], 20)
    steps["nginxValidated"] = {"ok": bool(test and test.returncode == 0),
                               "stderr": (test.stderr or "")[-2000:] if test else "nginx -t failed"}
    if not steps["nginxValidated"]["ok"]:
        _rollback("nginx -t rejected the new config")
        return {"ok": False, "steps": steps, "error": steps["nginxValidated"]["stderr"]}

    rel = _run(["systemctl", "reload", "nginx"], 20)
    if not rel or rel.returncode != 0:
        rel = _run(["systemctl", "restart", "nginx"], 30)
    steps["nginxReloaded"] = {"ok": bool(rel and rel.returncode == 0) and _nginx_ok()}
    if not steps["nginxReloaded"]["ok"]:
        _rollback("nginx did not come back up")
        steps["nginxReloaded"]["ok"] = _nginx_ok()
        return {"ok": False, "steps": steps, "error": "nginx failed to reload with the new config"}

    from . import svcoff
    if svcoff.is_off("xray"):
        steps["xrayRestarted"] = {"ok": True, "skipped": "xray turned off by the admin"}
        return {"ok": steps["nginxReloaded"]["ok"], "steps": steps}
    xr = _run(["systemctl", "restart", "xray"], 30)
    steps["xrayRestarted"] = {"ok": bool(xr and xr.returncode == 0)}
    return {"ok": steps["nginxReloaded"]["ok"] and steps["xrayRestarted"]["ok"], "steps": steps}


def check_and_heal(force: bool = False) -> dict:
    """Audit the live box; repair when structural path drift is found."""
    from . import pathaudit

    before = pathaudit.audit("")
    if before.get("skipped"):
        return {"ok": True, "healed": False, "reason": before["skipped"]}

    bad = [p for p in before.get("paths", []) if p.get("status") in STRUCTURAL]
    if not bad:
        return {"ok": True, "healed": False, "failed": before.get("failed", 0)}

    if not force and (time.time() - _last_repair) < MIN_REPAIR_INTERVAL:
        return {"ok": False, "healed": False, "throttled": True,
                "drift": [p["path"] for p in bad]}

    res = repair()
    after = pathaudit.audit("") if res.get("ok") else before
    return {
        "ok": bool(res.get("ok")) and after.get("failed", 1) == 0,
        "healed": bool(res.get("ok")),
        "drift": [p["path"] for p in bad],
        "steps": res.get("steps"),
        "error": res.get("error"),
        "failedAfter": after.get("failed"),
    }
