"""Per-user online detection from real Xray traffic counters.

Remnawave-style semantics: a user is "online" only when the node measured
actual traffic for that user since the previous sample. Even 1 KB counts, but
a user with an installed config who is not passing bytes is NOT online.

Source of truth is Xray's stats API (`xray api statsquery`), which returns
cumulative `user>>><email>>>>traffic>>>uplink|downlink` counters. We keep the
previous sample in memory and report the delta.
"""
from __future__ import annotations

import json
import logging
import pathlib
import subprocess
import time
from typing import Callable, Optional

from .counter_delta import delta_since

log = logging.getLogger("autoscript.node.xray_stats")

# Bug 1: every failure path here used to `return {}, 0, 0`, so a node whose
# xray binary is missing, whose stats API port is closed, or whose config has
# no `stats`/`policy` block simply reported "0 bytes" forever and the panel
# showed usage stuck at 0 with nothing in the logs. Every failure is now named
# once per _DIAG_EVERY seconds.
_DIAG_EVERY = 120.0
_last_diag: dict[str, float] = {}


def _diag(key: str, msg: str, *args) -> None:
    now = time.time()
    if now - _last_diag.get(key, 0.0) < _DIAG_EVERY:
        return
    _last_diag[key] = now
    log.warning(msg, *args)


# Auto-repair of a stats-less xray config. Restarting xray drops live
# connections, so this is heavily rate-limited and only fires while the API
# reports no user counters at all.
_REPAIR_EVERY = 900.0
_last_repair: list[float] = [0.0]


def _repair_stats_config() -> None:
    now = time.time()
    if now - _last_repair[0] < _REPAIR_EVERY:
        return
    _last_repair[0] = now
    try:
        from .services import xray as xray_svc

        if xray_svc.ensure_stats_config(restart_if_changed=True):
            log.warning("xray config lacked per-user stats — repaired and restarted xray")
    except Exception as exc:  # noqa: BLE001
        log.warning("xray stats config repair failed: %s: %s", type(exc).__name__, exc)

# Optional hook wired by heartbeat.py so a detected Xray counter reset shows up
# in the operator event feed instead of being invisible. Left as a module-level
# attribute (rather than a hard import) to keep this module import-safe when
# heartbeat isn't loaded (unit tests, tooling).
on_reset: Optional[Callable[..., None]] = None


def _report_reset(source: str, old: int, new: int) -> None:
    cb = on_reset
    if cb is None:
        return
    try:
        cb(source=source, old=old, new=new)
    except Exception:
        pass

# Smallest delta that counts as "this user is really connected".
# 1 KiB over a 15 s beat is well below any real session but above zero-noise.
ONLINE_MIN_BYTES = 1024

# Presence also needs proof the CLIENT is still there: some upload from the
# device within this window. Behind a CDN (or any buffering proxy) the edge
# keeps the origin connection open after the customer disconnects, so Xray
# keeps pushing download bytes into a dead stream for minutes. Download-only
# movement therefore never keeps an account online on its own; a connected
# device always sends something (requests, ACK frames, DNS, keepalives).
UPLINK_FRESH_SEC = 45.0
UPLINK_MIN_BYTES = 1
# account email -> monotonic time of the last measured client upload.
_last_uplink_at: dict[str, float] = {}


def _direct_alive(email: str) -> bool:
    try:
        from .services import limits
        return bool(limits.direct_alive(email))
    except Exception:
        return False

# Most a single account can plausibly move between two samples (~15 s beat at
# a very generous 1 Gbps ≈ 1.8 GiB, but real capped accounts are far below
# this). A post-reset counter above this bound is residue, not fresh traffic,
# so it is credited as zero instead of inflating the customer's usage.
RESET_CREDIT_MAX = 64 * 1024 * 1024


STATS_API = "127.0.0.1:10085"
STATE_FILE = pathlib.Path("/var/lib/autoscript-node/xray-counter-baseline.json")

# Bytes measured by Xray but not yet backed by real wire bytes (see reconcile).
# Nothing is discarded until a user banks more than PENDING_MAX, which only a
# sustained inflation source can reach.
PENDING_MAX = 256 * 1024 * 1024
PENDING_IDLE_SEC = 30.0
# Xray stream counters include proxy hops and framing, so they are not a
# billing source by themselves. Pending bytes are released only when the
# client-leg kernel counters observe the same direction. An earlier timeout
# released raw Xray bytes after 24 seconds of silent wire counters; that is why
# a 56 MB download could be billed as 175 MB on xHTTP/WS paths. Keeping pending
# bytes is conservative during an accounting-chain outage, but never invoices
# traffic that did not cross the customer-facing leg.
_pending: dict[str, dict[str, int]] = {}
_pending_seen: dict[str, float] = {}
# email -> monotonic time the currently-banked bytes started waiting
_pending_since: dict[str, float] = {}
# monotonic time the wire counters last showed ZERO movement for a whole beat
_blind_since: float = 0.0




def _load_state() -> tuple[dict[str, int], dict[str, int], dict[str, int], dict[str, int | None]]:
    """Restore the last cumulative snapshot so an agent restart is invisible
    to accounting. Xray counters usually survive an agent-only restart, and an
    Xray restart is handled by ``delta_since`` when the new value is lower."""
    try:
        data = json.loads(STATE_FILE.read_text())
        up = {str(k): max(0, int(v)) for k, v in (data.get("up") or {}).items()}
        down = {str(k): max(0, int(v)) for k, v in (data.get("down") or {}).items()}
        total = {name: up.get(name, 0) + down.get(name, 0) for name in set(up) | set(down)}
        direction = data.get("aggregate") or {}
        agg = {
            "up": max(0, int(direction["up"])) if direction.get("up") is not None else None,
            "down": max(0, int(direction["down"])) if direction.get("down") is not None else None,
        }
        return total, up, down, agg
    except Exception:
        return {}, {}, {}, {"up": None, "down": None}


def _save_state() -> None:
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({
            "up": _prev_up,
            "down": _prev_down,
            "aggregate": _dir,
        }, separators=(",", ":")))
        tmp.replace(STATE_FILE)
    except Exception:
        pass

# email -> cumulative bytes (uplink + downlink) at the previous sample
_prev, _prev_up, _prev_down, _dir = _load_state()
# email -> cumulative uplink / downlink at the previous sample
# cumulative uplink/downlink totals at the previous sample (None = no baseline)



# The xray CLI's own gRPC deadline (`-t`, default 3 s) used to equal the
# subprocess timeout, so a slow cold start of the ~30 MB binary or a busy
# Xray was killed before the CLI could print its real error and every beat
# lost 3 s. The CLI now gets its own deadline, the subprocess a wider one, and
# an unreachable API is detected by a sub-second TCP probe first.
STATS_CLI_TIMEOUT_S = 5
STATS_PROC_TIMEOUT_S = 8.0
STATS_PROBE_TIMEOUT_S = 0.5
# Counters are cumulative, so skipping a sample loses no bytes: the next
# successful read diffs against the same baseline. After a timeout the sampler
# backs off instead of stalling every heartbeat behind a hung API.
STATS_BACKOFF_S = 30.0
_skip_until: list[float] = [0.0]


def _api_listening() -> bool:
    import socket

    host, _, port = STATS_API.rpartition(":")
    try:
        with socket.create_connection((host, int(port)), timeout=STATS_PROBE_TIMEOUT_S):
            return True
    except OSError:
        return False


def _query() -> tuple[dict[str, dict[str, int]], int, int]:
    """(per-user {up,down} cumulative bytes, cumulative uplink, cumulative downlink)."""
    if time.monotonic() < _skip_until[0]:
        return {}, 0, 0
    if not _api_listening():
        _diag(
            "closed",
            "xray stats API is not listening on %s (xray stopped/restarting or the api-in "
            "inbound is missing) — check `systemctl status xray` and `ss -lntp | grep %s`",
            STATS_API, STATS_API.split(":")[-1],
        )
        _repair_stats_config()
        return {}, 0, 0
    try:
        r = subprocess.run(
            ["xray", "api", "statsquery", f"--server={STATS_API}",
             "-t", str(STATS_CLI_TIMEOUT_S), "-pattern", "user>>>"],
            capture_output=True,
            text=True,
            timeout=STATS_PROC_TIMEOUT_S,
        )
        if r.returncode != 0:
            err = (r.stderr or r.stdout or "").strip().splitlines()
            _diag(
                "rc",
                "xray statsquery failed (rc=%s) against %s: %s — usage will stay at 0 "
                "until this is fixed (is the stats API listening? `ss -lntp | grep %s`)",
                r.returncode, STATS_API, err[-1] if err else "no output", STATS_API.split(":")[-1],
            )
            return {}, 0, 0
        if not r.stdout.strip():
            _diag("empty", "xray statsquery returned an empty body from %s", STATS_API)
            return {}, 0, 0
        data = json.loads(r.stdout)
    except FileNotFoundError:
        _diag("nobin", "xray binary not found on PATH — per-user usage cannot be collected")
        return {}, 0, 0
    except subprocess.TimeoutExpired:
        _skip_until[0] = time.monotonic() + STATS_BACKOFF_S
        _diag(
            "timeout",
            "xray statsquery did not answer within %ss against %s (port is open, so xray "
            "is overloaded or hung) — pausing usage reads for %ss; no bytes are lost",
            int(STATS_PROC_TIMEOUT_S), STATS_API, int(STATS_BACKOFF_S),
        )
        return {}, 0, 0
    except json.JSONDecodeError:
        _diag("json", "xray statsquery returned non-JSON output — cannot read usage counters")
        return {}, 0, 0
    except Exception as exc:  # pragma: no cover - defensive
        _diag("other", "xray statsquery error: %s: %s", type(exc).__name__, exc)
        return {}, 0, 0

    # Xray emits the same user counter once per inbound the email is added to
    # (vless+vmess+trojan / multiple transports). Summing those rows multiplied
    # real traffic 2-4x — a 40 MB download read as 80 MB. Take the MAX per
    # (email, direction) instead, exactly like the panel-side poller does.
    per_dir: dict[str, dict[str, int]] = {}
    for stat in data.get("stat") or []:
        name = str(stat.get("name") or "")
        if not name.startswith("user>>>"):
            continue
        parts = name.split(">>>")
        if len(parts) < 4:
            continue
        email = parts[1]
        kind = parts[3]
        try:
            value = max(0, int(stat.get("value") or 0))
        except Exception:
            value = 0
        slot = per_dir.setdefault(email, {"up": 0, "down": 0})
        if kind == "uplink":
            slot["up"] = max(slot["up"], value)
        elif kind == "downlink":
            slot["down"] = max(slot["down"], value)

    if not per_dir:
        # The API answered but knows no user counters. This is the classic
        # "usage stuck at 0 with a healthy node" case: xray's config is missing
        # the top-level `stats: {}` object and/or
        # `policy.levels."0".statsUserUplink/statsUserDownlink: true`.
        # Don't just complain about it — repair the on-disk config and restart
        # xray so the counters exist from the next sample onward. Throttled by
        # _REPAIR_EVERY so a genuinely idle node can't restart xray in a loop.
        _repair_stats_config()
        _diag(
            "nousers",
            "xray stats API answered but reported no user>>> counters — enable "
            '`"stats": {}` and policy.levels."0".statsUserUplink/statsUserDownlink '
            "in the xray config, then restart xray; usage stays 0 without them",
        )
    else:
        _last_diag.clear()

    up = sum(s["up"] for s in per_dir.values())
    down = sum(s["down"] for s in per_dir.values())
    return per_dir, up, down


def sample() -> dict:
    """Return per-user online/delta plus VPN-only up/down byte deltas.

    `available` is False when Xray's stats API cannot be reached — the caller
    then falls back to socket counting instead of reporting "0 users online".
    """
    per_dir, up, down = _query()
    if not per_dir:
        return {
            "available": False, "online": [], "delta": {},
            "deltaUp": {}, "deltaDown": {}, "deltaByProto": {},
            "upDelta": 0, "downDelta": 0,
        }

    # One operator-visible event per xray-core counter reset (config push,
    # upgrade, crash). Emitted from the aggregate so a fleet of accounts does
    # not produce one alert each, and so a reset stays visible even though the
    # per-user math below handles it silently.
    prev_up, prev_down = _dir.get("up"), _dir.get("down")
    if (prev_up is not None and up < prev_up) or (prev_down is not None and down < prev_down):
        _report_reset("xray.aggregate", int((prev_up or 0) + (prev_down or 0)), int(up + down))

    online: list[str] = []

    delta: dict[str, int] = {}
    delta_up: dict[str, int] = {}
    delta_down: dict[str, int] = {}
    # Real per-protocol per-user split (Task 3 in the panel bug list). Xray's
    # stats API tells us with certainty which bytes came through an Xray inbound
    # for a given account, so anything counted here belongs to the xray bucket.
    # SSH and ZIVPN don't expose a per-user byte counter on the box, so we do
    # NOT invent numbers for them — those keys stay absent for this user, and
    # the panel keeps its account.protocol fallback for accounts we saw no
    # Xray traffic from. Result: a dual-protocol account that actually uses
    # Xray is no longer misattributed to SSH just because its account row's
    # `protocol` label happens to say "ssh".
    delta_by_proto: dict[str, dict[str, int]] = {}
    for email, slot in per_dir.items():
        total = slot["up"] + slot["down"]
        before = _prev.get(email)
        before_up = _prev_up.get(email)
        before_down = _prev_down.get(email)
        _prev[email] = total
        _prev_up[email] = slot["up"]
        _prev_down[email] = slot["down"]
        if before is None:
            # Unknown baseline: on the very first sample (or the first sample
            # after an aggregate reset) we cannot tell whether the bytes are
            # historic, so stay conservative and report offline.
            continue
        # Per-user reset can also happen on its own (an inbound was recreated
        # under the hood without the aggregate going negative). On a reset the
        # post-reset value is credited only when it is plausible for a single
        # sample interval; a larger figure is pre-reset residue and crediting
        # it whole is what made usage jump by ~12 MB after a config push.
        raw_up_delta = delta_since(slot["up"], before_up,
                                   max_credit=RESET_CREDIT_MAX)
        raw_down_delta = delta_since(slot["down"], before_down,
                                     max_credit=RESET_CREDIT_MAX)
        # The bandwidth provider bills both directions crossing the interface.
        # Keep the real Xray upload + download sum, matching SSH and the panel's
        # directional ledger instead of silently discarding the smaller side.
        moved = raw_up_delta + raw_down_delta
        mono = time.monotonic()
        if raw_up_delta >= UPLINK_MIN_BYTES:
            _last_uplink_at[email] = mono
        # Accounting and presence are different decisions. Credit every real
        # byte delta; only require 1 KiB before declaring the user online.
        # Coupling these used to silently discard small intervals, especially
        # the first post-restart sample, so totals could stick below reality.
        if moved > 0:
            delta[email] = moved
            delta_up[email] = raw_up_delta
            delta_down[email] = raw_down_delta
            delta_by_proto[email] = {"xray": moved, "ssh": 0, "zivpn": 0}
        uplink_at = _last_uplink_at.get(email)
        client_alive = uplink_at is not None and mono - uplink_at <= UPLINK_FRESH_SEC
        if not client_alive and moved >= ONLINE_MIN_BYTES:
            # Long download with no upload: still online if the device is
            # connected directly and its own socket to us is open.
            client_alive = _direct_alive(email)
        if moved >= ONLINE_MIN_BYTES and client_alive:
            online.append(email)

    # A user with no traffic in the window is simply omitted from the stats
    # response — that is "unchanged", NOT "gone". Dropping the baseline here
    # made the next appearance look like a fresh counter and lose an interval
    # (or, worse, look like a reset). Baselines are removed only by `forget()`
    # on the account-delete path.


    # Build aggregate movement from the per-user deltas we just measured.
    # Diffing the aggregate cumulative sum is wrong when an account is deleted:
    # the sum falls and looks exactly like a process reset, causing the entire
    # remaining lifetime total to be credited again. Per-user baselines cleanly
    # distinguish normal churn and still handle a real Xray counter reset.
    up_delta = sum(delta_up.values())
    down_delta = sum(delta_down.values())
    _dir["up"], _dir["down"] = up, down
    _save_state()

    return {
        # The query succeeded and returned real per-user counters. Per-user
        # first-sample conservatism is expressed via an empty `online` list,
        # NOT by lying about stats-API availability.
        "available": True,
        "online": online,
        "delta": delta,
        "deltaUp": delta_up,
        "deltaDown": delta_down,
        "deltaByProto": delta_by_proto,
        # Real VPN (Xray) bytes moved since the previous sample — not NIC totals.
        "upDelta": up_delta,
        "downDelta": down_delta,
    }


def reconcile(sample: dict, wire_down_delta: int, wire_up_delta: int) -> dict:
    """Reconcile Xray's per-user counters against real client-leg wire bytes.

    Two opposite complaints came from the same root cause:

      * over-count — Xray meters every byte it writes to a socket, including
        loopback proxy hops (nginx -> xray), TLS/WS framing and retransmits, so
        a CDN-fronted download read several times the payload the customer's app
        reported;
      * under-count — the previous fix (a per-beat cap) THREW AWAY the trimmed
        bytes, so a burst that straddled the sampling boundary was lost forever
        and long sessions drifted low.

    The reconciliation below fixes both because nothing is ever discarded and
    nothing is ever invented:

      * every measured byte goes into a per-user PENDING bucket,
      * each beat may credit at most what the kernel's iptables client-leg
        counters say really crossed the wire for the Xray plane,
      * whatever does not fit stays pending and is credited on a later beat as
        soon as the wire counters catch up.

    ``wire_down_delta`` / ``wire_up_delta`` are this interval's Xray client-leg
    bytes (download to customer / upload from customer). The caller invokes
    this only when those counters are available. A zero-wire interval therefore
    banks Xray movement as pending instead of passing inflated raw bytes through.
    """
    if not sample or not sample.get("available"):
        return sample
    raw_up = {k: max(0, int(v or 0)) for k, v in (sample.get("deltaUp") or {}).items()}
    raw_down = {k: max(0, int(v or 0)) for k, v in (sample.get("deltaDown") or {}).items()}
    active = set(raw_up) | set(raw_down) | set(sample.get("online") or [])
    # Pending is only a same-session reconciliation buffer. Once an account has
    # no movement in the current Xray sample, later wire traffic belongs to
    # other active users and must not be handed to this disconnected account.
    # Keeping these stale buckets is what made download usage continue rising
    # after the VPN had already been switched off.
    now = time.monotonic()
    for email in active:
        _pending_seen[email] = now
    for email in list(_pending):
        if email not in active and now - _pending_seen.get(email, 0.0) > PENDING_IDLE_SEC:
            _pending.pop(email, None)
            _pending_seen.pop(email, None)
            _pending_since.pop(email, None)
    for email in set(raw_up) | set(raw_down):
        slot = _pending.setdefault(email, {"up": 0, "down": 0})
        if slot["up"] + slot["down"] <= 0:
            _pending_since[email] = now
        _pending_since.setdefault(email, now)
        slot["up"] = min(PENDING_MAX, slot["up"] + raw_up.get(email, 0))
        slot["down"] = min(PENDING_MAX, slot["down"] + raw_down.get(email, 0))

    credit_up = _hand_out("up", wire_up_delta)
    credit_down = _hand_out("down", wire_down_delta)

    # Never release raw Xray stream counters just because the wire counters are
    # quiet. They include internal proxy hops, so doing so turns transport
    # overhead into customer usage. Pending data is released on the next real
    # client-leg sample by _hand_out above.
    # Buckets fully drained this beat start their wait over from the next bytes.
    for email, slot in _pending.items():
        if slot.get("up", 0) + slot.get("down", 0) <= 0:
            _pending_since[email] = now

    delta: dict[str, int] = {}
    by_proto: dict[str, dict[str, int]] = {}
    for email in set(credit_up) | set(credit_down):
        moved = credit_up.get(email, 0) + credit_down.get(email, 0)
        if moved <= 0:
            continue
        delta[email] = moved
        prev = dict((sample.get("deltaByProto") or {}).get(email) or {})
        prev["xray"] = moved
        prev.setdefault("ssh", 0)
        prev.setdefault("zivpn", 0)
        by_proto[email] = prev

    out = dict(sample)
    out["delta"] = delta
    out["deltaUp"] = {k: v for k, v in credit_up.items() if v > 0}
    out["deltaDown"] = {k: v for k, v in credit_down.items() if v > 0}
    out["deltaByProto"] = by_proto
    out["upDelta"] = sum(credit_up.values())
    out["downDelta"] = sum(credit_down.values())
    return out


def _hand_out(direction: str, allowance: int) -> dict[str, int]:
    """Distribute this beat's wire allowance across the pending buckets."""
    allowance = max(0, int(allowance))
    total = sum(max(0, s.get(direction, 0)) for s in _pending.values())
    out: dict[str, int] = {}
    if total <= 0 or allowance <= 0:
        return out
    if allowance >= total:
        for email, slot in _pending.items():
            give = max(0, slot.get(direction, 0))
            slot[direction] = 0
            if give:
                out[email] = give
        return out
    factor = allowance / total
    for email, slot in _pending.items():
        have = max(0, slot.get(direction, 0))
        if not have:
            continue
        give = min(have, int(have * factor))
        slot[direction] = have - give
        if give:
            out[email] = give
    return out



def forget(emails) -> None:
    """Drop the cumulative baselines for accounts the panel deleted.

    Called from the user-apply path. The baselines are per Xray ``email``; a
    deleted account's row must go so the node stops re-reporting it, and the
    next account created with the same username starts measuring from the
    counter value it finds rather than inheriting a lifetime total.
    """
    for email in list(emails or []):
        name = str(email or "").strip()
        if not name:
            continue
        _prev.pop(name, None)
        _prev_up.pop(name, None)
        _prev_down.pop(name, None)
        _pending.pop(name, None)
        _pending_seen.pop(name, None)
        _pending_since.pop(name, None)
        _last_uplink_at.pop(name, None)
    _save_state()



