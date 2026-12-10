"""Outbound HTTP client factory for agent -> panel traffic.

Bug 5: every outbound call used a bare ``httpx.AsyncClient(timeout=...)``. On a
dual-stack VPS the resolver hands back AAAA records first (RFC 6724), and a lot
of budget providers "enable" IPv6 without actually routing it — so each request
hung for the full timeout before falling back. That presented as flaky/slow
heartbeats and an RPC surface that "never responds".

Default: bind the local socket to ``0.0.0.0``, which forces IPv4-only
connections. Operators on IPv6-only boxes set ``PREFER_IPV6=1`` (or
``AUTOSCRIPT_PREFER_IPV6=1``) to restore the previous dual-stack behaviour.
"""
from __future__ import annotations

import logging
import os

import httpx

log = logging.getLogger("autoscript.node.http")


def prefer_ipv6() -> bool:
    val = (os.environ.get("PREFER_IPV6") or os.environ.get("AUTOSCRIPT_PREFER_IPV6") or "").strip().lower()
    return val in ("1", "true", "yes", "on")


def async_client(timeout: float = 10, **kwargs) -> httpx.AsyncClient:
    """An ``httpx.AsyncClient`` that is IPv4-first unless PREFER_IPV6 is set."""
    if prefer_ipv6():
        return httpx.AsyncClient(timeout=timeout, **kwargs)
    try:
        transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0")
        return httpx.AsyncClient(timeout=timeout, transport=transport, **kwargs)
    except Exception as exc:  # pragma: no cover - very old httpx
        log.warning("IPv4-only transport unavailable (%s); using default resolver", exc)
        return httpx.AsyncClient(timeout=timeout, **kwargs)
