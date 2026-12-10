"""Who gets torrent blocking on this node.

The panel decides torrent blocking per node (node override -> panel-wide
setting -> off) and ships the result as ``policy["blockTorrent"]``. Torrents
are ALLOWED unless that switch is on. Inside a blocking node, an account the
admin marked "Allow torrents" (``blockTorrent`` false) or "Unlock all" stays
exempt on the Xray plane.

Older panels never send ``blockTorrent``; for them the previous per-account
behaviour is kept so a node update alone never changes enforcement.
"""
from __future__ import annotations


def node_switch(policy: dict | None) -> bool | None:
    """True/False from the panel, or None when the panel predates the switch."""
    v = (policy or {}).get("blockTorrent")
    if v is None:
        return None
    return bool(v)


def user_blocked(user: dict, policy: dict | None) -> bool:
    if user.get("unlockAll"):
        return False
    switch = node_switch(policy)
    if switch is None:
        return bool(user.get("blockTorrent"))
    return switch and user.get("blockTorrent") is not False


def any_blocked(users: list[dict], policy: dict | None) -> bool:
    return any(user_blocked(u, policy) for u in users or [])
