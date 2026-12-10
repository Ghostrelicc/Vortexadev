"""gRPC (HTTP/2) control-plane listener for the heavy panel → node calls.

WHY THIS EXISTS
---------------
The panel's cheap polls (`ping`, `status`) are fine over HTTPS/1.1. The heavy
ones are not: an account push for a large fleet, a journald tail, a backup
snapshot or a config export move hundreds of kilobytes of JSON, uncompressed,
one TCP+TLS connection per call. This listener serves the SAME RPC surface
over a single long-lived HTTP/2 connection with gzip on the message frames,
which is where the panel actually gains seconds.

DESIGN: it is a transport, not a second API.

Every call is forwarded into the existing FastAPI app in-process
(``POST /rpc/<method>`` over an ASGI transport), so bearer + HMAC verification,
every handler and the response-signing middleware are literally the same code
as the HTTPS path. There is no second implementation to keep in sync and no
way for gRPC to skip a security check.

Wire format: one generic method ``/grvpn.NodeControl/Call``. The request and
response bodies are raw JSON bytes (no protobuf codegen, so nodes need only
``grpcio``), and the RPC name travels in the ``x-rpc-method`` metadata entry.
Reply metadata carries ``x-rpc-status`` plus the agent's
``x-node-timestamp`` / ``x-node-signature`` so the panel verifies the reply
with the shared secret exactly as it does over HTTPS.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
import time

from .config import Config
from . import nodecrypto
from .mtls import client_trust

log = logging.getLogger("autoscript.node.grpc")

GRPC_METHOD = "/grvpn.NodeControl/Call"
MAX_MSG = 64 * 1024 * 1024
MAX_SKEW_SEC = 300
_METHOD_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


def _meta(metadata, key: str) -> str:
    for k, v in metadata or ():
        if k.lower() == key:
            return v.decode() if isinstance(v, bytes) else str(v)
    return ""


def build_handler(cfg: Config, app):
    """Return an async unary handler that proxies into the FastAPI app."""
    import grpc  # imported lazily so a node without grpcio still boots
    import httpx

    secret = (cfg.shared_secret or "").encode()
    transport = httpx.ASGITransport(app=app)

    async def call(request: bytes, context):  # noqa: ANN001
        method = _meta(context.invocation_metadata(), "x-rpc-method")
        if not _METHOD_RE.match(method or ""):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "bad x-rpc-method")
        body = request or b"{}"
        authorization = _meta(context.invocation_metadata(), "authorization")
        ts = _meta(context.invocation_metadata(), "x-timestamp")
        sig = _meta(context.invocation_metadata(), "x-signature")
        sig512 = _meta(context.invocation_metadata(), "x-signature-512")

        # Cheap pre-check so a bogus caller never reaches the app; the app
        # verifies again (same secret, same rules) and owns the final verdict.
        if secret:
            try:
                delta = abs(int(time.time()) - int(ts or "0"))
            except ValueError:
                delta = MAX_SKEW_SEC + 1
            # Pre-check only (no latch here — the app verifies again and owns
            # the SHA-512 latch).
            good = nodecrypto.verify(secret, f"{ts}.".encode() + body, sig, sig512, latch=False)
            if delta > MAX_SKEW_SEC or not good:
                log.error("rejecting gRPC %s: bad signature or clock skew (%ss)", method, delta)
                await context.abort(grpc.StatusCode.UNAUTHENTICATED, "bad signature")

        headers = {"content-type": "application/json"}
        if authorization:
            headers["authorization"] = authorization
        if ts:
            headers["x-timestamp"] = ts
        if sig:
            headers["x-signature"] = sig
        if sig512:
            headers["x-signature-512"] = sig512

        async with httpx.AsyncClient(transport=transport, base_url="http://node") as client:
            res = await client.post(f"/rpc/{method}", content=body, headers=headers, timeout=None)

        trailers = [("x-rpc-status", str(res.status_code))]
        for key in ("x-node-timestamp", "x-node-signature", "x-node-signature-512"):
            value = res.headers.get(key)
            if value:
                trailers.append((key, value))
        context.set_trailing_metadata(trailers)
        return res.content

    return call


async def serve(cfg: Config, app) -> None:
    """Run the gRPC listener until cancelled. Never raises into the caller."""
    try:
        import grpc  # noqa: F401
    except Exception as exc:  # noqa: BLE001
        log.warning("grpcio not installed — heavy RPC stays on HTTPS (%s)", exc)
        return
    import grpc

    handler = build_handler(cfg, app)
    service = grpc.method_handlers_generic_handler(
        "grvpn.NodeControl",
        {
            # request_deserializer/response_serializer = None keeps the payload
            # as raw bytes, so no protobuf schema is needed on either side.
            "Call": grpc.unary_unary_rpc_method_handler(
                handler, request_deserializer=None, response_serializer=None,
            ),
        },
    )
    server = grpc.aio.server(
        options=[
            ("grpc.max_receive_message_length", MAX_MSG),
            ("grpc.max_send_message_length", MAX_MSG),
            ("grpc.keepalive_time_ms", 60_000),
            ("grpc.keepalive_timeout_ms", 10_000),
            ("grpc.keepalive_permit_without_calls", 1),
            # Panels reconnect after a deploy; do not kill their channels.
            ("grpc.http2.min_ping_interval_without_data_ms", 10_000),
        ],
        compression=grpc.Compression.Gzip,
    )
    server.add_generic_rpc_handlers((service,))

    if not (cfg.server_cert.exists() and cfg.server_key.exists()):
        log.warning("no TLS material — gRPC listener disabled (HTTPS path unaffected)")
        return
    trust = client_trust(cfg)
    if not trust:
        log.error("gRPC disabled until panel client certificate enrollment completes")
        return
    creds = grpc.ssl_server_credentials(
        [(cfg.server_key.read_bytes(), cfg.server_cert.read_bytes())],
        root_certificates=trust.read_bytes() if trust else None,
        require_client_auth=bool(trust),
    )
    bound = server.add_secure_port(f"0.0.0.0:{cfg.grpc_port}", creds)
    if not bound:
        log.error("could not bind gRPC port %s — heavy RPC stays on HTTPS", cfg.grpc_port)
        return
    await server.start()
    log.info("gRPC control plane listening on 0.0.0.0:%s (gzip, mTLS-pinned cert)", cfg.grpc_port)
    print(f"[info] gRPC control plane on 0.0.0.0:{cfg.grpc_port}", flush=True)
    try:
        await server.wait_for_termination()
    except asyncio.CancelledError:  # pragma: no cover
        await server.stop(1)
        raise