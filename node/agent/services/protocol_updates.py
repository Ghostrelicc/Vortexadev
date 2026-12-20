from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from urllib.request import Request, urlopen

ROOT = Path(os.environ.get("GRVPN_NODE_ROOT", "/opt/autoscript-node"))
STATE = Path(os.environ.get("GRVPN_STATE_DIR", "/var/lib/autoscript-node"))
MTPROTO_SCRIPT = ROOT / "mtproto" / "mtprotoproxy.py"
MTPROTO_STATE = STATE / "mtproto-release.json"
MTPROTO_ORIGIN = "https://api.github.com/repos/alexbers/mtprotoproxy"
VENDORED_COMMIT = "bd5b03cd998eee5e916c5fcea8519d6d2c331d4d"
PACKAGES = {"wireguard": "wireguard-tools", "amneziawg": "amneziawg-tools"}


def _run(*args: str, timeout: int = 8) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False,
                          env={**os.environ, "LC_ALL": "C"})


def _package(service: str) -> dict | None:
    package = PACKAGES[service]
    binary = "wg" if service == "wireguard" else "awg"
    try:
        result = _run("apt-cache", "policy", package)
        installed = re.search(r"^\s*Installed:\s+(\S+)", result.stdout, re.MULTILINE)
        candidate = re.search(r"^\s*Candidate:\s+(\S+)", result.stdout, re.MULTILINE)
        if installed and installed[1] != "(none)":
            latest = candidate[1] if candidate and candidate[1] != "(none)" else ""
            newer = bool(latest) and _run("dpkg", "--compare-versions", latest, "gt", installed[1]).returncode == 0
            return {"current": installed[1], "latest": latest, "available": newer,
                    **({"detail": "No candidate in the node's APT package index"} if not latest else {})}
    except (OSError, subprocess.SubprocessError):
        pass
    if not shutil.which(binary):
        return {"current": "", "latest": "", "available": False, "detail": "Not installed"}
    try:
        version = _run(binary, "--version", timeout=4).stdout.strip().splitlines()
    except (OSError, subprocess.SubprocessError):
        version = []
    return {"current": version[0][:100] if version else "Installed", "latest": "", "available": False,
            "detail": "This binary is not managed by the supported APT updater"}


def _get(url: str, maximum: int) -> bytes:
    request = Request(url, headers={"User-Agent": "ReignovaX-node", "Accept": "application/json" if url.startswith(MTPROTO_ORIGIN) else "text/plain"})
    with urlopen(request, timeout=6) as response:
        data = response.read(maximum + 1)
    if len(data) > maximum:
        raise ValueError("Update source exceeded the size limit")
    return data


def _mtproto() -> dict | None:
    if not Path("/etc/grvpn-mtproto/enabled").is_file() or not MTPROTO_SCRIPT.is_file():
        return None
    try:
        stored = json.loads(MTPROTO_STATE.read_text())
        installed = stored if stored["digest"] == hashlib.sha256(MTPROTO_SCRIPT.read_bytes()).hexdigest() else {}
    except (OSError, TypeError, ValueError, KeyError):
        installed = {}
    commit = installed.get("commit", VENDORED_COMMIT)
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        return None
    release = json.loads(_get(MTPROTO_ORIGIN + "/releases/latest", 131072))
    tag = release.get("tag_name", "")
    if not re.fullmatch(r"v?\d+(?:\.\d+){1,3}", tag):
        return None
    target = json.loads(_get(f"{MTPROTO_ORIGIN}/commits/{tag}", 2097152)).get("sha", "")
    if not re.fullmatch(r"[a-f0-9]{40}", target):
        raise ValueError("Could not resolve the upstream release commit")
    if commit == target:
        return {"current": tag, "latest": tag, "available": False}
    compare = json.loads(_get(f"{MTPROTO_ORIGIN}/compare/{commit}...{target}?per_page=1", 2097152))
    if compare.get("status") != "ahead":
        return {"current": installed.get("version", f"Bundled {commit[:7]}"), "latest": tag, "available": False}
    return {"current": installed.get("version", f"Bundled {commit[:7]}"), "latest": tag, "available": True, "commit": target}


def status() -> dict:
    updates = {}
    for service in PACKAGES:
        if (result := _package(service)):
            updates[service] = result
    try:
        if (result := _mtproto()):
            updates["mtproto"] = {key: value for key, value in result.items() if key != "commit"}
        else:
            updates["mtproto"] = {"current": "", "latest": "", "available": False, "detail": "Not installed"}
    except (OSError, ValueError, TypeError, KeyError):
        updates["mtproto"] = {"current": "Installed", "latest": "", "available": False,
                              "detail": "Could not check the upstream release"}
    return updates


def update_mtproto() -> None:
    release = _mtproto()
    if not release or not release["available"]:
        raise RuntimeError("There is no newer compatible MTProto release")
    commit = release["commit"]
    data = _get(f"https://raw.githubusercontent.com/alexbers/mtprotoproxy/{commit}/mtprotoproxy.py", 1048576)
    compile(data, str(MTPROTO_SCRIPT), "exec")
    current = MTPROTO_SCRIPT.read_bytes()
    mode = MTPROTO_SCRIPT.stat().st_mode & 0o777
    pending = MTPROTO_SCRIPT.with_suffix(".update")
    service = "autoscript-mtproto.service"
    active = _run("systemctl", "is-active", "--quiet", service).returncode == 0

    def replace(script: bytes) -> None:
        pending.write_bytes(script)
        pending.chmod(mode)
        pending.replace(MTPROTO_SCRIPT)

    replace(data)
    try:
        if active and _run("systemctl", "restart", service, timeout=30).returncode:
            raise RuntimeError("MTProto failed to restart")
        if active:
            time.sleep(2)
        if active and _run("systemctl", "is-active", "--quiet", service).returncode:
            raise RuntimeError("MTProto is not running after the update")
        STATE.mkdir(parents=True, exist_ok=True)
        stamp = MTPROTO_STATE.with_suffix(".tmp")
        stamp.write_text(json.dumps({"commit": commit, "version": release["latest"], "digest": hashlib.sha256(data).hexdigest()}))
        stamp.replace(MTPROTO_STATE)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        replace(current)
        if active:
            _run("systemctl", "restart", service, timeout=30)
        raise


if __name__ == "__main__":
    try:
        update_mtproto()
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
