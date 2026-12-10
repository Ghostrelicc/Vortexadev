"""Panel <-> node message signing and sealing (node side).

Signing
-------
Every signed message carries HMAC-SHA512 (``X-Signature-512`` / ``sig512`` /
``ack512``) next to the legacy HMAC-SHA256 value, so a panel that has not been
updated yet keeps working. When verifying, SHA-512 wins whenever present. Once
the panel has sent one valid SHA-512 signature the node "latches" and refuses
SHA-256-only requests from then on, so an upgraded pair cannot be downgraded.

Sealing
-------
The panel encrypts sensitive check-in payloads (the account list with SSH
passwords / UUIDs) with AES-256-GCM. The key is derived from this node's own
auth secret with HKDF-SHA512, so only this node can decrypt — a CDN or proxy in
front of the panel sees ciphertext only. The node advertises the ``seal-a256gcm``
capability only when the ``cryptography`` package is importable.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import pathlib

LATCH_FILE = pathlib.Path(os.environ.get("NODE_STATE_DIR", "/var/lib/autoscript-node")) / "panel-sig512"
_latched: list[bool | None] = [None]

SEAL_SALT = b"grvpn-seal/v2"
SEAL_ALG = "A256GCM"
CAP_SIG512 = "hmac-sha512"
CAP_SEAL = "seal-a256gcm"


def _as_bytes(v: str | bytes) -> bytes:
    return v if isinstance(v, bytes) else v.encode()


def sign_pair(secret: str | bytes, msg: str | bytes) -> tuple[str, str]:
    """Return (sha256_hex, sha512_hex) HMACs of ``msg``."""
    k, m = _as_bytes(secret), _as_bytes(msg)
    return (
        hmac.new(k, m, hashlib.sha256).hexdigest(),
        hmac.new(k, m, hashlib.sha512).hexdigest(),
    )


def sig_headers(secret: str | bytes, msg: str | bytes, prefix: str = "X-Signature") -> dict[str, str]:
    s256, s512 = sign_pair(secret, msg)
    return {prefix: s256, f"{prefix}-512": s512}


def panel_latched() -> bool:
    if _latched[0] is None:
        try:
            _latched[0] = LATCH_FILE.exists()
        except Exception:
            _latched[0] = False
    return bool(_latched[0])


def _latch() -> None:
    if _latched[0]:
        return
    _latched[0] = True
    try:
        LATCH_FILE.parent.mkdir(parents=True, exist_ok=True)
        LATCH_FILE.write_text("1\n")
        os.chmod(LATCH_FILE, 0o600)
    except Exception:
        pass


def verify(secret: str | bytes, msg: str | bytes, sig256: str | None, sig512: str | None,
           *, latch: bool = True) -> bool:
    """Verify a panel signature. SHA-512 preferred; SHA-256 only before latching."""
    if not secret:
        return False
    k, m = _as_bytes(secret), _as_bytes(msg)
    if sig512:
        want = hmac.new(k, m, hashlib.sha512).hexdigest()
        ok = hmac.compare_digest(str(sig512).strip().lower(), want)
        if ok and latch:
            _latch()
        return ok
    if latch and panel_latched():
        return False
    if not sig256:
        return False
    want = hmac.new(k, m, hashlib.sha256).hexdigest()
    return hmac.compare_digest(str(sig256).strip().lower(), want)


# ── AES-256-GCM sealing ──────────────────────────────────────────────────

def seal_supported() -> bool:
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: F401
        from cryptography.hazmat.primitives.kdf.hkdf import HKDF  # noqa: F401
        return True
    except Exception:
        return False


def caps() -> list[str]:
    out = [CAP_SIG512]
    if seal_supported():
        out.append(CAP_SEAL)
    return out


def _seal_key(secret: str | bytes, purpose: str) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA512(), length=32, salt=SEAL_SALT,
                info=purpose.encode()).derive(_as_bytes(secret))


def _b64d(s: str) -> bytes:
    s = str(s or "")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def seal(secret: str | bytes, purpose: str, aad: str, plain: bytes) -> dict:
    """Encrypt (used by tests and for symmetry with the panel)."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    iv = os.urandom(12)
    out = AESGCM(_seal_key(secret, purpose)).encrypt(iv, plain, aad.encode())
    return {"v": 2, "alg": SEAL_ALG, "kdf": "HKDF-SHA512", "iv": _b64e(iv),
            "ct": _b64e(out[:-16]), "tag": _b64e(out[-16:])}


def unseal(secret: str | bytes, purpose: str, aad: str, env: dict) -> bytes | None:
    """Decrypt a panel envelope; None on any failure (tamper, wrong key…)."""
    try:
        if not isinstance(env, dict) or int(env.get("v") or 0) != 2 or env.get("alg") != SEAL_ALG:
            return None
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        iv, ct, tag = _b64d(env["iv"]), _b64d(env["ct"]), _b64d(env["tag"])
        if len(iv) != 12 or len(tag) != 16:
            return None
        return AESGCM(_seal_key(secret, purpose)).decrypt(iv, ct + tag, aad.encode())
    except Exception:
        return None
