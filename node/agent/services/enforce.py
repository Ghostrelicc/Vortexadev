"""Node-local expiry + quota cutoff.

Before this module the node happily kept serving an expired or over-quota
account until the panel recomputed status and pushed a set without them. That
is a gap of up to a full push cycle, and it breaks entirely while the panel is
unreachable. The node now enforces the two hard limits itself:

  * ``expiresAt``  — epoch ms (or ISO string) from the panel.
  * ``quotaGb``    — total allowance; measured against this node's own
                     accrued per-user bytes plus the panel-reported carry-in
                     (``usedBytes``) so the cap is fleet-wide, not per node.
  * ``dailyQuotaGb`` — resets at local midnight, same as the old single-server
                     panel behaviour.

``filter_active`` returns only the users that may be served right now; the
blocked ones are reported so the heartbeat can tell the panel (and Telegram).

Ledger keying: the panel ships a stable random ``accountId`` per account. We
key the on-disk ledger by that id so deleting a username and creating a fresh
account with the same username never inherits the old ledger. The username is
kept as a fallback so accounts pushed by a pre-migration panel still work; a
one-time migration copies the row over the first time the panel sends an
accountId for that username.
"""
from __future__ import annotations

import datetime
import json
import pathlib
import time

from ..ssh_namespace import ALL_LOGIN_PREFIXES

STATE = pathlib.Path("/var/lib/autoscript-node/quota.json")
GIB = 1024 ** 3

# key -> {"day": "YYYY-MM-DD", "dayBytes": int, "totalBytes": int}
# `key` is ALWAYS the account's stable accountId (UUID). Never the username and
# never the Xray-client UUID.
_state: dict[str, dict] = {}
_loaded = [False]
# `_blocked` is username-keyed because it feeds the tmpfs admission gate below,
# which the login hook consults by OS/Xray username (not accountId).
_blocked: dict[str, str] = {}

# Username -> accountId lookup, refreshed on every ``set_account_map`` call.
# Xray stats deltas arrive keyed by username, so accrue() maps username →
# accountId here before folding bytes into the accountId-keyed ledger.
_username_to_account: dict[str, str] = {}


def set_account_map(users: list[dict] | None) -> None:
    """Refresh the username → accountId lookup from the pushed user set.

    The username is only a label Xray stats arrive under; the ledger itself is
    keyed exclusively by accountId.
    """
    _load()
    _username_to_account.clear()
    changed = False
    for u in users or []:
        name = str(u.get("username") or "").strip()
        acc = str(u.get("accountId") or "").strip()
        if not name or not acc:
            continue
        _username_to_account[name] = acc
    if changed:
        _save()


def _key(u: dict) -> str:
    """Return the ledger key for a pushed user record: the accountId (UUID)."""
    return str(u.get("accountId") or "").strip()


def _load() -> None:
    if _loaded[0]:
        return
    _loaded[0] = True
    try:
        data = json.loads(STATE.read_text())
        if isinstance(data, dict):
            _state.update({k: v for k, v in data.items() if isinstance(v, dict)})
    except Exception:
        pass


def _save() -> None:
    try:
        STATE.parent.mkdir(parents=True, exist_ok=True)
        STATE.write_text(json.dumps(_state, separators=(",", ":")))
    except Exception:
        pass


def _today() -> str:
    return datetime.date.today().isoformat()


def accrue(deltas: dict) -> None:
    """Fold one heartbeat's per-user byte deltas into the local ledger.

    Deltas arrive keyed by USERNAME (that's what Xray's stats API knows), so
    we map each username to its stable accountId before writing; falling back
    to the username itself when no mapping exists (pre-migration accounts).
    """
    _load()
    today = _today()
    changed = False
    for name, d in (deltas or {}).items():
        if not name:
            continue
        if isinstance(d, dict):
            add = int(d.get("up") or 0) + int(d.get("down") or 0)
        else:
            try:
                add = int(d)
            except Exception:
                add = 0
        if add <= 0:
            continue
        key = _username_to_account.get(str(name), str(name))
        row = _state.setdefault(key, {"day": today, "dayBytes": 0, "totalBytes": 0})
        if row.get("day") != today:
            row["day"] = today
            row["dayBytes"] = 0
        row["dayBytes"] = int(row.get("dayBytes") or 0) + add
        row["totalBytes"] = int(row.get("totalBytes") or 0) + add
        changed = True
    if changed:
        _save()


def apply_resets(users: list[dict] | None) -> list[str]:
    """Honour panel-side quota resets fleet-wide.

    The panel is the only authority on "this account's usage is back to zero"
    (admin reset, plan renewal, daily reset). It ships the moment of the last
    reset as ``usageResetAt`` / ``dailyResetAt`` (epoch ms) with every user
    push. Each node remembers the watermark it already honoured, so a reset is
    applied exactly once per node, on every node, without the panel having to
    talk to each one separately. Returns the account keys it cleared.
    """
    _load()
    cleared: list[str] = []
    changed = False
    for u in users or []:
        key = _key(u)
        if not key:
            continue
        row = _state.setdefault(key, {"day": _today(), "dayBytes": 0, "totalBytes": 0})
        total_mark = _epoch_ms(u.get("usageResetAt"))
        if total_mark and total_mark > int(row.get("resetAt") or 0):
            row["resetAt"] = total_mark
            row["totalBytes"] = 0
            row["dayBytes"] = 0
            cleared.append(key)
            changed = True
        day_mark = _epoch_ms(u.get("dailyResetAt"))
        if day_mark and day_mark > int(row.get("dailyResetAt") or 0):
            row["dailyResetAt"] = day_mark
            row["dayBytes"] = 0
            row["day"] = _today()
            changed = True
    if changed:
        _save()
    return cleared


def _epoch_ms(raw) -> int:
    if raw in (None, "", 0):
        return 0
    try:
        if isinstance(raw, (int, float)):
            v = float(raw)
            return int(v if v > 1e11 else v * 1000)
        text = str(raw).replace("Z", "+00:00")
        return int(datetime.datetime.fromisoformat(text).timestamp() * 1000)
    except Exception:
        return 0


def reset_user(name_or_id: str) -> None:
    """Wipe the ledger row for an account.

    Accepts the stable accountId; a username is resolved through the current
    username → accountId map.
    """
    _load()
    key = str(name_or_id or "")
    removed = _state.pop(key, None) is not None
    mapped = _username_to_account.get(key)
    if mapped and _state.pop(mapped, None) is not None:
        removed = True
    if removed:
        _save()



def _expired(user: dict) -> bool:
    raw = user.get("expiresAt")
    if raw in (None, "", 0):
        return False
    try:
        if isinstance(raw, (int, float)):
            ms = float(raw)
            ts = ms / 1000.0 if ms > 1e11 else ms
        else:
            text = str(raw).replace("Z", "+00:00")
            ts = datetime.datetime.fromisoformat(text).timestamp()
    except Exception:
        return False
    return ts > 0 and ts < time.time()


def _over_quota(user: dict) -> str:
    _load()
    key = _key(user)
    row = _state.get(key) or {}
    if not row:
        # accrue() writes username-keyed rows whenever no accountId mapping
        # exists yet (fresh node, pre-migration account). Looking only at the
        # accountId row made the node forget its own ledger and stop enforcing
        # quotas while the panel was unreachable.
        name = str(user.get("username") or "").strip()
        if name:
            row = _state.get(name) or next(
                (_state.get(f"{pre}{name}") for pre in ALL_LOGIN_PREFIXES if _state.get(f"{pre}{name}")),
                {},
            )
    if row.get("day") != _today():
        row = {**row, "dayBytes": 0}
    # Relationship between the two byte figures:
    #   row["totalBytes"]  — everything THIS node has ever accrued for this
    #                        user via accrue(). Never reset (except reset_user).
    #   user["usedBytes"]  — the panel's fleet-wide running total, which the
    #                        panel builds partly from THIS node's own heartbeat
    #                        deltas plus every other node's.
    # These two views OVERLAP: bytes this node reported and the panel already
    # ingested show up in BOTH. Adding them ( totalBytes + carry ) therefore
    # double-counts, unboundedly worse the longer the node process lives, and
    # can prematurely trip the quota cutoff — a paying-customer-hostile
    # failure mode.
    #
    # Fix: use max() instead of sum(). If the panel's figure already reflects
    # what we locally accrued, `carry` is authoritative and >= totalBytes. If
    # the panel is unreachable / stale, `totalBytes` is authoritative and >=
    # carry. Either way we enforce against the larger of the two, never their
    # sum. Failure mode is "brief slight under-count while panel catches up
    # from another node's traffic," which is safer than blocking early.
    carry = int(user.get("usedBytes") or 0)
    local_total = int(row.get("totalBytes") or 0)
    total = max(carry, local_total)
    quota = float(user.get("quotaGb") or 0)
    if quota > 0 and total >= quota * GIB:
        return "quota"
    # Daily quota intentionally uses only the node-local dayBytes counter,
    # which resets at local midnight. The panel does not push a daily
    # equivalent of usedBytes, so there is no overlap to worry about here.
    daily = float(user.get("dailyQuotaGb") or 0)
    if daily > 0 and int(row.get("dayBytes") or 0) >= daily * GIB:
        return "daily-quota"
    return ""



# Fleet-wide "this account is finished everywhere" verdicts, keyed by both
# username and accountId, pushed on every heartbeat by the panel.
_fleet_blocks: dict[str, str] = {}


def set_fleet_blocks(blocks: dict | None) -> bool:
    """Store the panel's fleet verdicts. Returns True when they changed."""
    clean: dict[str, str] = {}
    for k, v in (blocks or {}).items():
        key = str(k or "").strip()
        reason = str(v or "").strip().lower()[:32]
        if key and reason:
            clean[key] = reason
    if clean == _fleet_blocks:
        return False
    _fleet_blocks.clear()
    _fleet_blocks.update(clean)
    return True


def _panel_verdict(user: dict) -> str:
    """The panel's own fleet-wide verdict for this account, if it sent one.

    A single node only ever sees its own bytes, so an account that blew its
    quota spread across ten nodes looked legal on each one of them and kept
    passing traffic while the panel row already read "Suspended". The panel now
    computes the verdict from the merged fleet ledger and ships it on every
    heartbeat; the node treats it as authoritative and refuses service at once.
    """
    for key in (str(user.get("accountId") or "").strip(), str(user.get("username") or "").strip()):
        if key and key in _fleet_blocks:
            return _fleet_blocks[key]

    raw = user.get("forceBlock") or user.get("blockedReason") or ""
    reason = str(raw or "").strip().lower()
    if reason:
        return reason[:32]
    status = str(user.get("status") or "").strip().lower()
    if status in ("suspended", "disabled", "deactivated", "expired", "banned"):
        return status
    if user.get("suspended") is True or user.get("disabled") is True:
        return "suspended"
    return ""


def filter_active(users: list[dict] | None) -> tuple[list[dict], dict[str, str]]:
    """Split the pushed set into (servable, {username: reason})."""
    keep: list[dict] = []
    blocked: dict[str, str] = {}
    for u in users or []:
        name = str(u.get("username") or "")
        if not name:
            continue
        verdict = _panel_verdict(u)
        if verdict:
            blocked[name] = verdict
            continue
        if _expired(u):
            blocked[name] = "expired"
            continue
        reason = _over_quota(u)
        if reason:
            blocked[name] = reason
            continue
        keep.append(u)
    return keep, blocked



def note_blocked(blocked: dict[str, str]) -> list[dict]:
    """Return newly blocked users as node events (deduped across beats)."""
    events: list[dict] = []
    for name, reason in (blocked or {}).items():
        if _blocked.get(name) == reason:
            continue
        _blocked[name] = reason
        events.append({"kind": "user.blocked", "user": name, "reason": reason, "ts": int(time.time() * 1000)})
    for name in [n for n in _blocked if n not in (blocked or {})]:
        _blocked.pop(name, None)
        events.append({"kind": "user.unblocked", "user": name, "ts": int(time.time() * 1000)})
    return events


# ── connect-time admission gate ─────────────────────────────────────────
# Deciding "may this user connect right now?" must cost microseconds, so the
# verdict is precomputed on every push/beat and published as empty marker
# files on tmpfs:
#
#   /run/autoscript-node/gate/managed/<user>   -> the panel manages this user
#   /run/autoscript-node/gate/allow/<user>     -> user may connect right now
#
# A login hook then only needs two `stat()` calls (unmanaged system accounts
# are never touched). No JSON parsing, no IPC, no panel round-trip.

GATE = pathlib.Path("/run/autoscript-node/gate")
_gate_allow: set[str] = set()
_gate_managed: set[str] = set()


def _sync_dir(path: pathlib.Path, wanted: set[str]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    have = {p.name for p in path.iterdir()} if path.exists() else set()
    for name in wanted - have:
        try:
            (path / name).touch()
        except Exception:
            pass
    for name in have - wanted:
        try:
            (path / name).unlink()
        except Exception:
            pass


def publish_gate(all_users: list[dict] | None, blocked: dict[str, str] | None) -> None:
    """Refresh the tmpfs admission markers (cheap: only diffs are written)."""
    blocked = blocked or {}
    import hashlib
    import re

    def login_names(username: object, account_id: object = None) -> set[str]:
        # LOGIN vs IDENTITY: the Linux login is reignovax-<username> plus any
        # existing legacy aliases (see ssh._login_name) — a human-facing label
        # only. Identity everywhere else is the account UUID.
        ident = str(username).strip() or str(account_id or "").strip()
        base = re.sub(r"[^A-Za-z0-9_-]", "-", ident) or "user"
        out: set[str] = set()
        for prefix in ALL_LOGIN_PREFIXES:
            raw = f"{prefix}{base}"
            if len(raw) <= 32:
                out.add(raw)
            else:
                keep = 32 - len(prefix) - 9
                out.add(f"{prefix}{base[:keep]}-{hashlib.sha256(base.encode()).hexdigest()[:8]}")
        return out

    ssh_users = [u for u in (all_users or []) if str(u.get("protocol") or "").lower() == "ssh"]
    managed = {
        login
        for u in ssh_users
        if u.get("username")
        for login in login_names(u.get("username"), u.get("accountId"))
    }
    # `blocked` is username-keyed; map each blocked username back to the login
    # of the account it belongs to, otherwise the gate would mark a name that
    # does not exist and the blocked account would keep being admitted.
    by_name = {str(u.get("username") or ""): u.get("accountId") for u in ssh_users}
    blocked_logins = {
        login for name in blocked for login in login_names(name, by_name.get(str(name)))
    }
    allow = managed - blocked_logins
    if managed == _gate_managed and allow == _gate_allow:
        return
    try:
        _sync_dir(GATE / "managed", managed)
        _sync_dir(GATE / "allow", allow)
    except Exception:
        return
    _gate_managed.clear()
    _gate_managed.update(managed)
    _gate_allow.clear()
    _gate_allow.update(allow)


def admit(name: str) -> bool:
    """O(1) verdict for one username (unmanaged accounts always pass)."""
    n = str(name or "")
    if not n:
        return False
    if not (GATE / "managed" / n).exists():
        return True
    return (GATE / "allow" / n).exists()
