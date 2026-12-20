from __future__ import annotations

import json
from pathlib import Path
import re
import ssl
import subprocess
import tempfile
import time
from functools import lru_cache

STATE = Path("/var/lib/autoscript-node/certificate-renewal.json")
DNS = re.compile(r"(?=.{1,253}$)(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z0-9-]+", re.I)


@lru_cache(maxsize=128)
def _read_certificate(path: str, modified: int, size: int) -> dict | None:
    try:
        result = subprocess.run(
            ["openssl", "x509", "-in", path, "-noout", "-enddate", "-ext", "subjectAltName"],
            capture_output=True, text=True, timeout=4, check=False,
        )
        expires = next(line.split("=", 1)[1] for line in result.stdout.splitlines() if line.startswith("notAfter="))
        domains = sorted({name.lower() for name in re.findall(r"DNS:([^,\s]+)", result.stdout) if DNS.fullmatch(name)})
        if result.returncode or not domains:
            return None
        return {"domains": domains[:100], "expiresAt": int(ssl.cert_time_to_seconds(expires) * 1000),
                "installedAt": modified // 1_000_000}
    except (OSError, ValueError, StopIteration, subprocess.SubprocessError):
        return None


def certificate(path: Path) -> dict | None:
    try:
        info = path.stat()
        return _read_certificate(str(path), info.st_mtime_ns, info.st_size)
    except OSError:
        return None


def record(ok: bool, state: Path = STATE, domains: list[str] | None = None) -> None:
    tmp = None
    try:
        state.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", dir=state.parent, encoding="utf-8", delete=False) as fh:
            tmp = Path(fh.name)
            json.dump({"ok": ok, "at": int(time.time() * 1000), "domains": domains or []}, fh)
        tmp.replace(state)
    except OSError:
        pass
    finally:
        if tmp:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def report(paths: list[Path], state: Path = STATE) -> dict:
    certificates = [cert for path in dict.fromkeys(paths) if (cert := certificate(path))]
    unique = {(tuple(cert["domains"]), cert["expiresAt"]): cert for cert in certificates}
    try:
        attempt = json.loads(state.read_text())
    except (OSError, ValueError):
        attempt = None
    return {"certificates": list(unique.values()), "renewal": attempt}


def node_report() -> dict:
    from .xray_config import cert_paths
    chain, _ = cert_paths()
    return report([Path(chain)] if chain else [Path("/etc/autoscript/tls/fullchain.pem")])
