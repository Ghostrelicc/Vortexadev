import json
import httpx
import os
import asyncio
import logging

logger = logging.getLogger(__name__)

# Keep strong references to in-flight fire-and-forget tasks so they can't be
# garbage-collected mid-execution (see asyncio docs on create_task).
_background_tasks: set[asyncio.Task] = set()

def fire_webhook(kind, **fields):
    url = os.environ.get("WEBHOOK_URL")
    if not url:
        return

    payload = {
        "event": kind,
        "node_id": os.environ.get("NODE_ID", "unknown"),
        **fields
    }

    try:
        task = asyncio.create_task(_post_webhook(url, payload))
    except RuntimeError:
        # No running event loop in this context — log and drop rather than
        # crashing whatever called us (e.g. push_event in heartbeat.py).
        logger.warning("fire_webhook: no running event loop, dropping event %r", kind)
        return

    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)

async def _post_webhook(url, payload):
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            await client.post(url, json=payload)
    except Exception:
        logger.warning("fire_webhook: POST to %s failed", url, exc_info=True)
