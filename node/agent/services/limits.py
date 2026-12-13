"""Per-user enforcement on the node: IP limit + speed limit.

Xray-core has no native "max devices" or "max Mbps" knob, so the agent does
what the single-server panel used to do, now on every node:

  * IP limit  — tail the Xray access log (and `who` for SSH), build
                email -> {client ip} for a sliding window and drop the
                surplus IPs with an iptables chain (AUTOSCRIPT_IPLIMIT).
                SSH sessions over the limit are killed outright.
  * Speed     — HTB shaping per client IP on the WAN device (egress) and on
                an IFB device (ingress), rates taken from the user's
                speedDnKbps / speedUpKbps.

Everything is best effort: if iptables / tc are missing the loop degrades to
a no-op instead of breaking the data plane.
"""
from __future__ import annotations

import os
import json
import pathlib
import re
import shutil
import subprocess
import threading
import time

from . import marks, xray_config


ACCESS_LOG = pathlib.Path("/var/log/xray/access.log")
CHAIN = "AUTOSCRIPT_IPLIMIT"
WINDOW_SEC = 180
# Presence window: how long an IP stays reported to the panel as "connected
# right now" after we last saw evidence of it. This CANNOT be a couple of
# seconds: the Xray access log only writes a line when a NEW connection is
# opened, so a single long-lived VLESS/VMess session produces no log lines at
# all while it streams. With a 5s window such a user showed traffic but an
# empty "Connected IPs" list. Shaping/IP-limit bookkeeping keeps using the
# longer WINDOW_SEC above.
ONLINE_WINDOW_SEC = float(os.environ.get("PRESENCE_WINDOW_SEC", "30"))

IFB = "ifb-autoscript"

# Our HTB root qdisc signature — used to distinguish an htb tree WE built
# from one the legacy backend/scripts/tc_limit.sh installed (which uses
# default 999 r2q 10). If the wire device already has an htb root that
# isn't ours, we refuse to touch it (see Bug 3).
OUR_DEFAULT = "fff0"
PREVIOUS_DEFAULT = "9999"
OUR_R2Q = "1000"
OUR_CATCHALL = int(OUR_DEFAULT, 16)

# ── shaping ceiling ─────────────────────────────────────────────────────
#
# The panel's Mbps field is an admin cap, not a best-effort target.  Older
# builds added large headroom/ceil percentages above the configured value,
# which let an xHTTP user burst past (for example) a 200 Mbps package.  Keep
# HTB rate and ceil at the configured Kbps and use only bucket/queue sizing for
# stability, so the shaper smooths traffic without raising the cap.
# Uplink is ingress-mirrored through IFB, so give it a larger token bucket to
# avoid packet-up/stream-up xHTTP POST bursts collapsing TCP to a few Mbps.
UP_BURST_SEC = float(os.environ.get("SHAPE_UP_BURST_SEC", "0.05"))

# ── ramp-up behaviour ───────────────────────────────────────────────────
#
# "Speed climbs from 1 Mbit to 37 Mbit over half a minute" is a ramp problem,
# not a ceiling problem: the token bucket starts nearly empty and the AQM
# drops during TCP slow start. Fat buckets + a relaxed queue make the flow
# jump straight to the plan rate and then stay there.
BURST_SEC = float(os.environ.get("SHAPE_BURST_SEC", "0.05"))
# A 256 KiB minimum bucket was larger than a full second of traffic on a
# 2 Mbps plan. Speed-test windows therefore observed 14-32 Mbps before HTB
# settled. Keep only enough tokens for normal packet scheduling jitter.
_BURST_FLOOR = int(os.environ.get("SHAPE_BURST_FLOOR_KB", "16")) * 1024
CODEL_TARGET = os.environ.get("SHAPE_CODEL_TARGET", "40ms")
CODEL_INTERVAL = os.environ.get("SHAPE_CODEL_INTERVAL", "400ms")
QUEUE_SEC = float(os.environ.get("SHAPE_QUEUE_SEC", "0.25"))




# username -> limits dict
_limits: dict[str, dict] = {}
_username_to_account: dict[str, str] = {}
_lock = threading.Lock()
# username -> {ip: last_seen_ts}
_seen: dict[str, dict[str, float]] = {}
# username -> {ip: last REAL evidence ts}: an access-log / SSH line or an open
# socket from that address. `touch()` (account moved traffic) never writes it.
_evidence: dict[str, dict[str, float]] = {}
# Measured traffic keeps an address listed only while it produced real
# evidence within this window. Before, any traffic on the account re-stamped
# EVERY address seen in the last 3 minutes, so with one device still connected
# all devices that already left stayed "connected" forever.
PROOF_HOLD_SEC = float(os.environ.get("PRESENCE_PROOF_HOLD_SEC", "90"))
# IPs currently DROPped by our iptables chain -> the single account identity
# that earned the block. A firewall DROP is fleet-wide, so it may only be used
# when exactly ONE account is seen from that address; otherwise an IP strike on
# account A would kick account B off the same NAT (the cross-account bug).
_blocked: dict[str, str] = {}
# Panel-decided surplus IPs (fleet-wide cap): username -> {ip}
_fleet_bans: dict[str, set[str]] = {}
_fleet_at: list[float] = [0.0]
# Timed device bans applied on THIS box, keyed by (account identity, ip) --
# never by ip alone. Two accounts behind the same NAT are independent: banning
# one account's device must leave the other account untouched.
# A multi-device violation is never permanent; the device may reconnect once
# the window passes (default 10 minutes, configurable in the panel Settings).
_ban_until: dict[tuple[str, str], float] = {}
BAN_STATE_FILE = pathlib.Path("/var/lib/autoscript-node/ip-limit-bans.json")
_ban_minutes: list[float] = [10.0]
# Addresses this node must never DROP: the admin IPs the panel ships on every
# beat, plus anything currently SSH'd into this box. Blocking one of them would
# lock the operator out of his own server.
_safe_ips: set[str] = set()
_ssh_peers_cache: dict = {"at": 0.0, "ips": set()}
# How long a panel decision stays authoritative before the node falls back to
# its own (per-node) cap — the panel beats every ~15 s.
FLEET_TTL = 120.0

# Device bans must never be a whole-host firewall action.  Port 22 is the
# administrator's real sshd listener *and* is shared by SSH tunnel accounts,
# so SSH tunnel violations are enforced by _kill_ssh only.  Firewall bans are
# limited to the dedicated Xray fronts and the dedicated ZIVPN UDP listener.
# Keeping management SSH out of this list is intentional and non-negotiable.
VPN_BAN_TCP_PORTS = [80, 443, 8080, 8880, 2052, 2082, 2086, 2095,
                     2053, 2083, 2087, 2096, 8443]
DIRECT_VPN_BAN_TCP_PORTS = [2444, 2446, 2447, 2448, 2449, 2450]
VPN_BAN_UDP_PORTS = [5667]


# ── classid allocation ──────────────────────────────────────────────────
#
# Bug 2: previously a pure hash of the IP produced the classid, which meant
# two unrelated client IPs could collide onto the same HTB class and
# unknowingly share one throttle. We now hand out classids from an explicit
# pool so uniqueness across currently-active IPs is guaranteed. Ids are
# reclaimed when the IP ages out of the sliding window so the pool doesn't
# grow unbounded.
_MIN_CID = 100
_MAX_CID = 0x0FFF  # 4096 and above are reserved for per-account classes.
_ip_class: dict[str, int] = {}     # ip  -> classid
_used_cids: set[int] = set()
_free_cids: list[int] = []
_next_cid: list[int] = [_MIN_CID]
# Bug 1: we used to store just the classid here, so a rate change on an IP
# already shaped once was silently skipped. Store the full (classid, up, dn)
# and only skip when EVERYTHING matches what we last applied.
_shaped: dict[str, tuple[int, int, int]] = {}

# ── mark-based (identity) shaping ────────────────────────────────────────
#
# The primary enforcement path. Classids live in their own range so they can
# never collide with the per-IP fallback pool above. Two classes per account
# and per device: one for the customer's download, one for their upload.
MARK_CID_BASE = 0x1000
FW_PRIO = "2"
# username -> (up_kbps, dn_kbps) last successfully applied via marks
_mark_shaped: dict[str, tuple[int, int]] = {}
# Last successful refresh. tc state can disappear after a network restart
# without this process restarting; a permanent cache hit then lies about it.
_mark_refreshed: dict[str, float] = {}
MARK_REFRESH_SEC = 15.0
# Raw panel rows from the last push (needed to (re)sync marking rules).
_raw_users: list[dict] = []
_marks_ok = [False]

# Bug 3: set true if we detect a foreign htb root on the WAN device (or on
# IFB). While true, _shape() no-ops instead of stomping over it. Cleared
# when the offending qdisc is gone (checked once per tick in _tc_root).
_foreign_qdisc: list[bool] = [False]


def _mark_cids(slot: int) -> tuple[int, int]:
    """(download classid, upload classid) for an account slot."""
    base = MARK_CID_BASE + (slot - 1) * 2
    return base, base + 1



def _allocate_classid(ip: str) -> int:
    cid = _ip_class.get(ip)
    if cid is not None:
        return cid
    if _free_cids:
        cid = _free_cids.pop()
    else:
        n = _next_cid[0]
        while n in _used_cids or n == OUR_CATCHALL:
            n += 1
        if n > _MAX_CID:
            return 0
        cid = n
        _next_cid[0] = n + 1
    _used_cids.add(cid)
    _ip_class[ip] = cid
    return cid


def _release_classid(ip: str) -> None:
    """Best effort: remove the IP's tc class/filter and return the id to the pool."""
    cid = _ip_class.pop(ip, None)
    prev = _shaped.pop(ip, None)
    if cid is None:
        return
    _used_cids.discard(cid)
    _free_cids.append(cid)
    if prev is None:
        return
    if not shutil.which("tc"):
        return
    dev = _wan_dev()
    if dev:
        _sh(["tc", "filter", "del", "dev", dev, "protocol", "ip", "parent", "1:",
             "prio", "1", "u32", "match", "ip", "dst", "%s/32" % ip])
        _sh(["tc", "class", "del", "dev", dev, "classid", "1:%x" % cid])
    _sh(["tc", "filter", "del", "dev", IFB, "protocol", "ip", "parent", "1:",
         "prio", "1", "u32", "match", "ip", "src", "%s/32" % ip])
    _sh(["tc", "class", "del", "dev", IFB, "classid", "1:%x" % cid])


def set_users(users: list[dict]) -> None:
    """Called on every panel push with the full user set for this node."""
    table: dict[str, dict] = {}
    identities: dict[str, str] = {}
    rows: list[dict] = []
    for u in users or []:
        name = str(u.get("username") or "").strip()
        identity = str(u.get("accountId") or name).strip()
        if not name or not identity:
            continue
        rows.append(dict(u))
        identities[name] = identity
        table[identity] = {
            "ipLimit": int(u.get("ipLimit") or 0),
            "up": int(u.get("speedUpKbps") or 0),
            "dn": int(u.get("speedDnKbps") or 0),
        }
    with _lock:
        _limits.clear()
        _limits.update(table)
        _username_to_account.clear()
        _username_to_account.update(identities)
        _raw_users.clear()
        _raw_users.extend(rows)
        # Refresh kernel rules after a push. Keep the prior rates so disabled
        # directions and removed accounts can still have their classes removed.
        _mark_refreshed.clear()
    _sync_marks()


def _sync_marks() -> dict[str, dict]:
    """(Re)install the identity marking rules for the current account set."""
    if os.geteuid() != 0:
        return {}
    with _lock:
        rows = list(_raw_users)
    try:
        table = marks.sync(rows)
    except Exception as e:  # never take the loop down
        print("[warn] limits: mark sync failed: %s" % e, flush=True)
        return {}
    _marks_ok[0] = bool(table)
    return table



def active_ips() -> dict[str, list[str]]:
    """account UUID -> client IPs currently active on THIS node.

    Shipped in every heartbeat so the panel can add up the same account's
    devices across all nodes and enforce ONE combined IP limit.
    """
    now = time.time()
    out: dict[str, list[str]] = {}
    with _lock:
        for name, ips in _seen.items():
            live = [ip for ip, ts in ips.items() if now - ts <= ONLINE_WINDOW_SEC]
            if live:
                out[name] = live[:200]
    return out


def _identity_of(name: str) -> str:
    raw = str(name or "").strip()
    short = raw.split("@")[0] if "@" in raw else raw
    return _username_to_account.get(short, short)


def is_live(name: str, ip: str) -> bool:
    identity = _identity_of(name)
    with _lock:
        ts = (_seen.get(identity) or {}).get(str(ip or ""))
    return ts is not None and time.time() - ts <= ONLINE_WINDOW_SEC


def _note_evidence(identity: str, ip: str, now: float) -> None:
    """Caller holds _lock. Records real proof that `ip` is this account's device."""
    _seen.setdefault(identity, {})[ip] = now
    _evidence.setdefault(identity, {})[ip] = now


def touch(identities, now: float | None = None) -> None:
    """The account moved traffic: keep its RECENTLY PROVEN addresses listed.

    Only addresses with real evidence (log line / open socket) in the last
    PROOF_HOLD_SEC are re-stamped, so a device that disconnected drops off
    within ~2 minutes even while another device of the same account is still
    online. When none qualifies (one device on a long, log-quiet download
    through a CDN), the most recently proven address is kept, bounded by
    WINDOW_SEC.
    """
    now = time.time() if now is None else now
    with _lock:
        for raw in identities or []:
            for identity in {str(raw or "").strip(), _identity_of(raw)}:
                ips = _seen.get(identity)
                if not identity or not ips:
                    continue
                proof = _evidence.get(identity) or {}
                bumped = False
                best_ip, best_at = "", 0.0
                for ip, ts in list(ips.items()):
                    at = proof.get(ip, ts)
                    if now - at <= PROOF_HOLD_SEC:
                        ips[ip] = now
                        bumped = True
                    if at > best_at:
                        best_ip, best_at = ip, at
                if not bumped and best_ip and now - best_at <= WINDOW_SEC:
                    ips[best_ip] = now


# (sampled-at, peer IPs) from the newest established-socket scan.
_live_peers: list = [0.0, set()]
LIVE_PEERS_MAX_AGE_SEC = 30.0


def direct_alive(name: str) -> bool:
    """True when one of the account's recent IPs holds an open socket to us.

    A device connected straight to the node (no CDN in between) has its own
    TCP connection here, and the kernel closes it when the device leaves. So an
    open socket is hard proof the customer is still there, even during a long
    download where the device sends nothing. Behind a CDN the socket belongs to
    the CDN edge, never to the customer's address, so this stays False there.
    """
    at, peers = _live_peers[0], _live_peers[1]
    if not peers or time.time() - at > LIVE_PEERS_MAX_AGE_SEC:
        return False
    identity = _identity_of(name)
    now = time.time()
    with _lock:
        ips = dict(_seen.get(identity) or {})
    for ip, ts in ips.items():
        bare = ip[7:] if ip.startswith("::ffff:") else ip
        if bare in peers and now - ts <= WINDOW_SEC:
            return True
    return False


def _refresh_from_sockets(now: float, live_peers: set[str]) -> None:
    """Keep a recently seen (account, IP) alive while that IP holds a socket.

    Admin / ban-safe addresses are skipped: the panel shares port 443 with the
    VPN listeners, so the admin's open panel tab is an established socket from
    the very address he tested a VPN account from. Counting it kept that
    account "online" for as long as the panel stayed open, long after the VPN
    was disconnected. Those addresses stay online only through real traffic
    (Xray stats) or fresh access-log lines.
    """
    if not live_peers:
        return
    with _lock:
        safe = {ip[7:] if ip.startswith("::ffff:") else ip for ip in _safe_ips}
        live_peers = {ip for ip in live_peers if ip not in safe}
        if not live_peers:
            return
        for identity, ips in _seen.items():
            for ip, ts in list(ips.items()):
                bare = ip[7:] if ip.startswith("::ffff:") else ip
                if bare in live_peers and now - ts <= WINDOW_SEC:
                    _note_evidence(identity, ip, now)


def active_conns() -> dict[str, dict[str, int]]:
    """username -> {ip: 1} for Xray-side devices.

    The access log gives one entry per client IP, not per tunnel, so Xray
    contributes a floor of one connection per IP. SSH adds the real per-socket
    counts in the heartbeat.
    """
    return {name: {ip: 1 for ip in ips} for name, ips in active_ips().items()}


def set_fleet_bans(bans: dict, minutes: float | None = None,
                   safe_ips=None) -> None:
    """Panel verdict: these IPs are over the ACCOUNT's combined limit.

    `minutes` is the configured ban duration and `safe_ips` the panel's
    never-ban allowlist (admin panel/SSH addresses, node hosts).
    """
    table: dict[str, set[str]] = {}
    for name, ips in (bans or {}).items():
        n = str(name).strip()
        if not n:
            continue
        table[n] = {str(ip).strip() for ip in (ips or []) if str(ip).strip()}
    with _lock:
        _fleet_bans.clear()
        _fleet_bans.update(table)
        _fleet_at[0] = time.time()
        if minutes is not None:
            try:
                # 0 = "kill only" mode: sessions are dropped, the address is
                # never firewalled. Anything else is clamped to a sane window.
                m = float(minutes)
                _ban_minutes[0] = 0.0 if m <= 0 else max(1.0, min(1440.0, m))
            except (TypeError, ValueError):
                pass
        if _ban_minutes[0] <= 0 and (_ban_until or _blocked):
            _ban_until.clear()
            for addr, owner in list(_blocked.items()):
                _unblock_ip(addr, owner)
            _save_bans()
        if safe_ips is not None:
            _safe_ips.clear()
            _safe_ips.update(str(ip).strip() for ip in safe_ips if str(ip).strip())
    if safe_ips is not None:
        lift_protected_bans()


def lift_protected_bans() -> int:
    """Remove every device ban held on an address that is now protected.

    The panel shares port 443 with the VPN listeners, so a DROP on the
    admin's own address (same Wi-Fi/NAT as a test device) also cut the open
    panel tab off with ERR_CONNECTION_RESET. The never-ban list only stopped
    NEW bans; an address added to it afterwards stayed blocked for the whole
    ban window. Called whenever the panel ships a fresh never-ban list.
    """
    lifted = 0
    with _lock:
        for (owner, ip) in list(_ban_until):
            if _is_protected(ip):
                _ban_until.pop((owner, ip), None)
                lifted += 1
        on_box = _panel_on_box()
        for ip, owner in list(_blocked.items()):
            if on_box or _is_protected(ip):
                _unblock_ip(ip, owner)
        if lifted:
            _save_bans()
    if lifted:
        _emit("iplimit.unbanned", reason="protected admin address", count=lifted)
    return lifted


def _save_bans() -> None:
    """Atomically persist timed bans so an agent restart cannot orphan DROP rules."""
    try:
        BAN_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        payload = [{"owner": owner, "ip": ip, "until": until}
                   for (owner, ip), until in _ban_until.items()]
        tmp = BAN_STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        os.replace(tmp, BAN_STATE_FILE)
    except Exception as e:
        print("[warn] limits: could not persist bans: %s" % e, flush=True)


def _restore_bans() -> None:
    """Reconcile our chain with durable state, dropping stale/orphaned rules."""
    now = time.time()
    restored: dict[tuple[str, str], float] = {}
    try:
        raw = json.loads(BAN_STATE_FILE.read_text(encoding="utf-8"))
        for row in raw if isinstance(raw, list) else []:
            owner, ip, until = str(row.get("owner") or ""), str(row.get("ip") or ""), float(row.get("until") or 0)
            if owner and ip and until > now and not _panel_on_box() and not _is_protected(ip):
                restored[(owner, ip)] = until
    except FileNotFoundError:
        pass
    except Exception as e:
        print("[warn] limits: could not restore bans: %s" % e, flush=True)
    _ban_until.clear()
    _ban_until.update(restored)
    if _ensure_chain():
        # The chain is owned solely by this service. Clearing it removes old
        # source-only rules (which could lock out SSH) and any rule whose
        # memory owner vanished during a restart before rebuilding valid bans.
        _sh(["iptables", "-F", CHAIN])
        _blocked.clear()
        for (owner, ip) in _ban_until:
            _block_ip(ip, owner)
    _save_bans()


def _local_ssh_peers() -> set[str]:
    """Remote IPs with a live SSH session to THIS node (cached 30 s)."""
    now = time.time()
    if now - float(_ssh_peers_cache["at"]) < 30.0:
        return _ssh_peers_cache["ips"]
    ips: set[str] = set()
    if shutil.which("ss"):
        for line in _sh_out(["ss", "-tnH", "state", "established",
                             "( sport = :22 )"]).splitlines():
            tokens = [t for t in line.split() if ":" in t]
            if len(tokens) < 2:
                continue
            host = tokens[-1].rsplit(":", 1)[0].strip("[]")
            if host.startswith("::ffff:"):
                host = host[7:]
            if host and not host.startswith("127.") and host != "::1":
                ips.add(host)
    _ssh_peers_cache["at"] = now
    _ssh_peers_cache["ips"] = ips
    return ips


_PANEL_MARKERS = (
    "/etc/nginx/sites-enabled/autoscript-panel.conf",
    "/etc/systemd/system/autoscript-agent.service",
)


def _panel_on_box() -> bool:
    """True when the admin panel is served from this same server.

    The panel shares port 443 with the VPN listeners, so any firewall DROP
    here also cuts the admin's browser off. Admins browsing through the VPN
    are seen from the node's address, so their real address never reaches
    the never-ban list; only session-level enforcement is safe on this box.
    """
    if os.environ.get("GRVPN_PANEL_ON_BOX", "").strip() in ("1", "true", "yes"):
        return True
    return any(os.path.exists(m) for m in _PANEL_MARKERS)


def _is_protected(ip: str) -> bool:
    """True when this address must be recorded but never blocked."""
    bare = ip[7:] if ip.startswith("::ffff:") else ip
    if not bare or bare.startswith("127.") or bare in ("::1", "0.0.0.0"):
        return True
    return bare in _safe_ips or bare in _local_ssh_peers()


def _ip_owners(ip: str, now: float | None = None) -> set[str]:
    """Account identities currently seen from this address on THIS node."""
    now = time.time() if now is None else now
    owners: set[str] = set()
    for identity, ips in _seen.items():
        ts = ips.get(ip)
        if ts is not None and now - ts <= WINDOW_SEC:
            owners.add(identity)
    return owners


def _banned_here(ip: str) -> set[str]:
    """Identities that currently hold a ban on this address."""
    return {name for (name, banned_ip) in _ban_until if banned_ip == ip}


def _enforce_device_ban(name: str, ip: str, scope: str) -> None:
    """Record the violation, kill THIS account's sessions from `ip`, and block
    the address for this account only.

    The block is per (account, ip). A kernel DROP is fleet-wide, so it is only
    installed when this account is the sole user of the address; when another
    account is also connected from it we kill this account's sessions and leave
    the firewall alone, because dropping the address would disconnect the other
    account too -- that was the bug where one account's strike locked unrelated
    users out.

    Admin/SSH addresses are only recorded -- dropping them would cut the
    operator's own access to the box.
    """
    if _is_protected(ip):
        _emit("iplimit.skipped", username=name, ip=ip, scope=scope,
              reason="protected admin address (recorded, not banned)")
        return
    if _ban_minutes[0] <= 0 or _panel_on_box():
        # "Kill connections only": drop this account's sessions from the
        # address and leave the firewall and the ban table untouched, so the
        # very next connection attempt from it is allowed again.
        _unblock_ip(ip, name)
        _kill_ssh(name, ip)
        _emit("iplimit.killed", username=name, ip=ip, scope=scope,
              reason="kill-only mode (sessions dropped, IP not banned)")
        return
    key = (name, ip)
    until = time.time() + _ban_minutes[0] * 60.0
    first = key not in _ban_until
    _ban_until[key] = max(_ban_until.get(key, 0.0), until)
    _save_bans()
    others = _ip_owners(ip) - {name}
    if others:
        # Shared address: session-level enforcement only.
        _unblock_ip(ip, name)
        if first:
            _emit("iplimit.session-only", username=name, ip=ip, scope=scope,
                  reason="address shared with another account (sessions killed, IP not firewalled)",
                  minutes=int(_ban_minutes[0]))
    else:
        _block_ip(ip, name)
        if first:
            _emit("iplimit.banned", username=name, ip=ip, scope=scope,
                  minutes=int(_ban_minutes[0]))
    _kill_ssh(name, ip)


def _release_expired_bans(now: float) -> None:
    for (name, ip), until in list(_ban_until.items()):
        if now >= until:
            _ban_until.pop((name, ip), None)
            _unblock_ip(ip, name)
            _save_bans()


def clear_bans_for(name: str, ip: str | None = None) -> int:
    """Admin action: drop this account's device bans (optionally one address)."""
    # Panel actions identify an account by its display username, while the
    # node stores device state by stable accountId. Accept either form.
    name = _username_to_account.get(name, name)
    removed = 0
    with _lock:
        for (owner, banned_ip) in list(_ban_until):
            if owner != name or (ip is not None and banned_ip != ip):
                continue
            _ban_until.pop((owner, banned_ip), None)
            _unblock_ip(banned_ip, owner)
            removed += 1
        if removed:
            _save_bans()
    return removed


def ban_state() -> list[dict]:
    """Live device bans on this node, for the panel's admin view."""
    now = time.time()
    return [
        {"user": name, "ip": ip, "until": until,
         "remainingSec": max(0, int(until - now))}
        for (name, ip), until in sorted(_ban_until.items())
    ]


def _unshape(ip: str) -> None:
    """Remove any old throttle for an IP when an admin clears speed limits.

    Unlimited users must never remain in a shaped HTB class. Releasing the
    classid moves the IP back to the catch-all class, preserving the root qdisc
    for other limited users without throttling this client.
    """
    if ip in _ip_class or ip in _shaped:
        _release_classid(ip)
        # Last upload cap gone -> drop the ingress mirror so inbound traffic
        # stops being serialised through the IFB device.
        dev = _wan_dev()
        if dev:
            _drop_ingress_if_unused(dev)



def _sh(cmd: list[str]) -> int:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=15).returncode
    except Exception:
        return 1


def _sh_out(cmd: list[str]) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=15).stdout
    except Exception:
        return ""


# ── event hook ───────────────────────────────────────────────────────────
# heartbeat.py assigns `limits.on_event = push_event` at startup so shaping
# problems reach the panel's alert feed instead of being invisible. Kept as a
# module attribute to avoid an import cycle.
on_event = None
# username -> last time we complained about an unshapeable cap (throttled).
_shape_warned: dict[str, float] = {}
WARN_EVERY = 3600.0


def _emit(kind: str, **fields) -> None:
    cb = on_event
    if cb is None:
        return
    try:
        cb(kind, **fields)
    except Exception:
        pass


def _wan_peers() -> set[str]:
    """Remote IPs currently established against this node's own sockets.

    A `tc` filter can only match an address that really appears on the wire. On
    a CDN-fronted node the address Xray logs for a user is the browser's IP,
    which never touches this box — so the shaping classes matched nothing and
    the configured Mbps cap silently did nothing at all. Comparing the user's
    IP against the live peer list tells us whether the cap is enforceable here,
    so we can shape when it is and raise an event when it is not.
    """
    if not shutil.which("ss"):
        return set()
    out = _sh_out(["ss", "-tnH", "state", "established"])
    peers: set[str] = set()
    for line in out.splitlines():
        tokens = [t for t in line.split() if ":" in t]
        if len(tokens) < 2:
            continue
        raw = tokens[-1]
        host = raw.rsplit(":", 1)[0].strip("[]")
        if host.startswith("::ffff:"):
            host = host[7:]
        if host and host not in ("127.0.0.1", "::1", "*"):
            peers.add(host)
    return peers



# ── iptables plumbing ────────────────────────────────────────────────────

def _ensure_chain() -> bool:
    if not shutil.which("iptables"):
        return False
    if _sh(["iptables", "-n", "-L", CHAIN]) != 0:
        _sh(["iptables", "-N", CHAIN])
    # Hook once.
    if _sh(["iptables", "-C", "INPUT", "-j", CHAIN]) != 0:
        _sh(["iptables", "-I", "INPUT", "1", "-j", CHAIN])
    # This guard precedes every historical and current ban rule.  It protects
    # the real sshd even on an upgrading node that still has an old bare
    # source-IP DROP in this chain before restore/reconciliation runs.
    ssh_guard = ["-p", "tcp", "--dport", "22", "-j", "RETURN"]
    if _sh(["iptables", "-C", CHAIN, *ssh_guard]) != 0:
        _sh(["iptables", "-I", CHAIN, "1", *ssh_guard])
    # ACCOUNTING MUST STAY ABOVE THIS DROP CHAIN.
    #
    # The wire accounting chains are hooked at the top of INPUT too. Inserting
    # this block chain at position 1 put it in FRONT of them, so while an IP was
    # blocked the kernel counters saw nothing at all for that account — and the
    # per-user reconciliation, which credits Xray bytes only as fast as wire
    # bytes appear, had no allowance to hand out. That is why a single IP-limit
    # strike froze the account's usage for the whole strike window. Re-hooking
    # the accounting chains after ours puts them back on top (each -I goes to
    # position 1), so blocked packets are still counted before being dropped.
    try:
        from . import wireacct

        wireacct.ensure()
        wireacct.raise_hooks()
    except Exception:
        pass
    return True


def _block_ip(ip: str, owner: str) -> None:
    """DROP an address only on dedicated VPN listener ports for ONE account.

    `owner` is recorded so the rule can only ever be removed by the account
    that installed it, and so a shared address is never dropped for everyone.
    """
    if not _ensure_chain():
        return
    if _blocked.get(ip) == owner:
        return
    # Never emit a bare source-IP DROP here.  That would match SSH, the panel,
    # and every other host service before they can protect themselves.
    for proto, ports in (("tcp", VPN_BAN_TCP_PORTS), ("tcp", DIRECT_VPN_BAN_TCP_PORTS),
                         ("udp", VPN_BAN_UDP_PORTS)):
        rule = ["-s", ip, "-p", proto, "-m", "multiport", "--dports",
                ",".join(str(port) for port in ports), "-j", "DROP"]
        if _sh(["iptables", "-C", CHAIN, *rule]) != 0:
            _sh(["iptables", "-A", CHAIN, *rule])
    _blocked[ip] = owner


def _unblock_ip(ip: str, owner: str | None = None) -> None:
    """Remove the DROP for this address.

    With `owner` given, only the account that installed the rule may remove it,
    and only when no other account still holds a ban on the same address.
    """
    holder = _blocked.get(ip)
    if holder is None:
        return
    if owner is not None and holder != owner:
        return
    if _banned_here(ip) - ({owner} if owner else set()):
        return
    for proto, ports in (("tcp", VPN_BAN_TCP_PORTS), ("tcp", DIRECT_VPN_BAN_TCP_PORTS),
                         ("udp", VPN_BAN_UDP_PORTS)):
        rule = ["-s", ip, "-p", proto, "-m", "multiport", "--dports",
                ",".join(str(port) for port in ports), "-j", "DROP"]
        while _sh(["iptables", "-D", CHAIN, *rule]) == 0:
            pass
    _blocked.pop(ip, None)


# ── tc shaping ───────────────────────────────────────────────────────────

def _wan_dev() -> str:
    try:
        out = subprocess.run(["ip", "route", "get", "1.1.1.1"], capture_output=True, text=True, timeout=5).stdout
        m = re.search(r"\bdev\s+(\S+)", out)
        return m.group(1) if m else ""
    except Exception:
        return ""


def _classid_eq(shown: str, ours: str) -> bool:
    """tc PRINTS classids in hex ("default 0x9999") but ACCEPTS them as the
    literal hex digits we pass ("default 9999"). Comparing the strings marked
    our own root as foreign on every node, so limits silently refused to
    rebuild. Compare the parsed hex values instead.
    """
    def val(s: str) -> int | None:
        s = s.strip().lower()
        try:
            return int(s[2:] if s.startswith("0x") else s, 16)
        except ValueError:
            return None
    a, b = val(shown), val(ours)
    return a is not None and a == b


def _qdisc_is_ours(qdisc_line: str, default: str = OUR_DEFAULT) -> bool:
    """Identify only the HTB root and signature reserved by this agent."""
    if "htb 1:" not in qdisc_line or " root " not in qdisc_line:
        return False
    m_def = re.search(r"\bdefault\s+([0-9a-fx]+)", qdisc_line)
    m_r2q = re.search(r"\br2q\s+(\d+)", qdisc_line)
    return bool(m_def and m_r2q and
                _classid_eq(m_def.group(1), default) and m_r2q.group(1) == OUR_R2Q)


def _root_is_ours(dev: str) -> bool:
    out = _sh_out(["tc", "qdisc", "show", "dev", dev])
    return any(_qdisc_is_ours(line) or _qdisc_is_ours(line, PREVIOUS_DEFAULT)
               for line in out.splitlines())


def _delete_root_if_ours(dev: str) -> None:
    if dev and _root_is_ours(dev):
        _sh(["tc", "qdisc", "del", "dev", dev, "root"])


def _delete_ingress(dev: str) -> None:
    if dev and "ingress" in _sh_out(["tc", "qdisc", "show", "dev", dev]):
        _sh(["tc", "qdisc", "del", "dev", dev, "ingress"])


def _cleanup_shaping_if_idle(limits: dict[str, dict]) -> None:
    """Remove our HTB/IFB shaper when every active account is unlimited.

    Unlimited speed must mean the kernel data plane is left alone. Earlier
    versions kept our catch-all HTB root in place after the last limited user
    was cleared, so an "unlimited" account could still inherit qdisc overhead
    from old limits. Only delete trees that carry our signature; foreign qdiscs
    are deliberately untouched.
    """
    if any(int(v.get("up") or 0) > 0 or int(v.get("dn") or 0) > 0 for v in limits.values()):
        return
    if _shaped:
        return
    dev = _wan_dev()
    if not dev:
        return
    _delete_ingress(dev)
    _delete_root_if_ours(dev)
    _delete_root_if_ours(IFB)
    if shutil.which("ip") and _sh(["ip", "link", "show", IFB]) == 0:
        _sh(["ip", "link", "set", IFB, "down"])


def _ensure_htb(dev: str) -> bool:
    """Install the current class layout, replacing only our previous layout."""
    out = _sh_out(["tc", "qdisc", "show", "dev", dev])
    root = next((line for line in out.splitlines() if "qdisc htb " in line and " root " in line), "")
    if root and _qdisc_is_ours(root):
        return True
    if root:
        if not _qdisc_is_ours(root, PREVIOUS_DEFAULT):
            if not _foreign_qdisc[0]:
                print(f"[warn] limits: foreign HTB root on {dev}; keeping it intact", flush=True)
            _foreign_qdisc[0] = True
            return False
        # Decimal class IDs were read as hex by tc. Remove old owned classes
        # before writing the corrected layout so no old filter can win.
        if _sh(["tc", "qdisc", "del", "dev", dev, "root"]):
            return False
        _shaped.clear()
        _mark_refreshed.clear()

    if _sh(["tc", "qdisc", "replace", "dev", dev, "root", "handle", "1:", "htb",
            "default", OUR_DEFAULT, "r2q", OUR_R2Q]):
        return False
    if _sh(["tc", "class", "replace", "dev", dev, "parent", "1:", "classid",
            "1:%x" % OUR_CATCHALL, "htb", "rate", "10gbit", "ceil", "10gbit",
            "burst", "1m", "cburst", "1m", "quantum", "60000"]):
        # Do not leave an incomplete tree for the next tick to accept.
        _sh(["tc", "qdisc", "del", "dev", dev, "root"])
        return False
    _leaf(dev, OUR_CATCHALL)
    return True


def _tc_root(dev: str, need_ingress: bool = False) -> bool:
    """Install both shaping paths and refuse to cache an incomplete setup."""
    if not _ensure_htb(dev):
        return False
    if not need_ingress:
        _drop_ingress_if_unused(dev)
        return True

    _sh(["modprobe", "ifb"])
    if _sh(["ip", "link", "show", IFB]) and _sh(["ip", "link", "add", IFB, "type", "ifb"]):
        return False
    _sh(["ip", "link", "set", IFB, "txqueuelen", "10000"])
    if _sh(["ip", "link", "set", IFB, "up"]) or not _ensure_htb(IFB):
        return False
    if "ingress" not in _sh_out(["tc", "qdisc", "show", "dev", dev]):
        if _sh(["tc", "qdisc", "add", "dev", dev, "handle", "ffff:", "ingress"]):
            return False
    filters = _sh_out(["tc", "filter", "show", "dev", dev, "parent", "ffff:"])
    if "connmark" not in filters or IFB not in filters:
        # Restore the connection mark before redirecting both IP families.
        if _sh(["tc", "filter", "add", "dev", dev, "parent", "ffff:", "protocol", "all",
                "u32", "match", "u32", "0", "0", "action", "connmark",
                "action", "mirred", "egress", "redirect", "dev", IFB]):
            return False
    _foreign_qdisc[0] = False
    return True


def _drop_ingress_if_unused(dev: str) -> None:
    """Remove the ingress→IFB mirror while nothing needs the inbound path.

    Mark-based shaping puts the customer's Xray DOWNLOAD on the IFB device, so
    the mirror is required as soon as ANY cap exists — not only upload caps as
    in the legacy per-IP path.
    """
    if _mark_shaped:
        return
    if any(int(entry[1] or 0) > 0 for entry in _shaped.values()):
        return

    if "ingress" not in _sh_out(["tc", "qdisc", "show", "dev", dev]):
        return
    _delete_ingress(dev)
    _delete_root_if_ours(IFB)
    if shutil.which("ip") and _sh(["ip", "link", "show", IFB]) == 0:
        _sh(["ip", "link", "set", IFB, "down"])




def _htb_quantum(kbps: int) -> int:
    """HTB quantum large enough for VPN goodput, capped to avoid latency spikes."""
    return max(1514, min(60000, int(kbps * 1000 / 8 / 100)))


def _burst_bytes(kbps: int) -> int:
    """HTB burst sized so a flow reaches the plan rate immediately.

    A small burst (32 KiB, or even ~20 ms of rate) means a new flow only gets
    a trickle of tokens per timer tick, so throughput *climbs* toward the plan
    over tens of seconds instead of snapping to it. Handing out ~SHAPE_BURST_SEC
    of tokens up front lets the very first round trips run at full ceiling, and
    HTB refills at `rate` afterwards so the line then sits flat.
    """
    return max(_BURST_FLOOR, int(kbps * 1000 / 8 * BURST_SEC))


def _leaf(dev: str, key: int, kbps: int = 0) -> None:
    """fq_codel under each class: keeps latency low without dropping goodput.

    Aggressive AQM is the other reason speed ramps slowly: codel starts
    dropping/marking while TCP is still in slow start, TCP backs off, and the
    user watches the number creep up. A relaxed target/interval plus a deep
    queue lets the flow reach the shaped rate on the first try and then hold
    it, while codel still trims standing bufferbloat.
    """
    cmd = ["tc", "qdisc", "replace", "dev", dev, "parent", "1:%x" % key,
           "handle", "%x:" % key, "fq_codel",
           "target", CODEL_TARGET, "interval", CODEL_INTERVAL, "ecn"]
    if kbps > 0:
        # ~1 s of queue, floor 1024 packets: enough to absorb a full slow-start
        # overshoot without a single drop.
        limit = max(1024, min(40000, int(kbps * 1000 / 8 * QUEUE_SEC / 1500)))
        cmd += ["limit", "%d" % limit]
    _sh(cmd)



def _shape(ip: str, up_kbps: int, dn_kbps: int) -> bool:
    """Apply the cap to one client IP. Returns True when tc really holds it."""
    if not shutil.which("tc") or (up_kbps <= 0 and dn_kbps <= 0):
        _unshape(ip)
        return False
    key = _allocate_classid(ip)
    if not key:
        return False
    # Bug 1: only skip when the classid AND both rate values are unchanged
    # from what we last applied. A rate change on an already-shaped IP now
    # re-runs `tc class replace` (which is idempotent) so upgrades and
    # downgrades take effect on the very next tick instead of at agent
    # restart.
    if _shaped.get(ip) == (key, up_kbps, dn_kbps):
        return True
    dev = _wan_dev()
    if not dev:
        return False
    if not _tc_root(dev, need_ingress=up_kbps > 0):
        # Bug 3: foreign qdisc detected. Do NOT install anything over the
        # top of it; leave the data plane alone until the operator cleans up.
        _emit("speed.shape.failed", ip=ip, reason="foreign qdisc on %s" % dev)
        return False
    ok = True
    # Downlink for the client = egress on the WAN device toward the client IP.
    # Keep both rate and ceil at the configured admin limit: burst/queue sizing
    # stabilizes xHTTP speed without allowing traffic above the package cap.
    if dn_kbps > 0:
        rate_kbps = max(1, dn_kbps)
        ceil_kbps = rate_kbps
        burst = _burst_bytes(rate_kbps)
        rc = _sh(["tc", "class", "replace", "dev", dev, "parent", "1:", "classid", "1:%x" % key,
                  "htb", "rate", "%dkbit" % rate_kbps, "ceil", "%dkbit" % ceil_kbps,
                  "burst", "%d" % burst, "cburst", "%d" % burst, "quantum", "%d" % _htb_quantum(rate_kbps)])
        _leaf(dev, key, rate_kbps)
        rf = _sh(["tc", "filter", "replace", "dev", dev, "protocol", "ip", "parent", "1:", "prio", "1",
                  "u32", "match", "ip", "dst", "%s/32" % ip, "flowid", "1:%x" % key])
        ok = ok and rc == 0 and rf == 0
    # Uplink from the client = ingress, mirrored onto the IFB device.  IFB can
    # only drop when over limit, so keep the exact cap but use a larger burst
    # bucket to absorb xHTTP packet-up/stream-up request bursts smoothly.
    if up_kbps > 0:
        rate_kbps = max(1, up_kbps)
        ceil_kbps = rate_kbps
        burst = max(_burst_bytes(rate_kbps), int(rate_kbps * 1000 / 8 * UP_BURST_SEC))
        rc = _sh(["tc", "class", "replace", "dev", IFB, "parent", "1:", "classid", "1:%x" % key,
                  "htb", "rate", "%dkbit" % rate_kbps, "ceil", "%dkbit" % ceil_kbps,
                  "burst", "%d" % burst, "cburst", "%d" % burst, "quantum", "%d" % _htb_quantum(rate_kbps)])
        _leaf(IFB, key, rate_kbps)
        rf = _sh(["tc", "filter", "replace", "dev", IFB, "protocol", "ip", "parent", "1:", "prio", "1",
                  "u32", "match", "ip", "src", "%s/32" % ip, "flowid", "1:%x" % key])
        ok = ok and rc == 0 and rf == 0

    if not ok:
        # Never cache a failed apply: doing so meant one transient `tc`
        # rejection left that client unshaped for the lifetime of the agent.
        _shaped.pop(ip, None)
        _emit("speed.shape.failed", ip=ip, reason="tc rejected the class/filter")
        return False
    _shaped[ip] = (key, up_kbps, dn_kbps)
    return True


# ── mark-based shaping (primary path) ────────────────────────────────────

def _class(dev: str, cid: int, kbps: int, up: bool = False) -> bool:
    """Create/replace one HTB leaf at exactly `kbps`, with a matching fq_codel."""
    rate = max(1, int(kbps))
    burst = _burst_bytes(rate)
    if up:
        burst = max(burst, int(rate * 1000 / 8 * UP_BURST_SEC))
    rc = _sh(["tc", "class", "replace", "dev", dev, "parent", "1:", "classid", "1:%x" % cid,
              "htb", "rate", "%dkbit" % rate, "ceil", "%dkbit" % rate,
              "burst", "%d" % burst, "cburst", "%d" % burst,
              "quantum", "%d" % _htb_quantum(rate)])
    _leaf(dev, cid, rate)
    return rc == 0


def _fw_filter(dev: str, mark: int, cid: int) -> bool:
    """Classify by firewall mark — address-independent and dual-stack."""
    return _sh(["tc", "filter", "replace", "dev", dev, "protocol", "all",
                "parent", "1:", "prio", FW_PRIO,
                "handle", "%s/%s" % (hex(mark), hex(marks.MASK)), "fw",
                "flowid", "1:%x" % cid]) == 0


def _shape_marked(name: str, up_kbps: int, dn_kbps: int) -> bool:
    """Apply an account's cap by identity instead of by client address.

    The customer's two directions land on different devices depending on which
    plane carried them (see services/marks.py for the table):

      WAN egress  : xray mark -> upload class,   ssh mark -> download class
      IFB (ingress): xray mark -> download class, ssh mark -> upload class

    Because the mark follows the account and not an address, the cap holds for
    CDN-fronted clients, NAT, IPv6, and from the very first packet.

    ACCOUNT SEMANTICS: an admin speed limit is the ceiling for the ACCOUNT, not
    an allowance handed out again to every device. The class is identity-wide
    (one mark per account) and is therefore sized at exactly the configured
    limit; the account's simultaneous connections share it. Sizing it
    `limit x devices` (what this used to do) is why a 5 Mbps account read as
    10/15 Mbps as soon as it opened a second connection.
    """
    if not shutil.which("tc"):
        return False
    if up_kbps <= 0 and dn_kbps <= 0:
        _unshape_marked(name)
        return False
    up_total = max(0, int(up_kbps))
    dn_total = max(0, int(dn_kbps))
    previous = _mark_shaped.get(name)
    if (previous == (up_total, dn_total)
            and time.monotonic() - _mark_refreshed.get(name, 0.0) < MARK_REFRESH_SEC):
        return True
    slot = marks.slot_for(name)
    if not slot:
        return False
    dev = _wan_dev()
    if not dev:
        return False
    # Both directions ride the IFB device on one plane or the other, so the
    # ingress mirror is needed whenever any cap exists.
    if not _tc_root(dev, need_ingress=True):
        _emit("speed.shape.failed", username=name, reason="foreign qdisc on %s" % dev)
        return False
    cid_dn, cid_up = _mark_cids(slot)
    if cid_dn > 0xFFFE or cid_up > 0xFFFE:
        _emit("speed.shape.failed", username=name, reason="mark class-id range exhausted")
        return False
    m_xray = marks.mark_for(name, marks.PLANE_XRAY)
    m_ssh = marks.mark_for(name, marks.PLANE_SSH)
    if not m_xray or not m_ssh:
        return False

    ok = True
    # Download: what the node sends to an SSH client (WAN egress) and what the
    # internet sends back for an Xray user (IFB).
    if dn_total > 0:
        ok = _class(dev, cid_dn, dn_total) and ok
        ok = _class(IFB, cid_dn, dn_total) and ok
        ok = _fw_filter(dev, m_ssh, cid_dn) and ok
        ok = _fw_filter(IFB, m_xray, cid_dn) and ok
    # Upload: what an Xray user pushes to the internet (WAN egress) and what an
    # SSH client pushes into the node (IFB).
    if up_total > 0:
        ok = _class(dev, cid_up, up_total, up=True) and ok
        ok = _class(IFB, cid_up, up_total, up=True) and ok
        ok = _fw_filter(dev, m_xray, cid_up) and ok
        ok = _fw_filter(IFB, m_ssh, cid_up) and ok

    if not ok:
        _mark_refreshed.pop(name, None)
        _emit("speed.shape.failed", username=name,
              reason="tc rejected the mark class/filter")
        return False
    if previous:
        if previous[0] and not up_total:
            _delete_mark_direction(dev, cid_up, m_xray, m_ssh)
        if previous[1] and not dn_total:
            _delete_mark_direction(dev, cid_dn, m_ssh, m_xray)
    _mark_shaped[name] = (up_total, dn_total)
    _mark_refreshed[name] = time.monotonic()
    return True



def _delete_mark_direction(dev: str, cid: int, wan_mark: int, ifb_mark: int) -> None:
    for interface, mark in ((dev, wan_mark), (IFB, ifb_mark)):
        if interface:
            handle = "%s/%s" % (hex(mark), hex(marks.MASK))
            _sh(["tc", "filter", "del", "dev", interface, "protocol", "all",
                 "parent", "1:", "prio", FW_PRIO, "handle", handle, "fw"])
            _sh(["tc", "class", "del", "dev", interface, "classid", "1:%x" % cid])


def _unshape_marked(name: str) -> None:
    """Drop an account's mark classes when its cap is cleared."""
    if name not in _mark_shaped:
        return
    _mark_shaped.pop(name, None)
    _mark_refreshed.pop(name, None)
    slot = marks.slot_for(name)
    if not slot or not shutil.which("tc"):
        return
    cid_dn, cid_up = _mark_cids(slot)
    dev = _wan_dev()
    xray_mark = marks.mark_for(name, marks.PLANE_XRAY)
    ssh_mark = marks.mark_for(name, marks.PLANE_SSH)
    if xray_mark and ssh_mark:
        _delete_mark_direction(dev, cid_up, xray_mark, ssh_mark)
        _delete_mark_direction(dev, cid_dn, ssh_mark, xray_mark)
    if dev:
        _drop_ingress_if_unused(dev)








# ── access-log tailing ───────────────────────────────────────────────────

_LINE = re.compile(r"from (?:tcp:|udp:)?\[?([0-9a-fA-F:.]+)\]?:\d+.*email:\s*(\S+)")


def _tail_access(state: dict) -> list[tuple[str, str]]:
    """Return (ip, email) pairs appended since the last call."""
    out: list[tuple[str, str]] = []
    try:
        if not ACCESS_LOG.is_file():
            return out
        size = ACCESS_LOG.stat().st_size
        pos = state.get("pos", 0)
        if size < pos:      # rotated
            pos = 0
        with ACCESS_LOG.open("r", errors="ignore") as fh:
            fh.seek(pos)
            chunk = fh.read(2_000_000)
            state["pos"] = fh.tell()
        for line in chunk.splitlines():
            m = _LINE.search(line)
            if m:
                out.append((m.group(1), m.group(2)))
    except Exception:
        pass
    return out


def _ssh_sessions() -> list[tuple[str, str]]:
    """(ip, accountId) for live SSH tunnels.

    Panel SSH accounts are tunnel-only: they never allocate a terminal, so
    `who`/utmp is empty for them and IP-limit + speed shaping used to ignore
    SSH entirely. Read the live sshd sockets instead (`who` stays as a fallback
    for real terminal logins).
    """
    pairs: list[tuple[str, str]] = []
    try:
        from . import sshsess
        for r in sshsess.sample():
            ip = str(r.get("ip") or "")
            user = str(r.get("user") or "")
            if ip and user:
                pairs.append((ip, _username_to_account.get(user, user)))
    except Exception:
        pass
    try:
        out = subprocess.run(["who"], capture_output=True, text=True, timeout=8).stdout
        from . import sshsess
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[-1].startswith("("):
                ip = parts[-1].strip("()")
                os_user = parts[0]
                # Map OS login -> panel username -> accountId
                panel_user = sshsess.panel_of(os_user) if hasattr(sshsess, "panel_of") else os_user
                pairs.append((ip, _username_to_account.get(panel_user, panel_user)))
    except Exception:
        pass
    return pairs


def _kill_ssh(user: str, ip: str) -> None:
    """Drop this user's SSH tunnels from `ip` (pattern-matching pkill missed
    them: the tunnel process title carries the LINUX login, not the panel name).
    """
    try:
        from . import sshsess
        sshsess.kill(user, ip)
    except Exception:
        pass


# ── main loop ────────────────────────────────────────────────────────────

def _wireguard_routed_accounts(state: dict) -> set[str]:
    try:
        stamp = xray_config.CFG.stat().st_mtime_ns
        cached = state.get("wireguard_routes")
        if cached and cached[0] == stamp:
            return cached[1]
        config = json.loads(xray_config.CFG.read_text(encoding="utf-8"))
        tags = {outbound["tag"] for outbound in config.get("outbounds", []) if outbound.get("protocol") == "wireguard"}
        accounts = {str(account) for rule in config.get("routing", {}).get("rules", [])
                    if rule.get("outboundTag") in tags for account in (rule.get("user") or [])}
        state["wireguard_routes"] = (stamp, accounts)
        return accounts
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        return set()


def _tick(state: dict) -> None:
    now = time.time()
    events = _tail_access(state) + _ssh_sessions()
    with _lock:
        limits = dict(_limits)

    # Presence is reported for EVERY user we observe, not only users the panel
    # pushed limits for. Filtering on `_limits` here is what made the panel's
    # "Connected IPs" card empty for accounts with no speed/IP caps (or right
    # after a restart, before the first limits push lands) even though their
    # traffic counters were moving.
    for ip, email in events:
        name = email.split("@")[0] if "@" in email else email
        if not name:
            continue
        # Normalize to accountId (identity)
        identity = _username_to_account.get(name, name)
        with _lock:
            _note_evidence(identity, ip, now)

    try:
        live_peers = _wan_peers()
    except Exception:
        live_peers = set()
    _live_peers[0], _live_peers[1] = now, set(live_peers)
    _refresh_from_sockets(now, live_peers)
    wireguard_routed = _wireguard_routed_accounts(state)
    wireguard_peers: dict[str, set[str]] = {}
    if wireguard_routed:
        with _lock:
            for identity, ips in _seen.items():
                for ip, last_seen in ips.items():
                    wire_ip = ip.removeprefix("::ffff:")
                    if ":" not in wire_ip and wire_ip in live_peers and now - last_seen <= WINDOW_SEC:
                        wireguard_peers.setdefault(wire_ip, set()).add(identity)

    # ── primary enforcement: shape by identity, not by address ──────────
    #
    # This runs for every capped account on the node whether or not we have
    # seen a packet from it yet, so the cap is already in the kernel when the
    # client's first connection lands (previously the first seconds of a
    # session — i.e. most of a speed test — ran completely unshaped).
    #
    # The admin limit belongs to the ACCOUNT: the identity-wide class is sized
    # at exactly the limit and every simultaneous connection of that account
    # shares it. Per-IP u32 classes below are only used when the mark class is
    # unavailable, and are then sized limit / (active IPs) so the account still
    # cannot exceed its ceiling by opening more connections.
    marked: set[str] = set()
    if _marks_ok[0] or _sync_marks():
        for name, lim in limits.items():
            if name not in wireguard_routed and (lim.get("up") or lim.get("dn")):
                if _shape_marked(name, int(lim["up"]), int(lim["dn"])):
                    marked.add(name)
            else:
                _unshape_marked(name)
    for name in list(_mark_shaped):
        if name not in limits:
            _unshape_marked(name)

    # One `ss` sample per tick, shared by every capped user below. Needed for
    # every capped account now: even mark-shaped accounts get a per-IP class
    # for each on-path address.
    peers = live_peers if any(
        (l.get("up") or l.get("dn")) for l in limits.values()
    ) else set()



    # Reverse lookup for fleet bans (which are keyed by username)
    account_to_username = {v: k for k, v in _username_to_account.items()}

    # Timed device bans expire on their own — a multi-login block lasts only
    # the configured window (default 10 min), never forever.
    _release_expired_bans(now)

    for name, ips in list(_seen.items()):

        for ip, ts in list(ips.items()):
            if now - ts > WINDOW_SEC:
                ips.pop(ip, None)
                (_evidence.get(name) or {}).pop(ip, None)
                if (name, ip) not in _ban_until:
                    _unblock_ip(ip, name)
                # Bug 2: reclaim the classid so the pool doesn't grow
                # unbounded over the node's uptime.
                _release_classid(ip)
        lim = limits.get(name)
        if not lim:
            # Unlimited user: never shaped or blocked, but keep the presence
            # rows so the panel can still show their devices. Rows expire via
            # WINDOW_SEC above, so this cannot grow without bound.
            for ip in list(ips):
                _unshape(ip)
                if (name, ip) not in _ban_until:
                    _unblock_ip(ip, name)

            if not ips:
                _seen.pop(name, None)
                _evidence.pop(name, None)
            continue

        # Speed shaping — PER ACCOUNT.
        #
        # When the account is held by its mark class (above), that single class
        # already caps all of its planes and all of its connections at the
        # configured limit. Installing a per-IP u32 class as well would win on
        # priority and hand EACH address the full limit again, which is exactly
        # how a 5 Mbps account reached 5 Mbps per connection. So on-path IPs of
        # a mark-shaped account carry no private class.
        #
        # Only when mark shaping is unavailable (no fwmark support) do we fall
        # back to per-IP classes, and then each active address gets an equal
        # share of the account ceiling so the account total still holds.
        capped = bool(lim["up"] or lim["dn"])
        shaped_any = False
        offpath: list[str] = []
        onpath = [
            (ip[7:] if ip.startswith("::ffff:") else ip) for ip in ips
        ] if capped else []
        if capped and name in wireguard_routed:
            onpath = [ip for ip in onpath if wireguard_peers.get(ip) == {name}]
        elif capped and peers:
            onpath = [ip for ip in onpath if ip in peers]
        share = max(1, len(onpath))
        for ip in ips:
            wire_ip = ip[7:] if ip.startswith("::ffff:") else ip
            if capped:
                if name in marked:
                    # The account-wide mark class owns this traffic.
                    _unshape(wire_ip)
                    shaped_any = True
                    continue
                if (name in wireguard_routed and wire_ip not in onpath) or (peers and wire_ip not in peers):
                    # The IP Xray logged is not a peer of this box: no u32
                    # filter can match it, so only the mark class holds it.
                    offpath.append(wire_ip)
                    continue
                shaped_any = _shape(
                    wire_ip,
                    max(1, int(lim["up"]) // share) if lim["up"] else 0,
                    max(1, int(lim["dn"]) // share) if lim["dn"] else 0,
                ) or shaped_any
            else:
                _unshape(wire_ip)
        if capped and offpath and not shaped_any and name not in marked:
            # No per-IP class and no mark class => the cap is unenforceable.
            last = _shape_warned.get(name, 0.0)
            if now - last > WARN_EVERY:
                _shape_warned[name] = now
                _emit(
                    "speed.cap.unenforceable",
                    username=name,
                    ips=offpath[:8],
                    upKbps=lim["up"],
                    dnKbps=lim["dn"],
                    reason="no exclusive client addresses reachable directly from this node",
                )
        elif not capped or name in marked:
            _shape_warned.pop(name, None)


        # IP limit — the cap belongs to the ACCOUNT, not to this box: 50
        # devices here + 10 on another node against a cap of 60 is still legal.
        # So the panel merges every node's device list and tells us exactly
        # which IPs are surplus. Only if that verdict is stale (panel silent
        # for > FLEET_TTL) do we fall back to enforcing the cap locally.
        cap = lim["ipLimit"]
        fleet_fresh = (now - _fleet_at[0]) <= FLEET_TTL
        if fleet_fresh:
            banned = _fleet_bans.get(name, _fleet_bans.get(account_to_username.get(name, name), set()))
            for ip in ips:
                if ip.removeprefix("::ffff:") in banned:
                    _enforce_device_ban(name, ip, "fleet")
                elif (name, ip) not in _ban_until:
                    # Not on THIS account's ban list: always allowed, even when
                    # another account is banned from the very same address.
                    _unblock_ip(ip, name)
        elif cap > 0 and len(ips) > cap:
            # Local-only fallback (panel unreachable): record the surplus
            # devices, kill THAT account's sessions from those IPs and block
            # them for the configured window — never permanently, and never an
            # admin address.
            ordered = sorted(ips.items(), key=lambda kv: kv[1], reverse=True)
            for ip, _ts in ordered[cap:]:
                _enforce_device_ban(name, ip, "local")
            for ip, _ts in ordered[:cap]:
                if (name, ip) not in _ban_until:
                    _unblock_ip(ip, name)
        else:
            for ip in ips:
                if (name, ip) not in _ban_until:
                    _unblock_ip(ip, name)



    _cleanup_shaping_if_idle(limits)


def _legacy_iplimit_active() -> bool:
    """Bug 3 belt-and-braces at runtime.

    Even if node/install.sh's guard was bypassed (upgrade from an old node
    image, hand-copied files, etc.), refuse to shape while the legacy
    autoscript-ip-limit.timer is enabled on this box — the two systems will
    fight over the same qdisc tree.
    """
    if not shutil.which("systemctl"):
        return False
    try:
        r = subprocess.run(["systemctl", "is-enabled", "autoscript-ip-limit.timer"],
                           capture_output=True, text=True, timeout=5)
        state = (r.stdout or "").strip()
        return state in ("enabled", "static", "alias", "enabled-runtime")
    except Exception:
        return False


def _boost_initcwnd() -> None:
    """Raise the initial congestion/receive window on the default route.

    Linux starts every connection at ~10 packets, so a fresh speedtest begins
    around 1 Mbit and doubles each RTT — exactly the slow climb users see.
    A larger initcwnd/initrwnd (plus not caching stale per-destination metrics)
    lets throughput land at the plan rate within the first round trips.
    Route attributes don't survive a reboot, so re-apply on every agent start.
    """
    if os.geteuid() != 0 or not shutil.which("ip"):
        return
    _sh(["sysctl", "-w", "net.ipv4.tcp_no_metrics_save=1"])
    _sh(["sysctl", "-w", "net.ipv4.tcp_slow_start_after_idle=0"])
    try:
        cwnd = os.environ.get("SHAPE_INITCWND", "40")
        out = _sh_out(["ip", "route", "show", "default"]).strip().splitlines()
        for line in out:
            parts = line.split()
            if not parts or parts[0] != "default":
                continue
            if "initcwnd" in parts:
                continue
            _sh(["ip", "route", "change"] + parts +
                ["initcwnd", cwnd, "initrwnd", cwnd])
    except Exception as e:
        print("[warn] limits: initcwnd tuning failed: %s" % e, flush=True)


def run_forever(interval: int = 2) -> None:
    if os.geteuid() != 0:
        return
    if _legacy_iplimit_active():
        print("[warn] limits: legacy autoscript-ip-limit.timer is enabled — "
              "refusing to run per-IP shaping to avoid tc conflicts. "
              "Run backend/uninstall.sh first.", flush=True)
        return
    try:
        _boost_initcwnd()
    except Exception:
        pass
    state: dict = {"pos": 0}

    while True:
        try:
            _tick(state)
        except Exception as e:  # never take the agent down
            print("[warn] limits tick failed: %s" % e, flush=True)
        time.sleep(interval)


def start() -> None:
    _restore_bans()
    t = threading.Thread(target=run_forever, name="limits", daemon=True)
    t.start()
