"""Dedicated SSH usage reporter.

Why SSH gets its own channel
----------------------------
Xray hands the agent authoritative cumulative per-user counters, so its usage
rides the heartbeat and always lands. SSH has none of that: its bytes are
per-TCP-connection kernel counters that disappear with the connection, and the
heartbeat only shipped them as a *delta* folded into the Xray sample. Any beat
that was skipped (deep-idle cadence), rejected (clock skew / replay guard) or
lost in flight silently destroyed those bytes — which is exactly why Xray usage
kept moving in the panel while SSH stayed frozen at 0.

This module reports SSH on its own timer, independently of the heartbeat, and
reports **cumulative** per-user totals instead of deltas:

  * cumulative ⇒ a lost or retried POST costs nothing, the next one carries the
    whole truth again,
  * independent ⇒ SSH accounting no longer depends on Xray's stats API being
    reachable or on the heartbeat cadence,
  * the panel merges this per-node SSH plane with the per-node Xray plane, so
    each side reports itself and only the panel shows the merged number.
"""
from __future__ import annotations

import asyncio
from .ssh_namespace import LOGIN_PREFIX, PREVIOUS_LOGIN_PREFIX
import hashlib
import hmac
import json
import pathlib
import time

import httpx
from .http_client import async_client

from .config import Config
from . import nodecrypto
from .counter_delta import delta_since

ENDPOINT = "/api/public/node-ssh-usage"
HEARTBEAT_FALLBACK = "/api/public/node-heartbeat"
INTERVAL = 4.0
# Re-send an unchanged snapshot occasionally so a panel that lost its ledger
# (restart / migration) recovers without waiting for new traffic.
REFRESH_EVERY = 2

# Kernel-counter ledger. `marks.ssh_byte_totals()` reads exact per-account byte
# counters straight out of iptables/ip6tables, which is authoritative: it
# counts every byte of the tunnel including the ones a sampled `ss` snapshot
# misses between polls, and it keeps counting when a session is short-lived.
# The counters restart from zero whenever the rules are rebuilt (every panel
# push), so we hold our own lifetime ledger here and move it forward by
# reset-safe deltas.
KERNEL_STATE = pathlib.Path("/var/lib/autoscript-node/ssh-kernel-usage.json")
# Plausible ceiling for one 4 s report; a post-reset counter above this is
# residue from before the rebuild, not new traffic.
RESET_CREDIT_MAX = 32 * 1024 * 1024

_life: dict[str, dict[str, int]] = {}
_base: dict[str, dict[str, int]] = {}
_loaded = [False]
_quota_base: dict[str, dict[str, int]] = {}


def _load_kernel_state() -> None:
    if _loaded[0]:
        return
    _loaded[0] = True
    try:
        data = json.loads(KERNEL_STATE.read_text()) or {}
        for name, v in (data.get("life") or {}).items():
            _life[str(name)] = {"down": max(0, int(v.get("down") or 0)),
                                "up": max(0, int(v.get("up") or 0))}
    except Exception:
        pass


def _save_kernel_state() -> None:
    try:
        KERNEL_STATE.parent.mkdir(parents=True, exist_ok=True)
        tmp = KERNEL_STATE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"life": _life}, separators=(",", ":")))
        tmp.replace(KERNEL_STATE)
    except Exception:
        pass


def kernel_cumulative() -> dict[str, tuple[int, int]]:
    """username -> (download, upload) lifetime bytes from kernel counters.

    Empty when the marking rules are unavailable on this box, in which case the
    caller keeps using the session-sampling ledger.
    """
    try:
        from .services import marks
        raw = marks.ssh_byte_totals()
    except Exception:
        return {}
    if not raw:
        return {}
    _load_kernel_state()
    changed = False
    for name, (down, up) in raw.items():
        prev = _base.get(name)
        d_down = delta_since(down, (prev or {}).get("down"),
                             max_credit=RESET_CREDIT_MAX)
        d_up = delta_since(up, (prev or {}).get("up"),
                           max_credit=RESET_CREDIT_MAX)
        _base[name] = {"down": int(down), "up": int(up)}
        if d_down or d_up:
            slot = _life.setdefault(name, {"down": 0, "up": 0})
            slot["down"] += d_down
            slot["up"] += d_up
            changed = True
    if changed:
        _save_kernel_state()
    return {n: (v.get("down", 0), v.get("up", 0)) for n, v in _life.items()}


def _name_variants(name: str) -> set[str]:
    """Every spelling the kernel ledger can hold one account under."""
    out: set[str] = set()
    n = str(name or "").strip()
    if not n:
        return out
    out.add(n)
    # `vortexa-` is the only login prefix this agent creates.
    prefix = next((pre for pre in (LOGIN_PREFIX, PREVIOUS_LOGIN_PREFIX) if n.startswith(pre)), "")
    stem = n[len(prefix):]
    out.add(stem)
    out.add(f"{LOGIN_PREFIX}{stem}")
    out.add(f"{PREVIOUS_LOGIN_PREFIX}{stem}")
    return out


def forget(names) -> None:
    """Erase the kernel-counter SSH lifetime ledger for deleted accounts.

    THIS IS THE RECYCLED-USERNAME LEAK. ``_life`` is a durable per-username
    lifetime total (``/var/lib/autoscript-node/ssh-kernel-usage.json``) and
    ``_payload`` reports ``max(sampled, kernel)``. Deleting an account cleared
    the *sampled* ledger only, so the kernel row survived and the next account
    created with the same username was reported at the deleted holder's
    lifetime total on its very first snapshot — which the panel then billed as
    that new account's usage.
    """
    drop: set[str] = set()
    for n in names or []:
        drop |= _name_variants(n)
    if not drop:
        return
    _load_kernel_state()
    hit = False
    for n in drop:
        if _life.pop(n, None) is not None:
            hit = True
        _base.pop(n, None)
    if hit:
        _save_kernel_state()


def _payload(cfg: Config) -> dict:
    from .services import sshsess

    rows = sshsess.sample()
    # Fold the newest sample in before reading the lifetime counters, so a
    # tunnel that just moved data is reported on this pass and not the next.
    try:
        sshsess.accumulate(rows)
    except Exception:
        pass
    users = {
        user: {"down": int(dn), "up": int(up)}
        for user, (dn, up) in sshsess.cumulative().items()
    }
    # NOTE — the kernel mark counters are deliberately NOT reported.
    #
    # `marks.sync()` marks packets by `-m owner --uid-owner <login uid>`, and
    # sshd owns BOTH legs of a tunnel: the socket back to the customer AND the
    # socket it opens to the target host for the customer's forwarded / SOCKS
    # traffic. One downloaded byte is therefore counted twice (once as node
    # ingress from the internet -> "upload", once as node egress to the client
    # -> "download"), and a third time when the session arrives through the
    # loopback SSH-over-WS / stunnel bridge. Taking `max(sampled, kernel)`
    # meant that inflated figure always won, which is why 80 MB of real
    # traffic was billed as ~330 MB.
    #
    # The sampled ledger counts inbound sshd sockets only (see
    # `sshsess._sample_uncached`), i.e. exactly one copy of each byte in each
    # direction, so it is the authoritative source. The kernel counters stay
    # installed for shaping/enforcement only.

    # SSH moved to a dedicated cumulative reporting channel, but the node's
    # daily-quota ledger still needs reset-safe *deltas*. Without this bridge,
    # SSH-only accounts could never hit dailyQuotaGb even while panel usage
    # increased correctly.
    quota_delta: dict[str, dict[str, int]] = {}
    for name, total in users.items():
        prev = _quota_base.get(name)
        down = int(total.get("down") or 0)
        up = int(total.get("up") or 0)
        d_down = delta_since(down, (prev or {}).get("down"), max_credit=RESET_CREDIT_MAX)
        d_up = delta_since(up, (prev or {}).get("up"), max_credit=RESET_CREDIT_MAX)
        _quota_base[name] = {"down": down, "up": up}
        if d_down or d_up:
            quota_delta[name] = {"down": d_down, "up": d_up}
    if quota_delta:
        try:
            from .services import enforce
            enforce.accrue(quota_delta)
        except Exception as e:
            print("[warn] ssh daily-quota accrue failed: %s" % e, flush=True)
    ips: dict[str, list[str]] = {}
    for name, addrs in (sshsess.ips_by_user(rows) or {}).items():
        if name and addrs:
            ips[name] = addrs
    return {
        "nodeId": cfg.node_id,
        "ts": int(time.time()),
        "users": users,
        # Per-user, per-direction bytes since the previous report. The panel
        # needs these to fill the minute/hour buckets behind the LAST HOUR /
        # TODAY / THIS WEEK cards; a cumulative-only payload can raise the
        # all-time total while every period card stays at 0 B.
        "delta": quota_delta,
        "ips": ips,
        "online": sorted(ips.keys()),
    }




async def run(cfg: Config, interval: float = INTERVAL) -> None:
    secret = (cfg.shared_secret or "").encode()
    last_sig = ""
    tick = 0
    async with async_client(timeout=10) as client:
        while True:
            try:
                payload = _payload(cfg)
                sig_now = json.dumps(
                    {"u": payload["users"], "i": payload["ips"]},
                    sort_keys=True,
                    separators=(",", ":"),
                )
                tick += 1
                if not payload["users"] and not payload["ips"]:
                    await asyncio.sleep(interval)
                    continue
                if sig_now == last_sig and tick % REFRESH_EVERY != 0:
                    await asyncio.sleep(interval)
                    continue
                body = json.dumps(payload, separators=(",", ":"))
                ts = str(int(time.time()))
                headers = {"Content-Type": "application/json"}
                if cfg.bearer:
                    headers["Authorization"] = f"Bearer {cfg.bearer}"
                if secret:
                    headers["X-Timestamp"] = ts
                    headers.update(nodecrypto.sig_headers(secret, f"{ts}.{body}"))
                response = await client.post(
                    f"{cfg.master}{ENDPOINT}", content=body, headers=headers
                )
                if response.status_code == 404:
                    # Older panel builds do not have the dedicated SSH route yet.
                    # Fall back to the heartbeat route with the same cumulative
                    # SSH ledger so usage lands instead of logging 404 forever.
                    deltas = payload.get("delta", {}) or {}
                    hb_payload = {
                        "nodeId": cfg.node_id,
                        "ts": payload["ts"],
                        "onlineUsers": payload.get("online", []),
                        "userIps": payload.get("ips", {}),
                        "userTotalsByProto": {
                            u: {
                                "xray": 0,
                                "ssh": int(v.get("down", 0)) + int(v.get("up", 0)),
                                "zivpn": 0,
                            }
                            for u, v in payload.get("users", {}).items()
                        },
                        # Without the directional deltas the panel drops the
                        # gain from the time series (it refuses to invent a
                        # direction), leaving every period card at 0 B.
                        # `userDelta` is the key the panel gates series
                        # crediting on — omitting it made the fallback raise
                        # only the all-time Total.
                        "userDelta": {
                            u: int(d.get("down", 0)) + int(d.get("up", 0))
                            for u, d in deltas.items()
                        },
                        "userDeltaDown": {
                            u: int(d.get("down", 0)) for u, d in deltas.items()
                        },
                        "userDeltaUp": {
                            u: int(d.get("up", 0)) for u, d in deltas.items()
                        },
                        "userDeltaByProto": {
                            u: {
                                "xray": 0,
                                "ssh": int(d.get("down", 0)) + int(d.get("up", 0)),
                                "zivpn": 0,
                            }
                            for u, d in deltas.items()
                        },
                    }


                    body = json.dumps(hb_payload, separators=(",", ":"))
                    ts = str(int(time.time()))
                    if secret:
                        headers["X-Timestamp"] = ts
                        headers.update(nodecrypto.sig_headers(secret, f"{ts}.{body}"))
                    response = await client.post(
                        f"{cfg.master}{HEARTBEAT_FALLBACK}", content=body, headers=headers
                    )
                # Do not mark a rejected/lost snapshot as delivered. The old
                # path ignored 401/404/5xx responses and then suppressed the
                # unchanged report for five minutes, making a transient panel
                # or clock/config problem look like frozen SSH usage.
                response.raise_for_status()
                last_sig = sig_now
            except Exception as e:
                print(f"[warn] ssh usage report failed: {e}", flush=True)
            await asyncio.sleep(interval)
