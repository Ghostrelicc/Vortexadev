"""15 s keepalive with CPU / RAM / NIC snapshot. HMAC-signed to the master."""
from __future__ import annotations
import os
import asyncio
import concurrent.futures
import gzip
import hmac
import hashlib
import json
import pathlib
import random
import re
import subprocess
import time
import httpx
import psutil
from .config import Config
from .handshake import handshake, cert_fingerprint
from .http_client import async_client
from . import xray_stats
from . import nodecrypto
from .ssh_namespace import ALL_LOGIN_PREFIXES

# Capabilities advertised on every beat (signature + sealing algorithms).
_CAPS = nodecrypto.caps()
from .counter_delta import delta_since
from . import sessions as session_probe
from . import svcstat
from . import banner as banner_writer
from .services import xray as xray_svc
from .services import ssh as ssh_svc
from .services import zivpn as zivpn_svc
from .services import cert_health
from .services import wg as wg_svc
from .services import mtproto as mtp_svc
from .webhook import fire_webhook





STATE_FILE = pathlib.Path("/var/lib/autoscript-node/vpn-traffic.json")
# accountId -> username, persisted. `_last_user_set` is memory-only, so after an
# agent restart (or before the first push lands) the agent had NO way to turn an
# Xray `email` — which is the account UUID — back into a display name: session
# rows then reported the raw UUID in the panel's "Account" column, and telemetry
# keyed by username could not be re-keyed onto the UUID ledger.
IDENTITY_FILE = pathlib.Path("/var/lib/autoscript-node/account-identity.json")
# Written by install.sh only after EVERY phase (nginx · Xray · SSH · ZIVPN ·
# certs · agent) succeeded. Until it exists the panel keeps the node as
# "Installing" instead of flipping it to Online on the first beat.
INSTALL_MARKER = pathlib.Path("/var/lib/autoscript-node/install-complete.json")


def _self_bench():
    try:
        from .services import netbench
        return netbench.self_report(_install_complete())
    except Exception:
        return None


def _install_complete() -> bool:
    try:
        return INSTALL_MARKER.is_file()
    except Exception:
        return False


def _reality_public() -> dict:
    facts = {}
    try:
        from .services import reality
        facts = reality.public_params()
    except Exception:
        pass
    address = _own_public_ip()
    if address:
        facts["directAddress"] = address
    info = zivpn_svc.public_info()
    if info:
        facts["zivpn"] = info
    return facts


def _config_warnings() -> list:
    try:
        from .services import xray as _x
        return list(_x.last_config_warnings)[:20]
    except Exception:
        return []


def _config_status() -> list:
    try:
        from .services import xray as _x
        return [dict(x) for x in _x.last_config_status][:100]
    except Exception:
        return []


def _reality_rev() -> str:
    try:
        from .services import reality
        return reality.current_rev()
    except Exception:
        return ""


def _apply_reality_keys(bundle: dict, secret: bytes) -> None:
    from .services import enforce, reality, xray

    with _enforce_lock:
        cached = _last_user_set[0]
        if not cached:
            return
        previous = reality._read(reality.REALITY_ENV)
        try:
            if not reality.apply_panel(bundle, secret):
                return
        except Exception as exc:
            print(f"[warn] REALITY settings could not be saved: {exc}", flush=True)
            return
        try:
            users, _ = enforce.filter_active(cached.get("xray") or [])
            xray.apply_users(users, cached.get("policy") or {}, keep_previous=True)
        except Exception as exc:
            reality._write(previous, reality.REALITY_ENV)
            print(f"[warn] REALITY settings remain pending: {exc}", flush=True)
            return
        print("[info] REALITY settings applied", flush=True)


def _install_domains() -> dict:
    """Domains chosen during install.sh (root VPN domain + API/RPC domain).

    The panel used to invent these from its own hostname when it discovered a
    node from a heartbeat, which made every node advertise the panel domain
    (and then fall back to the raw IP in configs). Reporting the real values
    on every beat keeps the fleet row truthful.
    """
    out = {"vpnDomain": "", "panelDomain": ""}
    try:
        data = json.loads(INSTALL_MARKER.read_text())
        if isinstance(data, dict):
            for k in out:
                v = data.get(k)
                if isinstance(v, str) and v.strip():
                    out[k] = v.strip().lower()
    except Exception:
        pass
    for k, env in (("vpnDomain", "VPN_DOMAIN"), ("panelDomain", "PANEL_DOMAIN")):
        if not out[k]:
            out[k] = (os.environ.get(env) or "").strip().lower()
    return out


# Units shipped with the boot ("hello") beat so the panel already holds the
# stack's logs the moment a node connects — before any customer is attached
# and without the operator having to hit Refresh / open an SSH session.
LOG_UNITS = ("xray", "zivpn", "ssh", "nginx", "autoscript-node")

# ---------------------------------------------------------------------------
# Node event queue.
# Anything worth telling a human about (service died, user hit quota, cert
# renewed, disk pressure, agent restarted) is queued here and rides the next
# heartbeat. The panel stores it in the alert feed AND forwards it to the
# Telegram admin chats — the node itself never talks to Telegram.
# ---------------------------------------------------------------------------
_events: list[dict] = []
_down_prev: set[str] = set()
_EVENT_CAP = 40


# WebSocket push hook injected by rpc.py
push_event_hook = None

def push_event(kind: str, **fields) -> None:
    if len(_events) >= _EVENT_CAP:
        _events.pop(0)
    msg = {"kind": kind, "ts": int(time.time() * 1000),
                    **{k: v for k, v in fields.items() if v is not None}}
    _events.append(msg)
    if push_event_hook:
        try: push_event_hook(kind, **fields)
        except: pass
    
    # Independent outbound webhook dispatcher (Telegram/Discord/etc.)
    fire_webhook(kind, **fields)




def drain_events() -> list[dict]:
    out = list(_events)
    _events.clear()
    return out


def _on_counter_reset(source: str | None = None, old: int = 0, new: int = 0) -> None:
    """Route reset detections from counter_delta callers into the alert feed."""
    push_event("counter.reset", source=source, old=int(old), new=int(new))


# Let xray_stats surface Xray-side resets through the same event queue without
# forcing that module to import heartbeat (which would create a cycle).
xray_stats.on_reset = _on_counter_reset

# Same trick for the shaper: when a speed cap cannot actually be installed
# (foreign qdisc, or the client only ever reaches us through a CDN hop) the
# panel needs to hear about it instead of showing a cap that does nothing.
try:
    from .services import limits as _limits_svc

    _limits_svc.on_event = push_event
except Exception:
    pass





def _log_bundle(lines: int = 60) -> dict:
    """journalctl tails for the VPN stack + the installer's certificate log."""
    out: dict[str, str] = {}
    for unit in LOG_UNITS:
        try:
            r = subprocess.run(
                ["journalctl", "-u", unit, "-n", str(lines), "--no-pager",
                 "--output", "short-iso"],
                capture_output=True, text=True, timeout=6,
            )
            text = (r.stdout or r.stderr or "").strip()
        except Exception as e:
            text = f"unavailable: {e}"
        out[unit] = text[-8000:] or "no entries"
    try:
        with open("/var/log/autoscript/cert.log", "r", encoding="utf-8", errors="ignore") as f:
            out["certificate"] = ("".join(f.readlines()[-lines:]).strip() or "no entries")[-8000:]
    except Exception:
        pass
    return out



_VPN_KEYS = (
    "rx", "tx",
    "xray_rx", "xray_tx",
    "ssh_rx", "ssh_tx",
    "zivpn_rx", "zivpn_tx",
)
_PROTO_NAMES = ("xray", "ssh", "zivpn")


def _load_vpn_state() -> dict:
    """Cumulative VPN byte ledger, per protocol.

    The combined `rx`/`tx` totals stay for backward compat (older panels only
    read those); alongside them we keep a real per-protocol split so the panel
    can chart Xray / SSH / ZIVPN traffic without guessing at "remainder".
    An old state file with just `rx`/`tx` is upgraded lazily — missing
    protocol keys default to 0 and start accruing from the next beat.
    """
    try:
        data = json.loads(STATE_FILE.read_text())
        out = {k: int(data.get(k, 0)) for k in _VPN_KEYS}
        # v1 accidentally stored customer download in rx and upload in tx,
        # while every panel usage component defines rx=customer upload and
        # tx=customer download. Swap the cumulative directional fields once.
        migrated = int(data.get("directionVersion", 1) or 1) < 2
        if migrated:
            out["rx"], out["tx"] = out["tx"], out["rx"]
            for proto in _PROTO_NAMES:
                rk, tk = f"{proto}_rx", f"{proto}_tx"
                out[rk], out[tk] = out[tk], out[rk]
        users: dict[str, dict[str, int]] = {}
        raw_users = data.get("users") or data.get("userTotalsByProto") or {}
        if isinstance(raw_users, dict):
            for name, split in raw_users.items():
                user = str(name or "").strip()
                if not user or not isinstance(split, dict):
                    continue
                users[user] = {p: max(0, int(split.get(p, 0) or 0)) for p in _PROTO_NAMES}
        out["users"] = users
        out["directionVersion"] = 2
        if migrated:
            # Commit the one-time swap immediately. Deferring this until an
            # unrelated later traffic write allowed a crash during startup to
            # repeat the migration and reverse the directions again.
            STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = STATE_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(out, separators=(",", ":")))
            tmp.replace(STATE_FILE)
        return out
    except Exception:
        out = {k: 0 for k in _VPN_KEYS}
        out["users"] = {}
        out["directionVersion"] = 2
        return out


def _save_vpn_state() -> None:
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps(_vpn, separators=(",", ":")))
    except Exception:
        pass



_served_fp: list[str] = [""]
_banner_rev: list[str] = [""]
# Phase F: set true once the panel advertises `acceptGzip` in a beat/handshake
# reply. Gates uplink gzip; tracked live so PANEL_ACCEPT_GZIP=0 turns us back off
# within one beat. Load/bandwidth optimisation only — never a security decision.
_accept_gzip: list[bool] = [False]

# Last rejected heartbeat status, so a panel that keeps refusing our reports is
# logged once per change instead of on every beat (or never, as before).
_last_reject: list[int] = [0]


def _note_beat_rejected(res, master: str) -> None:
    code = int(getattr(res, "status_code", 0) or 0)
    if _last_reject[0] == code:
        return
    _last_reject[0] = code
    try:
        detail = (res.text or "")[:200].replace("\n", " ").strip()
    except Exception:
        detail = ""
    hint = {
        401: "signature rejected - this node's SHARED_SECRET no longer matches the panel",
        403: "refused - MASTER must be the panel's https:// address",
        404: "wrong MASTER address",
        410: "this node was deleted in the panel",
        429: "panel temporarily blocked this IP after repeated bad signatures",
        503: "panel is restarting",
    }.get(code, "panel refused the report")
    print(f"[warn] heartbeat to {master} rejected: HTTP {code} ({hint}) {detail}", flush=True)


def _note_beat_accepted() -> None:
    if _last_reject[0]:
        print("[info] heartbeat accepted again by the panel", flush=True)
        _last_reject[0] = 0
# Rev of the user set this node currently holds. Persisted so an agent restart
# does not force a full re-push, but a fresh install (empty file) pulls the
# whole set back from the panel on the first beat.
USERS_REV_FILE = pathlib.Path("/var/lib/autoscript-node/users.rev")


def _load_users_rev() -> str:
    try:
        return USERS_REV_FILE.read_text().strip()
    except Exception:
        return ""


_users_rev: list[str] = [_load_users_rev()]
# Per-account apply failures of the revision in _users_rev, reported to the
# panel on every beat so ONLY those accounts read as undelivered. One account
# the OS refuses must never hold back the confirmation of every other account.
_users_failed: list[dict] = [{}]
_users_failed_retry_at: list[float] = [0.0]
USERS_FAILED_RETRY_S = 120.0


_known_ssh: set[str] = set()
# Parallel to _known_ssh: remembers each SSH account by its stable id so we
# can call enforce.reset_user(accountId) on removal — clearing the ledger row
# under its true key, not just the (recyclable) OS username. SSH is the one
# plane where the OS-side remove_users() still needs the username, so we
# track BOTH: usernames for the OS layer, accountIds for the ledger layer.
_known_ssh_ids: dict[str, str] = {}   # accountId -> username
# Track the last user set we applied for xray and zivpn too, so accounts the

# panel deletes have their per-user quota/expiry ledger reset — otherwise a
# fresh account created with a recycled username would silently inherit its
# predecessor's daily/total byte counters until the next reset_user() call.
_known_xray_ids: dict[str, str] = {}   # accountId/name -> username
_known_zivpn_ids: dict[str, str] = {}  # accountId/name -> username
_known_wg_ids: dict[str, str] = {}     # accountId/name -> username (WireGuard/AmneziaWG)
_known_mtp_ids: dict[str, str] = {}    # accountId/name -> username (Telegram MTProto proxy)


def _acc_id_map(users: list[dict]) -> dict[str, str]:
    """Stable account key -> username for a pushed user plane."""
    out: dict[str, str] = {}
    for u in users or []:
        name = str(u.get("username") or "").strip()
        acc = str(u.get("accountId") or "").strip() or name
        if acc and name:
            out[acc] = name
    return out


def _purge_vpn_user(*names: str) -> None:
    """Remove durable per-user node usage for deleted/recreated accounts."""
    users = _vpn.get("users")
    if not isinstance(users, dict):
        return
    changed = False
    for name in names:
        key = str(name or "").strip()
        if key and key in users:
            users.pop(key, None)
            changed = True
    if changed:
        _save_vpn_state()


def _acc_ids(users: list[dict]) -> set[str]:
    """Set of stable account ids present in a pushed user plane (fallback: name)."""
    out: set[str] = set()
    for u in users or []:
        acc = str(u.get("accountId") or "").strip()
        name = str(u.get("username") or "").strip()
        if acc:
            out.add(acc)
        elif name:
            out.add(name)
    return out


def drop_unmeasured_cached(rows: list[dict], measured) -> list[dict]:
    """Keep fresh sessions; keep a cached (socket-only) Xray session only when
    Xray measured traffic for that account in this beat."""
    allow = {str(v) for v in (measured or [])}
    return [r for r in rows
            if not r.get("cached") or str(r.get("accountId") or "") in allow]


def _identity_maps() -> tuple[dict[str, str], dict[str, str]]:
    """Return username->accountId and accountId->display username maps."""
    by_name: dict[str, str] = {}
    by_id: dict[str, str] = {}
    # Start from the durable map so a restarted agent still resolves names for
    # accounts whose push has not been replayed yet.
    for acc, name in (_load_identity() or {}).items():
        if acc and name:
            by_name[name] = acc
            by_id[acc] = name
    pushed = _last_user_set[0] if isinstance(_last_user_set[0], dict) else {}
    for u in (list(pushed.get("xray") or []) + list(pushed.get("ssh") or [])
              + list(pushed.get("zivpn") or []) + list(pushed.get("wireguard") or [])
              + list(pushed.get("mtproto") or [])):
        name = str(u.get("username") or "").strip()
        acc = str(u.get("accountId") or "").strip()
        if name and acc:
            by_name[name] = acc
            by_id[acc] = name
    return by_name, by_id


_identity_cache: dict[str, str] | None = None


def _load_identity() -> dict[str, str]:
    """accountId -> username, read once from disk."""
    global _identity_cache
    if _identity_cache is None:
        try:
            raw = json.loads(IDENTITY_FILE.read_text())
            _identity_cache = {
                str(k): str(v) for k, v in (raw or {}).items() if str(k) and str(v)
            }
        except Exception:
            _identity_cache = {}
    return _identity_cache


def _save_identity(users: list[dict]) -> None:
    """Persist (accountId, username) for every pushed account.

    Entries are MERGED, never replaced: a push scoped to one protocol plane must
    not blind the agent to accounts on the others.
    """
    cur = dict(_load_identity())
    changed = False
    for u in users or []:
        acc = str(u.get("accountId") or "").strip()
        name = str(u.get("username") or "").strip()
        if not acc or not name:
            continue
        if acc == name:
            # accountId and username collapsed into one value upstream — there
            # is no display name to learn, and storing it would mask the bug.
            print(f"[warn] account {acc} has no distinct username in the pushed set", flush=True)
            continue
        if cur.get(acc) != name:
            cur[acc] = name
            changed = True
    if not changed:
        return
    globals()["_identity_cache"] = cur
    try:
        IDENTITY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = IDENTITY_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cur, separators=(",", ":")))
        tmp.replace(IDENTITY_FILE)
    except Exception as e:
        print(f"[warn] identity map save failed: {e}", flush=True)


def _rekey_account_map(values: dict | None, by_name: dict[str, str]) -> dict:
    """Re-key telemetry by stable account UUID (username labels resolved)."""
    out: dict = {}
    for raw_key, value in (values or {}).items():
        key = by_name.get(str(raw_key), str(raw_key))
        if isinstance(value, dict):
            cur = dict(out.get(key) or {})
            for part, amount in value.items():
                cur[str(part)] = int(cur.get(str(part)) or 0) + int(amount or 0)
            out[key] = cur
        else:
            out[key] = int(out.get(key) or 0) + int(value or 0)
    return out


# The last set the panel pushed, kept on disk as well as in memory. It used to
# be memory-only: after an agent restart the node had NOTHING to re-check
# expiry / quota against (the panel only resends the set when its revision
# changes), so an expired or over-quota account kept being served indefinitely.
USER_SET_FILE = pathlib.Path("/var/lib/autoscript-node/user-set.json")


def _load_user_set() -> dict:
    try:
        data = json.loads(USER_SET_FILE.read_text())
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_user_set(users: dict) -> None:
    try:
        USER_SET_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = USER_SET_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(users, separators=(",", ":")))
        tmp.replace(USER_SET_FILE)
    except Exception as e:
        print(f"[warn] user set persist failed: {e}", flush=True)


_last_user_set: list[dict] = [_load_user_set()]
# Verdict map ({username: reason}) that the currently applied local state was
# built from. Re-enforcement compares against it so services are only touched
# when a block actually appears or disappears.
_last_blocked: list[dict] = [{}]


def reenforce() -> None:
    """Re-run the local expiry / quota / block cutoff on a timer.

    Enforcement used to be purely event-driven: the node only re-evaluated
    accounts when the panel pushed a new user set. An account that expired, ate
    its quota or came back after a top-up therefore kept its previous verdict —
    expired accounts stayed connectable, and a briefly-blocked account stayed
    dead on that one node while the others still served it. Now every beat
    recomputes the verdict and re-applies the cached set only when it changed.
    """
    with _enforce_lock:
        cached = _last_user_set[0]
        if not isinstance(cached, dict) or not cached:
            return
        from .services import enforce as enforce_svc
        blocked: dict[str, str] = {}
        for plane in ("xray", "ssh", "zivpn", "wireguard", "mtproto"):
            _, bad = enforce_svc.filter_active(cached.get(plane) or [])
            blocked.update(bad)
        retry_failed = bool(_users_failed[0]) and time.time() >= _users_failed_retry_at[0]
        if blocked == _last_blocked[0] and not retry_failed:
            return
        if retry_failed:
            _users_failed_retry_at[0] = time.time() + USERS_FAILED_RETRY_S
            print(f"[guard] retrying incomplete account delivery: {_users_failed[0]}", flush=True)
        else:
            print(f"[guard] verdict changed, re-applying: {sorted(blocked.items())}", flush=True)
        _apply_user_set(cached, _users_rev[0])


import threading as _threading
_enforce_lock = _threading.RLock()


def guardian_loop(interval: float = 10.0) -> None:
    """Independent 24/7 enforcement brain.

    Runs on its own thread, never touches the network, and keeps enforcing the
    last account set saved on disk — expiry, quota, daily quota, status blocks —
    even when the panel is down, slow or unreachable. The panel is only a data
    source; the node decides locally who may connect.
    """
    import time as _t
    # Boot pass: re-apply the saved set so a reboot never "forgets" a block.
    try:
        with _enforce_lock:
            if _last_user_set[0]:
                _last_blocked[0] = {"__boot__": "force"}
        reenforce()
    except Exception as e:  # noqa: BLE001
        print(f"[warn] guardian boot pass failed: {e}", flush=True)
    while True:
        _t.sleep(interval)
        try:
            reenforce()
        except Exception as e:  # noqa: BLE001
            print(f"[warn] guardian pass failed: {e}", flush=True)


def _apply_user_set(users: dict, rev: str) -> None:
    with _enforce_lock:
        return _apply_user_set_unlocked(users, rev)


def _apply_user_set_unlocked(users: dict, rev: str) -> None:
    """Apply the panel's authoritative user set to every local service."""
    from .services import enforce as enforce_svc
    from .services import system_policy as policy_svc
    _last_user_set[0] = users
    _save_user_set(users)
    policy = users.get("policy") or {}

    all_users = (list(users.get("xray") or []) + list(users.get("ssh") or [])
                 + list(users.get("zivpn") or []))
    # WireGuard/AmneziaWG peers are shaped and metered by services.wg on their
    # own interfaces, so they stay out of the mark/IP-limit/WARP/policy helpers
    # below (those match Xray emails and SSH uids, never a tunnel address).
    wg_users = list(users.get("wireguard") or [])
    # Telegram MTProto proxy users are served by services.mtproto (its own
    # listener, metered per user); like WireGuard they skip those helpers.
    mtp_users = list(users.get("mtproto") or [])
    tun_users = wg_users + mtp_users
    # Learn (accountId, username) for every pushed account and keep it on disk.
    _save_identity(all_users + tun_users)
    # Refresh the username -> accountId map BEFORE filter_active runs, so
    # over-quota checks read the ledger under the right key even on the first
    # push after an agent restart.
    try:
        enforce_svc.set_account_map(all_users + tun_users)
        # Panel-side quota resets (admin reset, renewal, daily reset) are the
        # authority; each node honours the watermark exactly once so all nodes
        # end up with the same zeroed ledger without extra round trips.
        for key in enforce_svc.apply_resets(all_users + tun_users):
            push_event("user.quota.reset", user=key, reason="panel reset")
    except Exception as e:
        print(f"[warn] account map refresh failed: {e}", flush=True)

    x_ok, x_bad = enforce_svc.filter_active(users.get("xray") or [])
    s_ok, s_bad = enforce_svc.filter_active(users.get("ssh") or [])
    z_ok, z_bad = enforce_svc.filter_active(users.get("zivpn") or [])
    w_ok, w_bad = enforce_svc.filter_active(wg_users)
    m_ok, m_bad = enforce_svc.filter_active(mtp_users)

    blocked = {**x_bad, **s_bad, **z_bad, **w_bad, **m_bad}
    _last_blocked[0] = dict(blocked)
    # Publish the connect-time verdict first: the gate must be correct before
    # any service is reloaded, so a just-blocked user can never slip a login in
    # during the reload window.
    try:
        enforce_svc.publish_gate(all_users, blocked)
    except Exception as e:
        print(f"[warn] admission gate publish failed: {e}", flush=True)
    # Kick blocked users out of the live Xray instance right away instead of
    # waiting for the config rewrite / reload below. The full set is passed so
    # each blocked USERNAME resolves to the accountId Xray actually meters.
    try:
        if blocked:
            xray_svc.drop_users(list(blocked), all_users)
    except Exception as e:
        print(f"[warn] xray fast-drop failed: {e}", flush=True)
    for ev in enforce_svc.note_blocked(blocked):
        push_event(ev["kind"], user=ev.get("user"), reason=ev.get("reason"))
    apply_errors: list[str] = []
    try:
        xray_svc.apply_users(x_ok, policy)
        # Same removal semantics as ssh below: accounts the panel deleted or
        # renamed must drop out of the ledger so their bytes/quota don't
        # resurrect when a future account reuses the accountId or username.
        ids_now = _acc_id_map(users.get("xray") or [])
        gone_x = [k for k in _known_xray_ids if k not in ids_now]
        for k in gone_x:
            enforce_svc.reset_user(k)
            _purge_vpn_user(k, _known_xray_ids.get(k, ""))
            push_event("user.removed", user=_known_xray_ids.get(k, k))
        _known_xray_ids.clear()
        _known_xray_ids.update(ids_now)
    except Exception as e:
        apply_errors.append(f"xray: {e}")
        print(f"[warn] xray user apply failed: {e}", flush=True)
    failed_ssh: list[str] = []
    try:
        failed_ssh = [str(n) for n in (ssh_svc.apply_users(s_ok, blocked) or [])]
        # Accounts the panel deleted must disappear from the OS too. Remove
        # by USERNAME (OS layer needs the shell name) but reset the ledger by
        # ACCOUNTID (stable, so a re-added user with the same username can't
        # inherit old bytes/quota).
        raw = users.get("ssh") or []
        names = {str(u.get("username")) for u in raw if u.get("username")}
        ids_now: dict[str, str] = {}
        for u in raw:
            acc = str(u.get("accountId") or "").strip()
            name = str(u.get("username") or "").strip()
            if acc and name:
                ids_now[acc] = name
        gone_names = [n for n in _known_ssh if n not in names]
        gone_ids = [a for a in _known_ssh_ids if a not in ids_now]
        if gone_names:
            ssh_svc.remove_users(gone_names)
        # Reset ledger by accountId when known; fall back to username-only
        # entries (pre-migration pushes) so nothing leaks either way.
        for acc in gone_ids:
            enforce_svc.reset_user(acc)
            _purge_vpn_user(acc, _known_ssh_ids.get(acc, ""))
            push_event("user.removed", user=_known_ssh_ids.get(acc, acc))
        for n in gone_names:
            if n not in _known_ssh_ids.values():
                enforce_svc.reset_user(n)
                _purge_vpn_user(n)
                push_event("user.removed", user=n)
        _known_ssh.clear()
        _known_ssh.update(names)
        _known_ssh_ids.clear()
        _known_ssh_ids.update(ids_now)

    except Exception as e:
        apply_errors.append("ssh: %s" % e)
        print(f"[warn] ssh user apply failed: {e}", flush=True)
    failed_zivpn = []
    try:
        zivpn_svc.apply_users(z_ok, policy)
        ids_now = _acc_id_map(users.get("zivpn") or [])
        gone_z = [k for k in _known_zivpn_ids if k not in ids_now]
        for k in gone_z:
            enforce_svc.reset_user(k)
            _purge_vpn_user(k, _known_zivpn_ids.get(k, ""))
            push_event("user.removed", user=_known_zivpn_ids.get(k, k))
        _known_zivpn_ids.clear()
        _known_zivpn_ids.update(ids_now)
    except Exception as e:
        failed_zivpn = sorted({str(u["username"]) for u in z_ok if u.get("username")})
        if not failed_zivpn:
            apply_errors.append("zivpn: %s" % e)
        print(f"[warn] zivpn user apply failed: {e}", flush=True)
    try:
        # Blocked accounts (expired / over quota / suspended) are absent from
        # w_ok, so their peer is removed and the tunnel stops at once.
        wg_svc.apply_users(w_ok, policy)
        ids_now = _acc_id_map(wg_users)
        gone_w = [k for k in _known_wg_ids if k not in ids_now]
        for k in gone_w:
            enforce_svc.reset_user(k)
            _purge_vpn_user(k, _known_wg_ids.get(k, ""))
            push_event("user.removed", user=_known_wg_ids.get(k, k))
        _known_wg_ids.clear()
        _known_wg_ids.update(ids_now)
    except Exception as e:
        apply_errors.append("wireguard: %s" % e)
        print(f"[warn] wireguard user apply failed: {e}", flush=True)
    try:
        # Blocked accounts are absent from m_ok; the proxy restarts so their
        # open Telegram connections drop at once.
        mtp_svc.apply_users(m_ok, policy)
        ids_now = _acc_id_map(mtp_users)
        gone_m = [k for k in _known_mtp_ids if k not in ids_now]
        for k in gone_m:
            enforce_svc.reset_user(k)
            _purge_vpn_user(k, _known_mtp_ids.get(k, ""))
            push_event("user.removed", user=_known_mtp_ids.get(k, k))
        _known_mtp_ids.clear()
        _known_mtp_ids.update(ids_now)
    except Exception as e:
        apply_errors.append("mtproto: %s" % e)
        print(f"[warn] mtproto user apply failed: {e}", flush=True)

    try:
        policy_svc.apply(policy, all_users)
    except Exception as e:
        print(f"[warn] system policy apply failed: {e}", flush=True)
    from .services import warp as warp_svc
    failed_routes = warp_svc.pending_ssh_routes(s_ok, policy, failed_ssh)
    failed_ssh = sorted(set(failed_ssh) | set(failed_routes))
    try:
        from .services import limits as limits_svc
        limits_svc.set_users(all_users)
    except Exception as e:
        print(f"[warn] limits apply failed: {e}", flush=True)
    # Accounts the panel deleted must also leave the node's CUMULATIVE per-user
    # ledger. It was never pruned, so the node kept echoing the deleted user's
    # lifetime total on every heartbeat — and because the panel had (correctly)
    # wiped its own row, that stale cumulative was adopted wholesale as the
    # starting usage of the next account created with the same username.
    try:
        _prune_user_ledger(all_users + tun_users)
    except Exception as e:
        print(f"[warn] user ledger prune failed: {e}", flush=True)
    # A whole plane that crashed is not acknowledged, so the panel resends the
    # set. Individual SSH accounts the OS refused ARE acknowledged together
    # with an explicit failure list: the panel then marks only those accounts
    # as undelivered, and this node retries them on its own timer.
    if apply_errors:
        print("[warn] user set not acknowledged: %s" % "; ".join(apply_errors), flush=True)
        return
    _users_failed[0] = {plane: failed for plane, failed in (("ssh", failed_ssh), ("zivpn", failed_zivpn)) if failed}
    _users_failed_retry_at[0] = time.time() + USERS_FAILED_RETRY_S
    if failed_ssh:
        print("[warn] SSH credentials or outbound not applied (will retry): %s" % ", ".join(failed_ssh), flush=True)
    if failed_zivpn:
        print("[warn] ZiVPN passwords not applied (will retry): %s" % ", ".join(failed_zivpn), flush=True)
    _users_rev[0] = rev
    try:
        USERS_REV_FILE.parent.mkdir(parents=True, exist_ok=True)
        USERS_REV_FILE.write_text(rev)
    except Exception:
        pass


def _ledger_name_variants(name: str) -> set[str]:
    """Every key the ledger could hold one account under.

    Xray meters the panel username, SSH meters the OS login (``grvpn-<name>``),
    so both spellings belong to the same account and must survive together.
    """
    out: set[str] = set()
    n = str(name or "").strip()
    if not n:
        return out
    out.add(n)
    # Current and legacy login prefixes, including accounts not yet renamed.
    stem = n
    for pre in ALL_LOGIN_PREFIXES:
        if stem.lower().startswith(pre):
            stem = stem[len(pre):]
            break
    out.add(stem)
    for pre in ALL_LOGIN_PREFIXES:
        out.add(f"{pre}{stem}")
    return out


def _prune_user_ledger(all_users: list[dict]) -> None:
    """Drop cumulative rows for usernames absent from the panel's user set."""
    keep: set[str] = set()
    for u in all_users or []:
        keep |= _ledger_name_variants(u.get("username"))
    # An empty / failed push must never be read as "every account is gone".
    if not keep:
        return
    users = _vpn.setdefault("users", {})
    gone = [k for k in users if k not in keep]
    if not gone:
        return
    for k in gone:
        users.pop(k, None)
    _save_vpn_state()
    # Forget the Xray counter baselines too: the row is gone, so a recycled
    # username starts measuring from whatever the counter reads now instead of
    # being credited the deleted account's history.
    try:
        xray_stats.forget(gone)
    except Exception:
        pass
    # Same for the SSH planes (sampled ledger + kernel-counter lifetime ledger).
    # SSH is reported CUMULATIVELY on its own channel, so a surviving row is
    # re-billed in full the moment the username is reused.
    try:
        from .services import sshsess
        sshsess.forget_usage(list(gone))
    except Exception as e:
        print(f"[warn] ssh usage prune failed: {e}", flush=True)
    for k in gone:
        push_event("user.ledger.pruned", user=k)


_last: dict = {"rx": 0, "tx": 0, "ts": 0.0}
_vpn: dict = _load_vpn_state()
_ssh_user_last: dict[str, tuple[int, int]] = {}


def reset_vpn_totals() -> None:
    """Wipe the lifetime VPN ledger (panel-triggered)."""
    for k in _VPN_KEYS:
        _vpn[k] = 0
    _vpn["users"] = {}
    _save_vpn_state()


def _accrue_user_vpn_totals(
    delta_by_proto: dict | None,
    delta: dict | None,
    delta_down: dict | None = None,
    delta_up: dict | None = None,
) -> bool:
    """Fold this beat's per-user protocol deltas into the durable node ledger.

    The panel can restart at any time. Reporting only per-beat deltas means the
    panel loses the baseline and users appear to drop from GB to MB after a
    service restart. Keep cumulative per-user totals on the node too, then echo
    them on every full heartbeat so the panel can recover the exact counters.
    """
    users = _vpn.setdefault("users", {})
    changed = False
    seen: set[str] = set()
    if isinstance(delta_by_proto, dict):
        for name, split in delta_by_proto.items():
            user = str(name or "").strip()
            if not user or not isinstance(split, dict):
                continue
            row = users.setdefault(user, {p: 0 for p in _PROTO_NAMES})
            for proto in _PROTO_NAMES:
                # SSH is billed ONLY through the dedicated cumulative report
                # (POST /api/public/node-ssh-usage). It used to ride here as
                # well, so the panel credited the same SSH bytes twice — the
                # "SSH download counted double" report. Local quota accrual
                # still sees SSH via enforce.accrue(users["delta"]).
                if proto == "ssh":
                    continue
                add = max(0, int(split.get(proto, 0) or 0))
                if add:
                    row[proto] = int(row.get(proto, 0) or 0) + add
                    changed = True
            directional = row.setdefault("directional", {})
            # Credit the MEASURED per-direction bytes of the VPN planes, never a
            # share of the combined figure. `delta_down` / `delta_up` here are
            # the Xray/ZIVPN counters as sampled (SSH excluded — it is billed by
            # the dedicated cumulative endpoint), so no estimation, rounding or
            # cross-plane blending can shift bytes between download and upload.
            down = max(0, int((delta_down or {}).get(user, 0) or 0))
            up = max(0, int((delta_up or {}).get(user, 0) or 0))
            billable = sum(max(0, int(split.get(p, 0) or 0)) for p in _PROTO_NAMES if p != "ssh")
            if billable <= 0:
                down = up = 0
            if down:
                directional["down"] = int(directional.get("down", 0) or 0) + down
                changed = True
            if up:
                directional["up"] = int(directional.get("up", 0) or 0) + up
                changed = True

            seen.add(user)

    # Safety for older samplers: if a combined user delta exists without a
    # protocol split, keep the total recoverable instead of dropping it.
    if isinstance(delta, dict):
        for name, moved in delta.items():
            user = str(name or "").strip()
            if not user or user in seen:
                continue
            try:
                add = max(0, int(moved or 0))
            except Exception:
                add = 0
            if add:
                row = users.setdefault(user, {p: 0 for p in _PROTO_NAMES})
                row["xray"] = int(row.get("xray", 0) or 0) + add
                changed = True
    if changed:
        _save_vpn_state()
    return changed


def _user_vpn_totals_by_proto() -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    raw = _vpn.get("users") or {}
    if not isinstance(raw, dict):
        return out
    # Rows accrued before the ledger moved to account UUIDs (and rows from a
    # beat where the identity map was still cold) are keyed by username. Merge
    # them onto the canonical key so the panel — which looks users up by UUID —
    # sees one row per account instead of a UUID row stuck at 0 B next to a
    # username row nobody reads.
    by_name, _ = _identity_maps()
    for name, split in raw.items():
        user = str(name or "").strip()
        if not user or not isinstance(split, dict):
            continue
        key = by_name.get(user, user)
        row = out.setdefault(key, {p: 0 for p in _PROTO_NAMES})
        for p in _PROTO_NAMES:
            row[p] += max(0, int(split.get(p, 0) or 0))
    return out


def _user_vpn_directional_totals() -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    raw = _vpn.get("users") or {}
    if not isinstance(raw, dict):
        return out
    by_name, _ = _identity_maps()
    for name, split in raw.items():
        user = str(name or "").strip()
        directional = split.get("directional") if isinstance(split, dict) else None
        if not user or not isinstance(directional, dict):
            continue
        key = by_name.get(user, user)
        row = out.setdefault(key, {"down": 0, "up": 0})
        row["down"] += max(0, int(directional.get("down", 0) or 0))
        row["up"] += max(0, int(directional.get("up", 0) or 0))
    return out



# Anything above this is not believable for a VPS edge node and is usually a
# counter reset / virtual-interface jump. Better to show 0 than fake Tbps.
MAX_REASONABLE_BPS = 100_000_000_000  # 100 Gbps

# User-facing VPN ports. We only count physical NIC deltas while at least one
# VPN socket is active, so panel heartbeats / package updates / VPS noise do not
# show as customer traffic on an idle node.
VPN_TCP_PORTS = {
    22, 80, 443, 8080, 8880,
    2052, 2082, 2086, 2095,
    2053, 2083, 2087, 2096, 8443,
    2443, 2444, 2445, 2446, 2447, 2448, 2449, 2450,
}
VPN_UDP_PORTS = {5667}

# Interface prefixes we never want to count as "node traffic".
# lo         -> loopback (agent<->xray, local db, panel)
# docker/br  -> container bridges
# veth       -> container virtual pairs (double-counted with the bridge)
# tun/tap    -> vpn overlay dupes of the physical NIC
# wg         -> wireguard overlay dupes
# zt         -> zerotier overlay
# ifb        -> the shaper's ingress mirror: EVERY inbound byte appears a
#               second time here, which read as double download on the node
# gre/sit/ip6tnl/vxlan/dummy/nlmon -> tunnel or monitor dupes of the NIC
_SKIP_PREFIX = (
    "lo", "docker", "br-", "veth", "tun", "tap", "wg", "zt",
    "ifb", "gre", "sit", "ip6tnl", "vxlan", "dummy", "nlmon", "erspan",
)



def _physical_totals() -> tuple[int, int]:
    """Sum bytes across real interfaces only. Loopback and virtual bridges
    inflate the counter massively (every local RPC hits lo twice)."""
    rx = tx = 0
    try:
        per = psutil.net_io_counters(pernic=True)
    except Exception:
        n = psutil.net_io_counters()
        return int(getattr(n, "bytes_recv", 0)), int(getattr(n, "bytes_sent", 0))
    for name, c in per.items():
        low = name.lower()
        if low.startswith(_SKIP_PREFIX):
            continue
        rx += int(getattr(c, "bytes_recv", 0))
        tx += int(getattr(c, "bytes_sent", 0))
    return rx, tx


# Per-NIC snapshot state: iface -> (rx, tx, monotonic ts)
_nic_last: dict[str, tuple[int, int, float]] = {}


def _nic_report() -> list[dict]:
    """Real per-interface stats straight from the kernel.

    No estimation: byte counters come from /proc/net/dev (psutil), link speed
    and MTU from the NIC driver, and the bits/s figures are plain deltas
    between two consecutive reads of those counters.
    """
    now = time.monotonic()
    out: list[dict] = []
    try:
        per = psutil.net_io_counters(pernic=True)
    except Exception:
        return out
    try:
        stats = psutil.net_if_stats()
    except Exception:
        stats = {}
    try:
        addrs = psutil.net_if_addrs()
    except Exception:
        addrs = {}
    for name, c in sorted(per.items()):
        low = name.lower()
        if low.startswith(_SKIP_PREFIX):
            continue
        rx = int(getattr(c, "bytes_recv", 0))
        tx = int(getattr(c, "bytes_sent", 0))
        rx_bps = tx_bps = 0
        prev = _nic_last.get(name)
        if prev:
            dt = max(0.001, now - prev[2])
            rx_bps = int(min(MAX_REASONABLE_BPS, max(0, rx - prev[0]) * 8.0 / dt))
            tx_bps = int(min(MAX_REASONABLE_BPS, max(0, tx - prev[1]) * 8.0 / dt))
        _nic_last[name] = (rx, tx, now)
        st = stats.get(name)
        ip4 = ""
        for a in addrs.get(name, []):
            if getattr(a, "family", None) is not None and str(a.family).endswith("AF_INET"):
                ip4 = a.address
                break
        out.append({
            "name": name,
            "up": bool(getattr(st, "isup", False)),
            # Link speed in Mbit/s as reported by the driver (0 = unknown/virtual)
            "speedMbps": int(getattr(st, "speed", 0) or 0),
            "mtu": int(getattr(st, "mtu", 0) or 0),
            "duplex": str(getattr(st, "duplex", "")).split(".")[-1].lower(),
            "ip": ip4,
            "rxBytes": rx,
            "txBytes": tx,
            "rxBps": rx_bps,
            "txBps": tx_bps,
            "errIn": int(getattr(c, "errin", 0)),
            "errOut": int(getattr(c, "errout", 0)),
            "dropIn": int(getattr(c, "dropin", 0)),
            "dropOut": int(getattr(c, "dropout", 0)),
        })
    return out[:8]


def _port_from_local(addr: str) -> int | None:
    """Parse the local address column from `ss` output.

    Handles 1.2.3.4:443, [::]:443 and *:443. Returns None on anything odd.
    """
    try:
        if addr.endswith("]"):
            return None
        return int(addr.rsplit(":", 1)[1])
    except Exception:
        return None


def _socket_breakdown(agent_port: int | None = None) -> dict:
    """Best-effort count of active VPN sockets, split by protocol plane.

    Returns { "ssh": n, "zivpn": n, "other": n } where "other" is the rest of
    VPN_TCP_PORTS (443/8443/etc.) — those ports carry Xray traffic in the
    reverse-proxy topology. When Xray's stats API is up we use its own numbers
    and this fallback is not consulted; when it's down, `other` sockets are
    still Xray for accounting purposes but we can't attribute their bytes to
    any specific user, so we roll them into the SSH bucket only if no ZIVPN /
    Xray transport is active. If there is any ambiguity, we split proportional
    to socket counts across the visible planes.
    """
    ssh_n = zivpn_n = other_n = 0
    try:
        r = subprocess.run(
            ["ss", "-H", "-tan", "state", "established"],
            capture_output=True, text=True, timeout=1,
        )
        for line in r.stdout.splitlines():
            parts = line.split()
            if len(parts) < 4:
                continue
            port = _port_from_local(parts[3])
            if not port or port == agent_port:
                continue
            if port == 22:
                ssh_n += 1
            elif port in VPN_TCP_PORTS:
                other_n += 1
    except Exception:
        pass
    try:
        r = subprocess.run(
            ["ss", "-H", "-uan", "state", "established"],
            capture_output=True, text=True, timeout=1,
        )
        for line in r.stdout.splitlines():
            parts = line.split()
            if len(parts) < 4:
                continue
            port = _port_from_local(parts[3])
            if port and port in VPN_UDP_PORTS:
                zivpn_n += 1
    except Exception:
        pass
    return {"ssh": ssh_n, "zivpn": zivpn_n, "other": other_n}


def _active_vpn_connections(agent_port: int | None = None) -> int:
    """Total active VPN sockets. Kept as a thin wrapper for existing callers."""
    b = _socket_breakdown(agent_port)
    return b["ssh"] + b["zivpn"] + b["other"]




def _active_ips(ssh_rows: list[dict] | None = None) -> dict:
    """account UUID -> client IPs active on this node."""
    by_name, _ = _identity_maps()
    out: dict[str, list[str]] = {}
    try:
        from .services import limits as limits_svc
        for name, ips in (limits_svc.active_ips() or {}).items():
            out[by_name.get(str(name), str(name))] = list(ips)
    except Exception:
        pass
    # SSH tunnels never appear in utmp, so their devices have to come from the
    # live sockets — otherwise the panel's per-account IP limit never counted
    # a single SSH device.
    try:
        from .services import sshsess
        for name, ips in (sshsess.ips_by_user(ssh_rows) or {}).items():
            merged = out.setdefault(by_name.get(str(name), str(name)), [])
            for ip in ips:
                if ip not in merged:
                    merged.append(ip)
    except Exception:
        pass
    return {k: v[:200] for k, v in out.items() if v}



def _ssh_ip_bytes(rows: list[dict], by_name: dict[str, str]) -> dict:
    """Group measured client-leg SSH socket bytes by account UUID and IP."""
    out: dict = {}
    for row in rows:
        account = str(row.get("accountId") or by_name.get(str(row.get("user") or ""), row.get("user") or ""))
        ip = str(row.get("ip") or "").strip()
        if not account or not ip:
            continue
        if "up" not in row and "down" not in row:
            continue
        value = out.setdefault(account, {}).setdefault(ip, {"up": 0, "down": 0})
        for direction in ("up", "down"):
            value[direction] += max(0, int(row.get(direction) or 0))
    return out


def _active_conns(ssh_rows: list[dict] | None = None) -> dict:
    """account UUID -> {client ip: live connection count} on this node.

    Several phones behind one home router share a single public IP. Reporting
    only the IP made the panel show "1 device" for a whole household; the panel
    needs the real number of live tunnels per IP to show (and enforce) devices
    honestly.
    """
    out: dict[str, dict[str, int]] = {}
    by_name, _ = _identity_maps()
    try:
        from .services import sshsess
        for r in (ssh_rows if ssh_rows is not None else sshsess.sample()) or []:
            ip = str(r.get("ip") or "").strip()
            user = str(r.get("user") or "").strip()
            if ip and user:
                identity = by_name.get(user, user)
                out.setdefault(identity, {})[ip] = out.setdefault(identity, {}).get(ip, 0) + 1
    except Exception:
        pass
    try:
        from .services import limits as limits_svc
        for name, ips in (limits_svc.active_conns() or {}).items():
            row = out.setdefault(by_name.get(str(name), str(name)), {})
            for ip, n in (ips or {}).items():
                row[str(ip)] = max(int(row.get(str(ip), 0)), int(n or 1))
    except Exception:
        pass
    return {k: v for k, v in out.items() if v}


def _ssh_sessions_sample() -> list[dict]:
    """Live panel-managed SSH connections (panel username · IP · byte counters)."""
    try:
        from .services import sshsess
        return sshsess.sample()
    except Exception:
        return []


def _ssh_user_deltas(
    rows: list[dict] | None = None,
) -> tuple[dict[str, int], dict[str, int], dict[str, int], dict[str, dict[str, int]]]:
    """Per-user SSH bytes moved since the last beat, keyed by PANEL username.

    The arithmetic lives in `sshsess` because SSH byte counters are per TCP
    connection and disappear when the connection closes, so they cannot be
    diffed per user at beat time without losing or re-counting traffic:

      * a short session that starts and ends between two beats is captured by
        the background sampler instead of being lost,
      * per-connection baselines are persisted, so an agent restart or
        self-update no longer re-bills every live tunnel's lifetime total.

    Returned like Xray's sample: combined delta, download, upload and the
    per-plane split, all in bytes.
    """
    # SINCE 1.10.0 THIS RETURNS NOTHING ON PURPOSE.
    #
    # SSH bytes are reported on their own cumulative channel
    # (`sshreport.py` -> POST /api/public/node-ssh-usage). Keeping the delta
    # here as well meant the panel credited every SSH byte TWICE: once from the
    # heartbeat delta and once from the cumulative report. The heartbeat still
    # samples SSH sockets for presence/IP detail, it just no longer bills them.
    delta: dict[str, int] = {}
    down: dict[str, int] = {}
    up: dict[str, int] = {}
    by_proto: dict[str, dict[str, int]] = {}
    return delta, down, up, by_proto


_unmeasured_warned_at = [0.0]


def _note_unmeasured_plane() -> None:
    """Loudly, but at most every 5 minutes, say that no usage was measured.

    Reaching this means neither Xray's stats API nor the wireacct iptables
    chains produced numbers. Reporting zero is correct (billing must never
    invent bytes), but the operator needs to know measurement is broken.
    """
    now = time.time()
    if now - _unmeasured_warned_at[0] < 300:
        return
    _unmeasured_warned_at[0] = now
    print(
        "[warn] no VPN usage evidence this tick (xray stats + wireacct chains "
        "both unavailable) — reporting 0 bytes instead of raw NIC counters",
        flush=True,
    )


def _client_leg_totals():
    """Directional customer bytes (download, upload) from iptables counters."""
    try:
        from .services import wireacct
        return wireacct.totals()
    except Exception:
        return None


def _client_leg_protocol_totals():
    """Per-protocol customer bytes from iptables client-leg counters."""
    try:
        from .services import wireacct
        return wireacct.protocol_totals()
    except Exception:
        return None


def _remember_protocol_baseline(totals: dict | None) -> None:
    if not totals:
        return
    for proto, pair in totals.items():
        try:
            down, up = pair
        except Exception:
            continue
        _last[f"{proto}_cdn"] = int(down)
        _last[f"{proto}_cup"] = int(up)



async def snapshot(agent_port: int | None = None) -> dict:
    """Async wrapper: the real work is fully blocking (ss / xray api / systemctl
    / /proc walks). Running it on the event loop stalled the agent's HTTPS
    server for hundreds of milliseconds every beat; keep it on a worker thread.
    """
    return await asyncio.to_thread(_snapshot_blocking, agent_port)


def _snapshot_blocking(agent_port: int | None = None) -> dict:
    rx_bps = 0.0
    tx_bps = 0.0
    # `ss` (socket breakdown) and the SSH session sample are independent of the
    # Xray stats query and of each other, and each one is a subprocess that can
    # take a good fraction of a second on a busy node. Running them one after
    # the other is what made a single beat cost >1 s and made every other
    # request behind it feel stuck; they run side by side now, and the Xray
    # sample keeps running on this thread so its strict ordering against the NIC
    # read below is preserved.
    _pool = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="beat")
    try:
        f_sock = _pool.submit(_socket_breakdown, agent_port)
        f_ssh = _pool.submit(_ssh_sessions_sample)

        # Remnawave-style truth: a user is online only when Xray measured real
        # bytes for them since the last beat (>= 1 KiB). Socket counting is only a
        # fallback for nodes where the Xray stats API is unreachable.
        try:
            users = xray_stats.sample()
        except Exception:
            users = {"available": False, "online": [], "delta": {}, "upDelta": 0, "downDelta": 0}
        try:
            sock_bd = f_sock.result(timeout=10)
        except Exception:
            sock_bd = {"ssh": 0, "zivpn": 0, "other": 0}
        try:
            _ssh_rows_early = f_ssh.result(timeout=10)
        except Exception:
            _ssh_rows_early = []
    finally:
        _pool.shutdown(wait=False)
    sockets = sock_bd["ssh"] + sock_bd["zivpn"] + sock_bd["other"]
    # The NIC counters MUST be read after the Xray sample, not before it.
    # Reading them first left a window (the ~10-50 ms the stats query takes) in
    # which bytes counted by Xray had not yet been counted by the NIC, so the
    # wire clamp below trimmed real traffic every single beat and the node
    # reported a few MB less than the customer's app — permanently, because the
    # Xray baseline had already advanced past the trimmed bytes.
    now = time.monotonic()
    rx, tx = _physical_totals()
    # Per-user billing comes from Xray's cumulative counters, RECONCILED against
    # the kernel's iptables client-leg counters for the Xray plane.
    #
    # Xray meters every byte it writes to a socket — loopback proxy hops, TLS/WS
    # framing and retransmits included — which read high on CDN paths (40 MB
    # download billed as 210 MB). The old NIC clamp fixed that by DISCARDING the
    # excess, which then read low on long sessions (800 MB uploaded, 600 MB
    # shown). Reconciliation keeps every measured byte in a pending bucket and
    # credits it only as fast as real wire bytes appear, so neither inflation nor
    # loss survives. NIC counters remain for NODE totals only.
    proto_leg = _client_leg_protocol_totals()
    if users.get("available") and proto_leg and proto_leg.get("xray"):
        try:
            x_down, x_up = proto_leg["xray"]
            wire_down = delta_since(int(x_down), _last.get("xray_cdn"))
            wire_up = delta_since(int(x_up), _last.get("xray_cup"))
            users = xray_stats.reconcile(users, wire_down, wire_up)
        except Exception:
            pass
    elif users.get("available"):
        # No per-plane chains on this node (older install, or a firewall
        # manager wiped them). Reconcile against the AGGREGATE client-leg
        # counters instead of passing Xray's raw stream bytes through: those
        # include loopback proxy hops and TLS/WS framing, which is how a
        # remote node reported ~1.5x the customer's real transfer.
        try:
            agg = _client_leg_totals()
            if agg is not None:
                a_down, a_up = agg
                wire_down = delta_since(int(a_down), _last.get("xagg_cdn"))
                wire_up = delta_since(int(a_up), _last.get("xagg_cup"))
                _last["xagg_cdn"], _last["xagg_cup"] = int(a_down), int(a_up)
                users = xray_stats.reconcile(users, wire_down, wire_up)
            else:
                # NEITHER the per-plane chains NOR the aggregate client-leg
                # chains exist on this node (no iptables, or a firewall manager
                # owns the tables). Passing Xray's raw stream bytes straight
                # through is what makes a 32 MB download bill as ~90 MB: Xray
                # meters each loopback proxy hop plus TLS/WS framing, so its
                # per-user counters run 2-3x the customer's real transfer.
                #
                # The physical NIC is still an honest ceiling. A proxied byte
                # crosses the NIC twice (client leg + origin leg), so half the
                # NIC delta is the client-leg budget for this beat. Feeding that
                # to the same reconciliation keeps the pending-bucket behaviour:
                # nothing is discarded, bytes are just credited no faster than
                # the wire can justify.
                nic_rx = delta_since(int(rx), _last.get("xnic_rx"))
                nic_tx = delta_since(int(tx), _last.get("xnic_tx"))
                _last["xnic_rx"], _last["xnic_tx"] = int(rx), int(tx)
                if _last.get("ts", 0) > 0:
                    users = xray_stats.reconcile(users, nic_tx // 2, nic_rx // 2)
        except Exception:
            pass




    online_users: list[str] = list(users.get("online") or [])
    stats_ok = bool(users.get("available"))
    ssh_rows = _ssh_rows_early
    try:
        ssh_delta, ssh_down, ssh_up, ssh_by_proto = _ssh_user_deltas(ssh_rows)
    except TypeError:
        # Test/old monkeypatch compatibility: earlier helper took no args.
        ssh_delta, ssh_down, ssh_up, ssh_by_proto = _ssh_user_deltas()
    # WireGuard / AmneziaWG: real per-peer counters, keyed by accountId. They
    # are a VPN plane billed through this heartbeat (like Xray), so they join
    # the per-user deltas BEFORE the VPN-directional snapshot below. The
    # per-user split books them under the "xray" (VPN tunnel) bucket the panel
    # already ledgers, so quota, history and charts need no new plane.
    try:
        wg = wg_svc.sample()
    except Exception as e:  # noqa: BLE001
        print(f"[warn] wireguard sample failed: {e}", flush=True)
        wg = wg_svc.empty_sample()
    # Telegram MTProto proxy: per-user counters from the proxy itself, booked
    # exactly like WireGuard (VPN tunnel bucket), so quota/history just work.
    try:
        # Self-heal: an installed proxy that is not running is started again.
        mtp_svc.ensure_running()
    except Exception as e:  # noqa: BLE001
        print(f"[warn] mtproto ensure-running failed: {e}", flush=True)
    try:
        mtp = mtp_svc.sample()
    except Exception as e:  # noqa: BLE001
        print(f"[warn] mtproto sample failed: {e}", flush=True)
        mtp = mtp_svc.empty_sample()
    wg = _merge_plane_samples(wg, mtp)
    if wg.get("delta"):
        w_delta = dict(users.get("delta") or {})
        w_down = dict(users.get("deltaDown") or {})
        w_up = dict(users.get("deltaUp") or {})
        w_proto = dict(users.get("deltaByProto") or {})
        for acc, moved in wg["delta"].items():
            w_delta[acc] = int(w_delta.get(acc) or 0) + int(moved)
            w_down[acc] = int(w_down.get(acc) or 0) + int(wg["down"].get(acc) or 0)
            w_up[acc] = int(w_up.get(acc) or 0) + int(wg["up"].get(acc) or 0)
            cur = dict(w_proto.get(acc) or {})
            cur["xray"] = int(cur.get("xray") or 0) + int(moved)
            cur.setdefault("ssh", 0)
            cur.setdefault("zivpn", 0)
            w_proto[acc] = cur
        users["delta"], users["deltaDown"], users["deltaUp"] = w_delta, w_down, w_up
        users["deltaByProto"] = w_proto
    for acc in wg.get("online") or []:
        if acc not in online_users:
            online_users.append(acc)
    # Snapshot the MEASURED per-direction deltas of the VPN planes (Xray /
    # ZIVPN) before the SSH plane is folded in. SSH is billed through its own
    # cumulative channel, so the lifetime directional counters below must be
    # credited from these untouched figures — mixing SSH bytes into the ratio
    # used to shape them is what inflated the reported download.
    users["deltaDownVpn"] = dict(users.get("deltaDown") or {})
    users["deltaUpVpn"] = dict(users.get("deltaUp") or {})
    if ssh_delta:

        merged_delta = dict(users.get("delta") or {})
        merged_down = dict(users.get("deltaDown") or {})
        merged_up = dict(users.get("deltaUp") or {})
        merged_by_proto = dict(users.get("deltaByProto") or {})
        for name, moved in ssh_delta.items():
            merged_delta[name] = int(merged_delta.get(name) or 0) + int(moved)
            merged_down[name] = int(merged_down.get(name) or 0) + int(ssh_down.get(name) or 0)
            merged_up[name] = int(merged_up.get(name) or 0) + int(ssh_up.get(name) or 0)
            cur = dict(merged_by_proto.get(name) or {})
            cur["ssh"] = int(cur.get("ssh") or 0) + int(moved)
            cur.setdefault("xray", 0)
            cur.setdefault("zivpn", 0)
            merged_by_proto[name] = cur
            if name not in online_users:
                online_users.append(name)
        users["delta"] = merged_delta
        users["deltaDown"] = merged_down
        users["deltaUp"] = merged_up
        users["deltaByProto"] = merged_by_proto
    # Real connected-user count: Xray stats are authoritative for bytes, but a
    # just-opened or briefly-idle tunnel may not move >=1 KiB during this beat.
    # Merge recent access-log sessions into presence only; usage/quota still use
    # measured byte deltas below.
    try:
        active_probe = session_probe.sample(None, ssh_rows=ssh_rows)
    except TypeError:
        active_probe = session_probe.sample(None)
    except Exception:
        active_probe = []
    active_probe = list(active_probe) + [dict(r) for r in (wg.get("sessions") or [])]
    # From this point onward every accounting/presence key is the stable account
    # UUID. Keep username only as the human-readable `user` field in sessions.
    by_name, by_id = _identity_maps()
    for field in ("delta", "deltaDown", "deltaUp", "deltaByProto", "deltaDownVpn", "deltaUpVpn"):
        users[field] = _rekey_account_map(users.get(field), by_name)

    online_users = [by_name.get(str(v), str(v)) for v in online_users]
    for row in ssh_rows:
        display = str(row.get("user") or "").strip()
        account_id = by_name.get(display, display)
        row["accountId"] = account_id
    for row in active_probe:
        raw = str(row.get("user") or "").strip()
        account_id = by_name.get(raw, raw)
        row["accountId"] = account_id
        row["user"] = by_id.get(account_id, raw)
    if stats_ok:
        # A cached Xray session (no fresh access-log line, kept only because
        # its IP still has *some* socket to this box) counts only while Xray
        # measures traffic for that account. Otherwise an unrelated socket from
        # the same address — another device behind the same NAT, the admin's
        # panel tab — kept a disconnected customer online indefinitely.
        active_probe = drop_unmeasured_cached(active_probe, online_users)
    for r in active_probe:
        r.pop("cached", None)
    session_users = [str(r.get("accountId") or "") for r in active_probe if str(r.get("accountId") or "")]
    if stats_ok:
        online_users = sorted(set(online_users) | set(session_users))
    # An SSH tunnel is a real live session whether or not Xray's stats API is
    # reachable, so its users are always present.
    ssh_online = sorted({str(r.get("accountId") or "") for r in ssh_rows if r.get("accountId")})
    if ssh_online:
        online_users = sorted(set(online_users) | set(ssh_online))
    vpn_sessions = len(online_users) if stats_ok else max(sockets, len(active_probe), len(ssh_rows))

    # Control-plane traffic is NOT VPN traffic.
    #
    # The client-leg chains match ports 80/443/8443/... — the very ports nginx
    # uses for the panel UI, agent RPC, ACME and health probes. On a node with
    # zero accounts (typically the panel's own "local-01") the Xray stats API
    # reports no users at all, so accounting fell into the socket fallback
    # below, where every dashboard poll and RPC call was credited to the Xray
    # plane. Result: "VPN traffic" grew by megabytes a day with nobody
    # connected. Each plane now needs its own evidence of a real customer
    # session before a single byte is credited to it.
    xray_evidence = bool(_known_xray_ids) and bool(active_probe or sock_bd["other"])
    zivpn_evidence = bool(_known_zivpn_ids) and sock_bd["zivpn"] > 0


    # Fold this sample into the local quota ledger so expiry / quota cutoff
    # works even while the panel is unreachable.
    try:
        from .services import enforce as enforce_svc
        enforce_svc.accrue(users.get("delta") or {})
    except Exception:
        pass
    _accrue_user_vpn_totals(
        users.get("deltaByProto") or {}, users.get("delta") or {},
        users.get("deltaDownVpn") if users.get("deltaDownVpn") is not None else (users.get("deltaDown") or {}),
        users.get("deltaUpVpn") if users.get("deltaUpVpn") is not None else (users.get("deltaUp") or {}),
    )

    # Logs are ephemeral by design: keep the node's disk clean.
    try:
        from .services import logclean
        logclean.janitor()
        if logclean.disk_pressure():
            logclean.purge(deep=True)
            push_event("disk.pressure", reason="low free space — logs purged")
    except Exception:
        pass

    # proto_leg was already sampled above (before the per-user reconciliation).


    if _last["ts"] > 0:
        dt = max(0.001, now - _last["ts"])
        # (drx, dtx) is the fleet-combined delta for this beat; (proto_drx,
        # proto_dtx) is the same delta attributed per plane so the panel can
        # chart Xray / SSH / ZIVPN separately instead of splitting a blended
        # number after the fact.
        proto_drx = {"xray": 0, "ssh": 0, "zivpn": 0}
        proto_dtx = {"xray": 0, "ssh": 0, "zivpn": 0}
        if stats_ok:
            # Authoritative VPN accounting: Xray's own per-user counters.
            # Shared convention: rx = bytes received from the customer
            # (customer upload), tx = bytes sent to them (customer download).
            drx = int(users.get("upDelta") or 0)
            dtx = int(users.get("downDelta") or 0)
            proto_drx["xray"] = drx
            proto_dtx["xray"] = dtx
            # SSH/ZIVPN do not expose per-user byte counters. Count their
            # client-leg ports separately even while Xray stats are healthy;
            # otherwise any SSH/ZIVPN usage on a node with Xray running was
            # silently ignored (e.g. 80 MB used but only the Xray 24 MB showed).
            # SSH is measured per managed Linux user straight from the sshd
            # socket counters, so it is reported whether or not the iptables
            # protocol chains exist — previously SSH usage was silently dropped
            # from the node totals on any node without those chains, while the
            # same bytes were still billed per user.
            # SSH is NOT folded in here. It is reported cumulatively on its own
            # channel (POST /api/public/node-ssh-usage) and the panel merges the
            # planes. Adding it to the heartbeat totals as well billed every SSH
            # byte twice.
            proto_drx["ssh"] = 0
            proto_dtx["ssh"] = 0
            if proto_leg:
                for proto in ("zivpn",):
                    pair = proto_leg.get(proto)
                    if not pair:
                        continue
                    cdn, cup = pair
                    pdn = delta_since(cdn, _last.get(f"{proto}_cdn"), on_reset=_on_counter_reset, source=f"iptables.{proto}.rx")
                    pup = delta_since(cup, _last.get(f"{proto}_cup"), on_reset=_on_counter_reset, source=f"iptables.{proto}.tx")
                    # wireacct protocol chains already match only the
                    # client-facing leg (OUTPUT sport / INPUT dport), so do
                    # not halve these counters or SSH/ZIVPN will under-report.
                    proto_drx[proto] = pup
                    proto_dtx[proto] = pdn
                    drx += pup
                    dtx += pdn
                _remember_protocol_baseline(proto_leg)
        elif xray_evidence or zivpn_evidence or ssh_down or ssh_up:
            # No Xray stats API. The raw NIC delta is NOT usable here: a proxy
            # moves every customer byte twice (client leg + origin leg) and
            # both legs land in both counters, so download came out at roughly
            # download+upload — about double the real figure — and upload was
            # skewed the same way. Count only the client leg, directionally,
            # straight from kernel iptables counters.
            if proto_leg:
                # Stats API is down, but the per-port chains still tell us
                # exactly which client-facing plane moved bytes. Use those
                # instead of splitting a blended number by socket counts.
                # Same rule as the stats-OK path: the SSH plane is billed only
                # through the dedicated cumulative SSH report.
                proto_drx["ssh"] = 0
                proto_dtx["ssh"] = 0
                for proto, pair in proto_leg.items():
                    if proto == "ssh":
                        continue
                    try:
                        cdn, cup = pair
                    except Exception:
                        continue
                    pdn = delta_since(cdn, _last.get(f"{proto}_cdn"), on_reset=_on_counter_reset, source=f"iptables.{proto}.rx")
                    pup = delta_since(cup, _last.get(f"{proto}_cup"), on_reset=_on_counter_reset, source=f"iptables.{proto}.tx")
                    # wireacct protocol chains already exclude the origin leg;
                    # keep the directional deltas as-is for stable fallback.
                    proto_drx[proto] = pup
                    proto_dtx[proto] = pdn
                # Baselines advance either way, so control-plane bytes on an
                # evidence-less plane are dropped for good instead of being
                # credited on a later beat.
                if not xray_evidence:
                    proto_drx["xray"] = proto_dtx["xray"] = 0
                if not zivpn_evidence:
                    proto_drx["zivpn"] = proto_dtx["zivpn"] = 0
                _remember_protocol_baseline(proto_leg)
                drx = proto_drx["xray"] + proto_drx["ssh"] + proto_drx["zivpn"]
                dtx = proto_dtx["xray"] + proto_dtx["ssh"] + proto_dtx["zivpn"]
            else:
                leg = _client_leg_totals()
                if leg is not None:

                    cdn, cup = leg
                    d_cdn = delta_since(cdn, _last.get("cdn"), on_reset=_on_counter_reset, source="iptables.client-leg.rx")
                    d_cup = delta_since(cup, _last.get("cup"), on_reset=_on_counter_reset, source="iptables.client-leg.tx")
                    # wireacct aggregate chains already count only the client
                    # leg, directionally. Do not halve them; the raw-NIC
                    # fallback below is the only path that sees both legs.
                    drx = d_cup
                    dtx = d_cdn
                    _last["cdn"], _last["cup"] = cdn, cup
                else:
                    # No VPN-plane evidence at all: neither Xray stats nor the
                    # wireacct client-leg chains answered. The old code fell back
                    # to raw NIC counters here, which bills EVERYTHING the box
                    # moves — apt upgrades, panel heartbeats, RPC, backups, log
                    # shipping — as customer VPN usage. That is the "fake traffic
                    # usage" report: quotas burned on a node with zero connected
                    # clients. Report nothing instead; usage must be measured,
                    # never inferred from the NIC.
                    drx = 0
                    dtx = 0
                    _note_unmeasured_plane()
                # The blended delta still contains the SSH bytes, but SSH is
                # billed exclusively through the dedicated cumulative report.
                # Remove the measured SSH figure from this delta and attribute
                # nothing to the SSH plane here, so no byte is billed twice.
                ssh_rx_meas = min(drx, sum(int(v) for v in ssh_up.values()))
                ssh_tx_meas = min(dtx, sum(int(v) for v in ssh_down.values()))
                proto_drx["ssh"] = 0
                proto_dtx["ssh"] = 0
                rest_rx = max(0, drx - ssh_rx_meas)
                rest_tx = max(0, dtx - ssh_tx_meas)
                drx = rest_rx
                dtx = rest_tx
                weight_xr = sock_bd["other"]
                weight_zi = sock_bd["zivpn"]
                weight_sum = weight_xr + weight_zi
                if weight_sum > 0:
                    proto_drx["xray"] = rest_rx * weight_xr // weight_sum
                    proto_dtx["xray"] = rest_tx * weight_xr // weight_sum
                    proto_drx["zivpn"] = rest_rx - proto_drx["xray"]
                    proto_dtx["zivpn"] = rest_tx - proto_dtx["xray"]
                # Same evidence rule as the per-plane path: nothing is credited
                # to a plane that has no live customer session.
                if not xray_evidence:
                    proto_drx["xray"] = proto_dtx["xray"] = 0
                if not zivpn_evidence:
                    proto_drx["zivpn"] = proto_dtx["zivpn"] = 0
                drx = proto_drx["xray"] + proto_drx["zivpn"]
                dtx = proto_dtx["xray"] + proto_dtx["zivpn"]

        else:
            drx = 0
            dtx = 0
        # WireGuard/AmneziaWG bytes come from the peers' own counters; they
        # never cross the Xray stats API or the client-leg chains used above,
        # so adding them here cannot double count.
        wg_up = int(wg.get("upTotal") or 0)
        wg_down = int(wg.get("downTotal") or 0)
        if wg_up or wg_down:
            drx += wg_up
            dtx += wg_down
            proto_drx["xray"] += wg_up
            proto_dtx["xray"] += wg_down

        raw_rx_bps = drx * 8.0 / dt
        raw_tx_bps = dtx * 8.0 / dt
        sane = raw_rx_bps <= MAX_REASONABLE_BPS and raw_tx_bps <= MAX_REASONABLE_BPS
        if drx + dtx > 0 and sane:

            # bytes/s -> bits/s
            rx_bps = raw_rx_bps
            tx_bps = raw_tx_bps
            _vpn["rx"] += drx
            _vpn["tx"] += dtx
            _vpn["xray_rx"]  += proto_drx["xray"]
            _vpn["xray_tx"]  += proto_dtx["xray"]
            _vpn["ssh_rx"]   += proto_drx["ssh"]
            _vpn["ssh_tx"]   += proto_dtx["ssh"]
            _vpn["zivpn_rx"] += proto_drx["zivpn"]
            _vpn["zivpn_tx"] += proto_dtx["zivpn"]
            _save_vpn_state()

    vps_rx_bps = 0.0
    vps_tx_bps = 0.0
    if _last["ts"] > 0:
        dt_vps = max(0.001, now - _last["ts"])
        d_vrx = delta_since(rx, int(_last["rx"]), on_reset=_on_counter_reset, source="nic.rx")
        d_vtx = delta_since(tx, int(_last["tx"]), on_reset=_on_counter_reset, source="nic.tx")
        vps_rx_bps = min(MAX_REASONABLE_BPS, d_vrx * 8.0 / dt_vps)
        vps_tx_bps = min(MAX_REASONABLE_BPS, d_vtx * 8.0 / dt_vps)
    if _last["ts"] <= 0:
        _remember_protocol_baseline(proto_leg)
    _last.update(rx=rx, tx=tx, ts=now)
    try:
        from .services import limits as limits_touch
        limits_touch.touch(list(users.get("online") or []) + list(ssh_online))
    except Exception:
        pass
    active = active_probe
    if stats_ok and online_users:
        allow = set(online_users)
        active = [r for r in active_probe if r.get("service") != "xray" or r.get("accountId") in allow]
    try:
        user_ips = _active_ips(ssh_rows)
    except TypeError:
        user_ips = _active_ips()
    for acc, ips in (wg.get("ips") or {}).items():
        merged = list((user_ips or {}).get(acc) or [])
        for ip in ips:
            if ip not in merged:
                merged.append(ip)
        user_ips = dict(user_ips or {})
        user_ips[acc] = merged
    try:
        user_conns = _active_conns(ssh_rows)
    except Exception:
        user_conns = {}
    # Account-specific SSH socket counters are trustworthy even behind shared
    # NAT. IP-only packet-filter totals mix accounts and management traffic,
    # so never present those as an individual account's usage.
    user_ip_bytes = _ssh_ip_bytes(ssh_rows, by_name)
    return {
        "cpu": psutil.cpu_percent(interval=None),
        "ram": psutil.virtual_memory().percent,
        "disk": psutil.disk_usage("/").percent,
        # Live VPN throughput in bits/s (Xray/SSH/ZiVPN traffic, not the VPS NIC)
        "nicIn": int(rx_bps),
        "nicOut": int(tx_bps),
        # Lifetime customer VPN bytes only. Idle VPS/background traffic is not
        # counted, so new/offline/empty nodes stay at 0 instead of fake usage.
        "rxBytes": int(_vpn["rx"]),
        "txBytes": int(_vpn["tx"]),
        # Per-protocol cumulative split of the same VPN bytes. The panel's
        # server-side accrual diffs these across beats to produce a real Xray
        # / SSH / ZIVPN traffic breakdown instead of guessing "remainder".
        "xrayRxBytes":  int(_vpn["xray_rx"]),
        "xrayTxBytes":  int(_vpn["xray_tx"]),
        "sshRxBytes":   int(_vpn["ssh_rx"]),
        "sshTxBytes":   int(_vpn["ssh_tx"]),
        "zivpnRxBytes": int(_vpn["zivpn_rx"]),
        "zivpnTxBytes": int(_vpn["zivpn_tx"]),

        # Raw VPS interface counters, kept SEPARATE from VPN accounting so the
        # node page can show "server bandwidth" next to "customer VPN traffic".
        "vpsRxBytes": int(rx),
        "vpsTxBytes": int(tx),
        "vpsNicIn": int(vps_rx_bps),
        "vpsNicOut": int(vps_tx_bps),
        "vpnSessions": vpn_sessions,
        # Account UUIDs with measured traffic on THIS node this interval, plus the
        # per-user byte delta so the panel never has to guess who is connected.
        "onlineUsers": online_users,
        "userDelta": users.get("delta") or {},
        # Directional split of the same interval, so the panel can build a real
        # per-user download/upload history instead of one blended number.
        "userDeltaDown": users.get("deltaDown") or {},
        "userDeltaUp": users.get("deltaUp") or {},
        # Real per-protocol per-user split. Only Xray-visible bytes are
        # attributed here (they're the only ones we can measure per-user with
        # certainty on the box). SSH/ZIVPN keys stay 0 or absent; the panel
        # keeps its account.protocol fallback for those accounts, so nothing
        # regresses for SSH-only or ZIVPN-only users.
        "userDeltaByProto": users.get("deltaByProto") or {},
        # Durable cumulative per-user totals. The panel treats this as the
        # recovery source after panel restarts, while still using userDelta for
        # live minute/hour charts. This is also included in deep-idle beats so
        # cumulative and period history cannot drift apart for quiet nodes.
        "userTotalsByProto": _user_vpn_totals_by_proto(),
        "userTotalsDirectional": _user_vpn_directional_totals(),
        # Full connected-user detail (user · ip · protocol · transport), the
        # same view the panel had before the node system existed.
        "sessions": active,
        # account UUID -> client IPs active on this node, so the panel can enforce
        # ONE combined IP limit per account across the whole fleet.
        "userIps": user_ips,
        # account UUID -> {ip: live connection count}. Same IP, many tunnels: the
        # panel counts real devices instead of collapsing a household into 1.
        "userConns": user_conns,
        # account UUID -> {ip: {"up": bytes, "down": bytes}} for this connection
        # session, measured by the iptables accounting chain. Lets the panel show
        # per-device usage under the account's Devices section.
        "userIpBytes": user_ip_bytes,
        "statsSource": "xray" if stats_ok else "sockets",
        # False while install.sh is still provisioning this box.
        "installed": _install_complete(),
        **_install_domains(),
        # REALITY public parameters only (publicKey/shortId/serverName/fp).
        # The private keys never leave the node.
        "reality": _reality_public(),
        "certificateHealth": cert_health.node_report(),
        # WireGuard/AmneziaWG public server facts (public key, port, AWG
        # obfuscation values) so the panel can build client configs. The
        # server private key never leaves the node.
        "wireguard": _wireguard_public(),
        # Telegram proxy port / domain / running state (never a secret).
        "mtproto": _mtproto_public(),
        "configWarnings": _config_warnings(),
        "configStatus": _config_status(),
        # Live systemd state for the panel's Services & installers card.
        "services": svcstat.sample(),
        # The node's own uplink benchmark (runs once after install), so the
        # panel gets a capacity figure even when it cannot reach the agent RPC.
        "bench": _self_bench(),
        # Real physical NIC inventory (name · link speed · counters · errors).
        "nics": _nic_report(),
        # Real hardware inventory measured on the box, so the panel never has
        # to guess capacity from a provider plan.
        "cores": psutil.cpu_count(logical=True) or 0,
        "ramTotalBytes": int(psutil.virtual_memory().total),
        "ramUsedBytes": int(psutil.virtual_memory().used),
        "diskTotalBytes": int(psutil.disk_usage("/").total),
        "diskUsedBytes": int(psutil.disk_usage("/").used),
    }





def _own_public_ip() -> str:
    try:
        from .services import publicip
        return publicip.get()
    except Exception:
        return ""


def _wireguard_public() -> dict:
    """Public WireGuard facts + this server's own address for the Endpoint."""
    try:
        info = wg_svc.public_info()
    except Exception:
        return {}
    ip = _own_public_ip() if info else ""
    if ip:
        info = {k: (dict(v, ip=ip) if isinstance(v, dict) else v) for k, v in info.items()}
    return info


def _mtproto_public() -> dict:
    try:
        info = mtp_svc.public_info()
    except Exception:
        return {}
    ip = _own_public_ip() if info else ""
    if ip and isinstance(info, dict):
        info = dict(info, ip=ip)
    return info


def _merge_plane_samples(a: dict, b: dict) -> dict:
    """Combine two per-account plane samples (WireGuard + MTProto)."""
    out = {k: (dict(v) if isinstance(v, dict) else list(v) if isinstance(v, list) else v)
           for k, v in (a or {}).items()}
    for field in ("delta", "down", "up"):
        cur = out.setdefault(field, {})
        for acc, n in ((b or {}).get(field) or {}).items():
            cur[acc] = int(cur.get(acc) or 0) + int(n or 0)
    for acc in (b or {}).get("online") or []:
        if acc not in out.setdefault("online", []):
            out["online"].append(acc)
    for acc, ips in ((b or {}).get("ips") or {}).items():
        cur_ips = out.setdefault("ips", {}).setdefault(acc, [])
        for ip in ips:
            if ip not in cur_ips:
                cur_ips.append(ip)
    out["sessions"] = list(out.get("sessions") or []) + list((b or {}).get("sessions") or [])
    for field in ("upTotal", "downTotal"):
        out[field] = int(out.get(field) or 0) + int((b or {}).get(field) or 0)
    return out


async def run(cfg: Config, interval: float = 3.0) -> None:
    """Adaptive heartbeat with a Remnawave-style deep-idle mode.

    Three cadences based on measured NIC throughput:

      • ACTIVE  – live user traffic detected → full telemetry every 5 s.
      • QUIET   – ~1 min without traffic     → full telemetry every 60 s.
      • DEEP    – ~5 min without traffic     → 120-byte beacon every 5 min.

    A DEEP beacon carries only {nodeId, idle:true} so the master knows we're
    alive without shipping CPU/RAM/NIC snapshots. Any traffic spike drops us
    straight back to ACTIVE on the next tick, and every 20th DEEP beat sends
    one full snapshot so the panel dashboards stay fresh even on empty nodes.

    Every POST is HMAC-SHA256 signed with the shared secret; signing costs a
    few microseconds and lets the master reject forged/replayed beats.
    """
    IDLE_BPS = 8_000            # < 8 kbps ≈ no user traffic (just our own beat)
    QUIET_AFTER = 12            # ~1 min quiet → QUIET cadence
    DEEP_AFTER = 60             # ~5 min quiet → DEEP cadence (beacon-only)
    # Presence must flip offline→online within ~4 s, so even the idle
    # cadences never sleep longer than that.
    QUIET_INTERVAL = 4.0
    DEEP_INTERVAL = 4.0
    DEEP_FULL_EVERY = 20        # send one full snapshot per ~100 min in DEEP
    idle_streak = 0
    deep_tick = 0
    last_sess_sig = ""
    hello = True                # first beat after (re)connect ships a full dump
    beat_no = 0
    wd_tick = 0                 # xray watchdog cadence (see loop below)
    fail_count = 0              # consecutive failed POSTs → jittered backoff

    LOGS_EVERY = 40             # refresh the pushed log bundle every ~10 min
    secret = (cfg.shared_secret or "").encode()


    # SSH byte counters vanish with the connection, so sample them faster than
    # the beat cadence; the heartbeat drains whatever accrued.
    try:
        from .services import sshsess
        sshsess.start_sampler(2.0)
    except Exception:
        pass

    # Prime the NIC counters so the first sample reports a real delta.
    await snapshot(cfg.agent_port)
    # Startup jitter: a fleet restarted together (panel redeploy /
    # `vortexa update-nodes`) must not beat in lockstep, or the panel sees a
    # thundering-herd spike every few seconds. Spread first beats across one
    # interval so ingest load stays flat.
    await asyncio.sleep(1.0 + random.uniform(0.0, interval))
    # Bug 5: IPv4-first outbound (PREFER_IPV6=1 opts back into dual-stack).
    async with async_client(timeout=10) as client:
        while True:
            snap = await snapshot(cfg.agent_port)
            # Expiry / quota / daily-quota are TIME based, so they have to be
            # re-checked on a clock, not only when the panel happens to push a
            # new set. Cheap: it only touches services when a verdict changed.
            try:
                reenforce()
            except Exception as e:  # noqa: BLE001
                print(f"[warn] local re-enforcement failed: {e}", flush=True)
            # Watchdog: a missing/masked/disabled xray.service never restarts
            # itself, so the panel just keeps reporting "Service down: xray"
            # forever. Re-create the unit and start it from the beat loop.
            wd_tick += 1
            if wd_tick % 20 == 0:
                try:
                    # The app dials 6000-19999 from the first try; keep the
                    # range redirect/firewall ready even before any account is
                    # assigned or while the daemon is restarting.
                    await asyncio.to_thread(zivpn_svc.ensure_udp_health, True)
                except Exception as e:
                    print(f"[warn] ZiVPN UDP health check failed: {e}", flush=True)

                try:
                    if not xray_svc.is_up():
                        xray_svc.repair_startup()
                except Exception as e:  # noqa: BLE001
                    print(f"[warn] xray watchdog failed: {e}", flush=True)

                # Client-path watchdog: a node whose rendered nginx/Xray config
                # predates a path the panel now hands out serves an HTML error
                # page on it forever. Re-render + reload when the drift is
                # structural (missing location / dead inbound).
                try:
                    from .services import pathheal
                    res = await asyncio.to_thread(pathheal.check_and_heal)
                    if res.get("healed"):
                        print(f"[info] client-path drift repaired: {res.get('drift')}", flush=True)
                except Exception as e:  # noqa: BLE001
                    print(f"[warn] path watchdog failed: {e}", flush=True)
            live_bps = int(snap.get("nicIn", 0)) + int(snap.get("nicOut", 0))

            # Presence is push-only: the panel never asks us who is connected, it
            # just reads our last beat. So we must never back off into deep-idle
            # while clients are online, and we must report immediately when the
            # connected set changes (a disconnect has to reach the panel fast).
            sess = snap.get("sessions") or []
            sig_now = ",".join(sorted(f"{r.get('user','')}@{r.get('ip','')}" for r in sess))
            churn = sig_now != last_sess_sig
            last_sess_sig = sig_now
            if sess or int(snap.get("vpnSessions", 0)) > 0 or churn:
                idle_streak = 0
                deep_tick = 0
            elif live_bps < IDLE_BPS:
                idle_streak = min(idle_streak + 1, DEEP_AFTER + 1)
            else:
                idle_streak = 0
                deep_tick = 0

            deep = idle_streak >= DEEP_AFTER
            quiet = idle_streak >= QUIET_AFTER
            # A queued node event always earns a full beat so the panel (and
            # the Telegram admin chat) hear about it immediately.
            send_full = (hello or (not deep) or churn
                         or bool(_events) or (deep_tick % DEEP_FULL_EVERY == 0))

            # The connect beat (and a slow refresh afterwards) carries the whole
            # picture up front: NIC inventory + link speeds are already in the
            # snapshot, and the journal tails ride along here — so the panel has
            # everything before a single customer connects.
            beat_no += 1
            extra = {}
            if hello or beat_no % LOGS_EVERY == 1:
                # Tails ride to the panel, then the node forgets them.
                # journalctl x4 units is heavy — never on the event loop.
                extra = {"logs": await asyncio.to_thread(_log_bundle), "hello": hello}
                try:
                    from .services import logclean
                    logclean.purge(deep=False)
                except Exception:
                    pass

            extra["bannerRev"] = _banner_rev[0]
            extra["realityRev"] = _reality_rev()
            extra["usersRev"] = _users_rev[0]
            extra["usersFailed"] = dict(_users_failed[0])
            extra["caps"] = _CAPS

            # Service state changes become node events (panel alert + Telegram).
            try:
                svc_now = svcstat.sample()
                down_now = {k for k, v in (svc_now or {}).items()
                            if isinstance(v, dict) and v.get("installed") and not v.get("running")}
                for name in sorted(down_now - _down_prev):
                    push_event("service.down", service=name)
                for name in sorted(_down_prev - down_now):
                    push_event("service.up", service=name)
                _down_prev.clear()
                _down_prev.update(down_now)
            except Exception:
                pass
            if hello:
                push_event("node.online", reason="agent started")
            pending = drain_events()
            if pending:
                extra["events"] = pending


            # Close the pinning race: uvicorn loaded server.crt at process
            # start, so the fingerprint we REPORT to the panel must be the
            # one uvicorn is SERVING, not whatever is on disk right now.
            # If install.sh (or an ACME renewal) rewrote the file after
            # uvicorn started, we self-restart so served and reported stay
            # in lockstep — systemd Restart=always brings us straight back.
            disk_fp = cert_fingerprint(cfg)
            if not _served_fp[0]:
                # First beat after startup: the file we can read now IS what
                # uvicorn loaded (it was loaded moments ago). Prime the pin.
                _served_fp[0] = disk_fp
            elif disk_fp and disk_fp != _served_fp[0]:
                print("[warn] TLS cert changed on disk — restarting agent to serve it", flush=True)
                os._exit(1)
            fp = _served_fp[0]
            from .version import current as _agent_version
            _ver = _agent_version()
            payload = (
                {"nodeId": cfg.node_id, "nodeUuid": cfg.node_uuid, "agentPort": cfg.agent_port,
                 "version": _ver, "agentVersion": _ver, "fingerprint": fp, **snap, **extra}
                if send_full else

                {
                    "nodeId": cfg.node_id,
                    "nodeUuid": cfg.node_uuid,
                    "agentPort": cfg.agent_port,
                    "version": _ver,
                    "agentVersion": _ver,
                    "fingerprint": fp,
                    "bannerRev": _banner_rev[0],
                    "realityRev": _reality_rev(),
                    "usersRev": _users_rev[0],
                    "usersFailed": dict(_users_failed[0]),
                    "caps": _CAPS,
                    "idle": True,
                    "installed": _install_complete(),
                    **_install_domains(),
                    "reality": _reality_public(),
                    "certificateHealth": snap.get("certificateHealth"),
                    "configStatus": _config_status(),
                    "wireguard": _wireguard_public(),
                    "mtproto": _mtproto_public(),
                    "services": svcstat.sample(),
                    # Presence must be explicit on every beat. If the node says
                    # "[]", the panel clears stale online/IP rows immediately
                    # instead of preserving the last non-empty session set.
                    "vpnSessions": snap.get("vpnSessions", 0),
                    "onlineUsers": snap.get("onlineUsers", []),
                    "userDelta": snap.get("userDelta", {}),
                    "userDeltaDown": snap.get("userDeltaDown", {}),
                    "userDeltaUp": snap.get("userDeltaUp", {}),
                    "userDeltaByProto": snap.get("userDeltaByProto", {}),
                    # Keep the authoritative per-user counters flowing even in
                    # deep-idle mode. Omitting them made all-time usage advance
                    # only on rare full beats while period history lagged.
                    "userTotalsByProto": snap.get("userTotalsByProto", {}),
                    "sessions": snap.get("sessions", []),
                    "userIps": snap.get("userIps", {}),
                    "userConns": snap.get("userConns", {}),
                    "userIpBytes": snap.get("userIpBytes", {}),
                    "statsSource": snap.get("statsSource", "sockets"),
                    # Live VPN throughput. Without these the panel's speed
                    # cards for every remote node went blank as soon as the
                    # cadence backed off, so only the local node ever showed a
                    # realtime speed.
                    "nicIn": snap.get("nicIn", 0),
                    "nicOut": snap.get("nicOut", 0),
                    "rxBytes": snap.get("rxBytes", 0),
                    "txBytes": snap.get("txBytes", 0),

                    # Even deep-idle beats must carry real hardware + NIC state.
                    # Otherwise the panel can only fall back to provider-plan
                    # guesses (2 CPU / 4 GB / 40 GB) and the NIC card goes blank.
                    "cpu": snap.get("cpu", 0),
                    "ram": snap.get("ram", 0),
                    "disk": snap.get("disk", 0),
                    "vpsRxBytes": snap.get("vpsRxBytes", 0),
                    "vpsTxBytes": snap.get("vpsTxBytes", 0),
                    "vpsNicIn": snap.get("vpsNicIn", 0),
                    "vpsNicOut": snap.get("vpsNicOut", 0),
                    "nics": snap.get("nics", []),
                    "cores": snap.get("cores", 0),
                    "ramTotalBytes": snap.get("ramTotalBytes", 0),
                    "ramUsedBytes": snap.get("ramUsedBytes", 0),
                    "diskTotalBytes": snap.get("diskTotalBytes", 0),
                    "diskUsedBytes": snap.get("diskUsedBytes", 0),
                }
            )
            body = json.dumps(payload, separators=(",", ":"))
            ts = str(int(time.time()))
            headers = {"Content-Type": "application/json"}
            if cfg.bearer:
                headers["Authorization"] = f"Bearer {cfg.bearer}"
            if secret:
                # Sign the PLAINTEXT body. The panel inflates a gzipped body at
                # its front door BEFORE verifying, so the HMAC is always over the
                # decompressed JSON — compression must never change what we sign.
                headers["X-Timestamp"] = ts
                # HMAC-SHA512 + legacy SHA-256 (older panels read only the latter).
                headers.update(nodecrypto.sig_headers(secret, f"{ts}.{body}"))
            # Uplink compression (negotiated via acceptGzip). Full beats are
            # 20-200 KB of repetitive per-user JSON that gzips ~5-10x; skip the
            # tiny deep-idle beacon where the framing overhead isn't worth it.
            content = body
            if _accept_gzip[0] and len(body) >= 1024:
                try:
                    content = gzip.compress(body.encode(), 6)
                    headers["Content-Encoding"] = "gzip"
                except Exception:
                    content = body  # any zip failure → send plaintext
            try:
                res = await client.post(
                    f"{cfg.master}/api/public/node-heartbeat",
                    content=content,
                    headers=headers,
                )
                # A rejected beat (bad key 401, blocked 403/429, deleted 410,
                # restarting 503, wrong URL 404) used to be treated as delivered:
                # the node cleared its backoff and dropped the full "hello" dump
                # while the panel had booked nothing, so usage silently froze.
                if not (200 <= res.status_code < 300):
                    _note_beat_rejected(res, cfg.master)
                    raise RuntimeError(f"heartbeat rejected: HTTP {res.status_code}")
                _note_beat_accepted()
                hello = False   # the panel has the full picture now
                fail_count = 0  # a good beat clears any backoff
                # The panel answers with the SSH banner bundle whenever it
                # changed. We render OUR flag / country / city into it so the
                # "Server Message" always names the node being connected to.
                try:
                    data = res.json()
                except Exception:
                    data = {}
                # Track the panel's gzip-uplink capability live. Set the moment a
                # beat/handshake reply carries acceptGzip; a panel with
                # PANEL_ACCEPT_GZIP=0 sends false and we fall back to plaintext
                # within one beat. This is a bandwidth choice, never a security one.
                if isinstance(data, dict) and "acceptGzip" in data:
                    _accept_gzip[0] = bool(data.get("acceptGzip"))
                # The panel tells us whether it still holds our TLS pin. If it
                # lost it (redeploy / cold worker), re-enrol immediately so
                # panel → node pushes stop failing with "node not paired".
                if isinstance(data, dict) and data.get("paired") is False:
                    try:
                        await handshake(cfg)
                    except Exception as e:
                        print(f"[warn] re-handshake failed: {e}", flush=True)
                # Panel ships the authoritative user set whenever our rev is
                # stale (fresh install, wiped config, panel-side edit).
                # Fleet-wide IP-limit verdict: the panel counted this
                # account's devices on EVERY node and returns the surplus we
                # must drop here.
                # Operator pressed "Run benchmark": the panel only passes a
                # request id; the node runs its own speed test and reports
                # the result in a later beat.
                bench_req = (data or {}).get("benchRequest")
                if isinstance(bench_req, str) and bench_req:
                    try:
                        from .services import netbench
                        netbench.request(bench_req)
                    except Exception as e:
                        print(f"[warn] bench request failed: {e}", flush=True)
                bans = (data or {}).get("ipBans")
                if isinstance(bans, dict):
                    try:
                        from .services import limits as limits_svc
                        # The beat also carries the operator-configured ban
                        # window and the never-ban admin allowlist.
                        limits_svc.set_fleet_bans(
                            bans,
                            minutes=(data or {}).get("ipBanMinutes"),
                            safe_ips=(data or {}).get("ipBanSafe") or [],
                        )
                    except Exception as e:
                        print(f"[warn] ip-ban apply failed: {e}", flush=True)

                # Fleet-wide quota / suspension verdict. Computed by the panel
                # from the MERGED ledger of every node, so an account that ate
                # its quota across ten nodes stops on all ten at once instead of
                # looking legal on each box individually.
                blocks = (data or {}).get("forceBlock")
                if isinstance(blocks, dict):
                    try:
                        from .services import enforce as enforce_svc
                        if enforce_svc.set_fleet_blocks(blocks) and not isinstance(
                            (data or {}).get("users") or (data or {}).get("usersSealed"), dict
                        ):
                            cached = _last_user_set[0]
                            if cached:
                                _apply_user_set(cached, _users_rev[0])
                    except Exception as e:
                        print(f"[warn] fleet block apply failed: {e}", flush=True)
                user_set = None  # credentials must arrive authenticated and sealed
                sealed = (data or {}).get("usersSealed")
                if isinstance(sealed, dict) and secret:
                    # AES-256-GCM, key derived from OUR secret: only this node
                    # can read the account list (a CDN in front of the panel
                    # sees ciphertext only).
                    plain = nodecrypto.unseal(secret, "users", f"users:{cfg.node_id}", sealed)
                    try:
                        user_set = json.loads(plain.decode()) if plain else None
                    except Exception:
                        user_set = None
                    if user_set is None:
                        print("[warn] sealed account list failed to decrypt — ignored", flush=True)
                if isinstance(user_set, dict):
                    _apply_user_set(user_set, str((data or {}).get("usersRev") or ""))

                rk = (data or {}).get("realityKeys")
                if isinstance(rk, dict) and secret:
                    await asyncio.to_thread(_apply_reality_keys, rk, secret)

                zivpn_settings = (data or {}).get("zivpnSettings")
                if isinstance(zivpn_settings, dict):
                    try:
                        await asyncio.to_thread(zivpn_svc.set_obfs, str(zivpn_settings.get("obfs") or ""))
                    except Exception as e:
                        print(f"[warn] ZiVPN settings apply failed: {e}", flush=True)

                wg_settings = (data or {}).get("wireguardSettings")
                if isinstance(wg_settings, dict):
                    try:
                        # Ports / MTU / AmneziaWG values from panel Settings.
                        await asyncio.to_thread(wg_svc.apply_settings, wg_settings)
                    except Exception as e:
                        print(f"[warn] wireguard settings apply failed: {e}", flush=True)

                mtp_settings = (data or {}).get("mtprotoSettings")
                if isinstance(mtp_settings, dict):
                    try:
                        # Telegram proxy port / fake-TLS domain / ad tag.
                        await asyncio.to_thread(mtp_svc.apply_settings, mtp_settings)
                    except Exception as e:
                        print(f"[warn] mtproto settings apply failed: {e}", flush=True)

                bundle = (data or {}).get("banner")
                if isinstance(bundle, dict):
                    banner_writer.apply(bundle, cfg.node_id)
                    _banner_rev[0] = str(bundle.get("rev") or "")
            except Exception:
                fail_count += 1  # master marks us offline after ~10 min of silence


            if deep:
                deep_tick += 1
                sleep_for = DEEP_INTERVAL
            elif quiet:
                sleep_for = QUIET_INTERVAL
            else:
                sleep_for = interval
            # Failure backoff (Phase F): a brief panel brown-out (restart /
            # redeploy) must not be retry-stormed by the whole fleet at full
            # cadence. Back off exponentially with jitter, capped at 60 s; the
            # next good beat resets fail_count and snaps back to normal cadence.
            # No failure → add small jitter so a lockstep-restarted fleet spreads
            # its beats instead of spiking the panel every few seconds. Idle
            # cadences jitter DOWNWARD only, keeping the ~4 s presence envelope.
            if fail_count:
                sleep_for = min(60.0, sleep_for * (2 ** min(fail_count, 6))) * random.uniform(0.8, 1.2)
            elif deep or quiet:
                sleep_for *= random.uniform(0.8, 1.0)
            else:
                sleep_for *= random.uniform(0.9, 1.1)
            await asyncio.sleep(sleep_for)
