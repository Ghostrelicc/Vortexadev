"""First-boot + periodic enrolment: POST our server cert fingerprint to the
panel so it can pin us on subsequent RPC calls."""
from __future__ import annotations
import hashlib
import hmac
import json
import time
from urllib.parse import urlsplit
import httpx
from .config import Config
from . import nodecrypto
from .mtls import accept_panel_certificate
from .http_client import async_client


def _sha256_hex(path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except FileNotFoundError:
        return ""


def _der_sha256(path) -> str:
    """sha256 of the certificate DER — the one encoding the panel can always
    reproduce from the TLS handshake, whatever the local PEM formatting is."""
    try:
        import base64
        text = path.read_text()
        b64 = "".join(
            line.strip() for line in text.splitlines()
            if line.strip() and "CERTIFICATE" not in line
        )
        return hashlib.sha256(base64.b64decode(b64)).hexdigest()
    except Exception:
        return ""


def _sign(secret: str, ts: str, body: str) -> str:
    return hmac.new(secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()


def cert_fingerprint(cfg: Config) -> str:
    """Fingerprint the panel pins: sha256 of the server cert DER."""
    return _der_sha256(cfg.server_cert) or _sha256_hex(cfg.server_cert)



async def handshake(cfg: Config) -> dict:
    """Announce this node to the panel. Fingerprint = sha256(server.crt PEM)."""
    master = urlsplit(cfg.master)
    if master.scheme != "https" or not master.hostname or master.username or master.password:
        raise ValueError("panel enrollment requires an HTTPS URL without embedded credentials")
    payload = {
        "nodeId": cfg.node_id,
        "nodeUuid": cfg.node_uuid,
        "fingerprint": cert_fingerprint(cfg),
        "agentPort": cfg.agent_port,
        "version": "node-2",
        "caps": nodecrypto.caps() + ["mtls-client-pin"],
    }
    body = json.dumps(payload, separators=(",", ":"))
    ts = str(int(time.time()))
    headers = {"Content-Type": "application/json", "X-Timestamp": ts}
    if cfg.shared_secret:
        headers["X-Signature"] = _sign(cfg.shared_secret, ts, body)
        headers["X-Signature-512"] = nodecrypto.sign_pair(cfg.shared_secret, f"{ts}.{body}")[1]
    if cfg.bearer:
        headers["Authorization"] = f"Bearer {cfg.bearer}"
    # Bug 5: IPv4-first (see http_client.py) so a dead IPv6 route cannot
    # stall enrolment for the full timeout on dual-stack boxes.
    async with async_client(timeout=10) as c:
        r = await c.post(f"{cfg.master}/api/public/node-handshake", content=body, headers=headers)
        r.raise_for_status()
        response = r.json()
        if not accept_panel_certificate(cfg, response):
            raise ValueError("panel does not support mutual TLS enrollment; update the panel first")
        return response
