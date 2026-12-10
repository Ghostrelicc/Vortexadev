"""Single source of truth for xHTTP mode -> path -> nginx upstream -> Xray inbound.

Xray's xHTTP ``mode`` is an INBOUND-level setting, so every mode has its own
inbound, its own local port and its own client-facing path, with one nginx
location per path. If a generated client profile pairs ``mode=packet-up`` with
``path=/download`` the request is served by the stream-up inbound (or, when the
path is missing entirely, falls through to nginx ``location /`` — the SSH-over-
HTTP bridge) and the client reports:

    unexpected response version. Expecting 0 but actually 111

This module is dependency-free on purpose so both the panel agent and the tests
can import it without pulling in the whole FastAPI app.

Mirrors: node/agent/services/xray_config.py, backend/nginx/panel.conf.tpl,
src/lib/client-paths.ts.
"""
from __future__ import annotations

VALID_XHTTP_MODES = ("stream-up", "stream-one", "packet-up", "auto")

# mode -> {protocol: client-facing path}
XHTTP_MODE_PATHS: dict[str, dict[str, str]] = {
    "stream-up": {"vmess": "/upload", "vless": "/download", "trojan": "/content"},
    "stream-one": {"vmess": "/video", "vless": "/playback", "trojan": "/manifest"},
    "packet-up": {"vmess": "/telemetry", "vless": "/metrics", "trojan": "/collect"},
    "auto": {"vmess": "/edge", "vless": "/gateway", "trojan": "/relay"},
}

# mode -> (node inbound suffix, base port)
XHTTP_MODE_INBOUNDS: dict[str, tuple[str, int]] = {
    "stream-up": ("xh", 10010),
    "stream-one": ("xh1", 10050),
    "packet-up": ("xhp", 10060),
    "auto": ("xha", 10070),
}

PROTO_INDEX = {"vmess": 1, "vless": 2, "trojan": 3}


def xhttp_profile_mode(mode: str = "") -> str:
    """Normalise a requested xHTTP mode.

    An explicitly selected valid mode is ALWAYS preserved — only empty or
    unknown input falls back to ``stream-up``.
    """
    m = (mode or "").strip().lower()
    return m if m in VALID_XHTTP_MODES else "stream-up"


def xhttp_path(proto: str, mode: str) -> str:
    return XHTTP_MODE_PATHS[xhttp_profile_mode(mode)].get(proto, "")


def xhttp_route(proto: str, mode: str) -> dict:
    """Full client <-> nginx <-> Xray mapping for one protocol + xHTTP mode."""
    m = xhttp_profile_mode(mode)
    suffix, base = XHTTP_MODE_INBOUNDS[m]
    return {
        "mode": m,
        "path": XHTTP_MODE_PATHS[m][proto],
        "upstream": f"xray_{proto}_{suffix}",
        "inboundTag": f"{proto}-{suffix}",
        "port": base + PROTO_INDEX[proto],
    }


def assert_xhttp_consistent(proto: str, mode: str, path: str) -> None:
    """Raise instead of emitting a profile whose mode and path disagree."""
    want = xhttp_route(proto, mode)
    if path != want["path"]:
        raise ValueError(
            f"xhttp mode/path drift: {proto} mode={mode!r} path={path!r} "
            f"expected {want['path']!r} ({want['inboundTag']}:{want['port']})"
        )
