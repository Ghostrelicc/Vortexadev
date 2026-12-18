import base64
import hashlib
import json
import os
import pathlib
import re
import tempfile
import threading
import time

MAX_BYTES = 32 * 1024 * 1024
CHUNK_BYTES = 192 * 1024
ROOT = pathlib.Path("/usr/local/share/xray")
_lock = threading.Lock()

def _digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(128 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def upload(body):
    from . import xray

    if not isinstance(body, dict):
        raise ValueError("Invalid upload request")
    name, digest, tag = (body.get(key) for key in ("name", "sha256", "tag"))
    if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}\.dat", name):
        raise ValueError("Use a lowercase .dat filename")
    if name in ("geoip.dat", "geosite.dat"):
        raise ValueError("Give custom files a different name from the installed GeoIP and GeoSite files")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Invalid file checksum")
    if not isinstance(tag, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", tag):
        raise ValueError("Enter a category that exists in the file")
    total, offset, kind, encoded = (body.get(key) for key in ("size", "offset", "kind", "data"))
    if kind not in ("ip", "domain") or type(total) is not int or not 0 < total <= MAX_BYTES:
        raise ValueError("Select GeoIP or GeoSite and a file up to 32 MiB")
    if type(offset) is not int or not isinstance(encoded, str) or len(encoded) > CHUNK_BYTES * 4 // 3:
        raise ValueError("Invalid file chunk")
    chunk = base64.b64decode(encoded, validate=True)
    if not chunk or len(chunk) > CHUNK_BYTES or not 0 <= offset <= total - len(chunk):
        raise ValueError("Invalid file offset")
    directory = pathlib.Path(os.environ.get("XRAY_LOCATION_ASSET") or ROOT)
    with _lock:
        directory.mkdir(parents=True, exist_ok=True)
        stage = directory / (".autoscript-upload-" + name)
        destination = directory / name
        for stale in directory.glob(".autoscript-upload-*.dat"):
            if not stale.is_symlink() and time.time() - stale.stat().st_mtime > 3600:
                stale.unlink(missing_ok=True)
        if not stage.exists() and len(list(directory.glob(".autoscript-upload-*.dat"))) >= 4:
            raise ValueError("This node already has four rule-file transfers in progress")
        if destination.is_symlink() or stage.is_symlink():
            raise ValueError("Symbolic links cannot receive an upload")
        if not stage.exists() and offset + len(chunk) == total and destination.is_file() and _digest(destination) == digest:
            return {"ok": True, "uploaded": total, "sha256": digest}
        with stage.open("wb" if offset == 0 else "r+b") as output:
            os.chmod(stage, 0o600)
            output.seek(0, os.SEEK_END)
            current = output.tell()
            if current != offset:
                output.seek(offset)
                if output.read(len(chunk)) != chunk:
                    raise ValueError("The upload changed. Start the transfer again.")
            else:
                output.write(chunk)
        if offset + len(chunk) != total:
            return {"ok": True, "uploaded": offset + len(chunk)}
        try:
            if _digest(stage) != digest:
                raise ValueError("The file checksum did not match")
            if not xray.shutil.which("xray"):
                raise ValueError("Install Xray on this node before uploading rule files")
            probe = {
                "outbounds": [{"tag": "deny", "protocol": "blackhole"}],
                "routing": {"rules": [{"type": "field", kind: ["ext:" + stage.name + ":" + tag], "outboundTag": "deny"}]},
            }
            with tempfile.NamedTemporaryFile(dir=directory, suffix=".json", mode="w", encoding="utf-8", delete=False) as check:
                candidate = pathlib.Path(check.name)
                json.dump(probe, check)
            try:
                ok, detail = xray.config_valid(candidate, asset_dir=directory)
                if not ok:
                    raise ValueError(detail or "Xray rejected the rule file")
                backup = directory / (".autoscript-backup-" + name)
                if destination.exists():
                    os.link(destination, backup)
                try:
                    stage.replace(destination)
                    destination.chmod(0o644)
                    if xray.CFG_PATH.is_file():
                        ok, detail = xray.config_valid()
                        if not ok:
                            raise ValueError(detail or "The running configuration references another category")
                        if name in xray.CFG_PATH.read_text(encoding="utf-8") and xray.is_up():
                            xray.restart()
                            if not xray.wait_until_up():
                                raise ValueError("Xray did not restart after loading the rule file")
                except (OSError, ValueError):
                    if backup.exists():
                        backup.replace(destination)
                    else:
                        destination.unlink(missing_ok=True)
                    if xray.CFG_PATH.is_file() and not xray.is_up():
                        xray.restart()
                    raise
                finally:
                    backup.unlink(missing_ok=True)
            finally:
                candidate.unlink(missing_ok=True)
            return {"ok": True, "uploaded": total, "sha256": digest}
        finally:
            stage.unlink(missing_ok=True)
