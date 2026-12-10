"""Real SSH session + per-user byte accounting for panel-managed accounts.

Why this module exists
----------------------
Panel SSH accounts are tunnel-only: the login shell never starts a real shell
and never allocates a usable terminal session, so **`who` / utmp is empty** for
them. Every SSH feature that was built on `who` (per-user usage, connected IPs,
IP limit, speed shaping, "who is online") therefore reported nothing at all,
while Xray users reported everything.

On top of that, the OS login is NOT the panel username: the panel account
`alice` lives on the box as `grvpn-alice` (hash-suffixed when long). Code that
ran `pgrep -u alice sshd` matched nothing, so per-user SSH deltas were always
empty and neither data limits nor hourly/daily usage ever moved for SSH.

This module fixes both by reading the kernel instead of utmp:

  * `/proc` gives every live `sshd` process and its owning uid,
  * `ss -tinpH state established` gives each socket's peer IP plus
    `bytes_acked` / `bytes_received` (real per-connection byte counters),
  * a persisted panel-username -> Linux-login registry maps everything back to
    the name the panel knows.

Everything is best-effort: a missing binary yields fewer rows, never an
exception.
"""
from __future__ import annotations

import json
import os
import pathlib
import pwd
import re
import subprocess
import threading
import time
import urllib.parse

from ..ssh_namespace import LOGIN_PREFIX, PREVIOUS_LOGIN_PREFIX

STATE_DIR = pathlib.Path("/var/lib/autoscript-node")
REGISTRY = STATE_DIR / "ssh-logins.json"
USAGE = STATE_DIR / "ssh-usage.json"
WS_PEERS = pathlib.Path("/run/autoscript-node/ssh-ws-peers.json")

_lock = threading.Lock()
# Shared short-lived cache for sample(): see the note in sample().
_sample_lock = threading.Lock()
_sample_cache: dict[str, object] = {"ts": 0.0, "rows": None}
SAMPLE_TTL = 2.5
# panel username -> linux login
_map: dict[str, str] = {}
_loaded = [False]


# ── panel username <-> linux login registry ─────────────────────────────

def _load() -> None:
    if _loaded[0]:
        return
    _loaded[0] = True
    try:
        raw = json.loads(REGISTRY.read_text())
        if isinstance(raw, dict):
            _map.update({str(k): str(v) for k, v in raw.items() if k and v})
    except Exception:
        pass


def register(pairs: dict[str, str]) -> None:
    """Remember panel username -> linux login for the pushed user set."""
    with _lock:
        _load()
        changed = False
        for panel, login in (pairs or {}).items():
            p, l = str(panel or "").strip(), str(login or "").strip()
            if p and l and _map.get(p) != l:
                _map[p] = l
                changed = True
        if not changed:
            return
        snapshot = dict(_map)
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        REGISTRY.write_text(json.dumps(snapshot))
    except Exception:
        pass


def forget(panel_names: list[str]) -> None:
    with _lock:
        _load()
        logins = [
            _map.get(str(n).strip(), "")
            for n in panel_names or []
        ]
        for n in panel_names or []:
            _map.pop(str(n).strip(), None)
        snapshot = dict(_map)
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        REGISTRY.write_text(json.dumps(snapshot))
    except Exception:
        pass
    forget_usage(panel_names, logins)


def forget_usage(panel_names: list[str], logins: list[str] | None = None) -> None:
    """Erase every measured SSH byte for deleted users.

    The lifetime counter is deliberately never cleared while an account
    exists, but a DELETED account must leave nothing behind: a new account
    later created with the same username would otherwise inherit the old
    user's lifetime total and have all of it billed again on its first
    report. The bytes already moved live on in the panel's node buckets,
    which is what the bandwidth invoice is based on.
    """
    names = {str(n).strip() for n in panel_names or [] if str(n).strip()}
    if not names:
        return
    drop_logins = {str(l).strip() for l in logins or [] if str(l).strip()}
    try:
        from . import ssh as ssh_svc
        for n in names:
            drop_logins.add(ssh_svc._login_name(n))
    except Exception:
        pass
    with _usage_lock:
        _usage_load()
        for n in names:
            _pending.pop(n, None)
            _cum.pop(n, None)
        for key in [k for k in _conns if k.split("|", 1)[0] in drop_logins]:
            _conns.pop(key, None)
        _usage_save()
    # The kernel-counter ledger lives in `sshreport` and is the figure actually
    # reported (`max(sampled, kernel)`), so clearing only the sampled ledger
    # left a deleted account's lifetime bytes to be re-billed against the next
    # account that reuses the username. Imported lazily: sshreport imports this
    # module.
    try:
        from .. import sshreport
        sshreport.forget(names | drop_logins)
    except Exception:
        pass


def login_for(panel_name: str) -> str:
    with _lock:
        _load()
        hit = _map.get(str(panel_name).strip())
    if hit:
        return hit
    from . import ssh as ssh_svc
    return ssh_svc._login_name(panel_name)


def _login_to_panel() -> dict[str, str]:
    """linux login -> panel username (registry first, then a safe guess)."""
    with _lock:
        _load()
        out = {v: k for k, v in _map.items()}
    # Accounts created by an older agent (or after a state wipe) are still
    # panel-managed; recover their panel name from the login itself so their
    # traffic is never dropped on the floor.
    try:
        for entry in pwd.getpwall():
            name = entry.pw_name
            if name in out:
                continue
            gecos = entry.pw_gecos or ""
            marker = "GRVPN panel user="
            if marker in gecos:
                encoded = gecos.split(marker, 1)[1].split(",", 1)[0]
                panel_name = urllib.parse.unquote(encoded).strip()
                if panel_name:
                    out.setdefault(name, panel_name)
                    continue
            _pre = next((x for x in (LOGIN_PREFIX, PREVIOUS_LOGIN_PREFIX, "grvpn-") if name.startswith(x)), "")
            if _pre:
                guessed = name[len(_pre):]
                # A hash-suffixed login is irreversible, so the truncated stem
                # must never be reported as a panel username. Dropping the row
                # entirely was worse: those accounts then billed 0 B forever
                # (the panel's "SSH / WS = 0 B" bug). Report them under their
                # REAL Linux login instead — the panel stores `loginUsername`
                # for every SSH account and resolves the ledger by either name,
                # so the bytes land on the right account without inventing one.
                if re.search(r"-[0-9a-f]{8}$", guessed):
                    out.setdefault(name, name)
                else:
                    out.setdefault(name, guessed)

    except Exception:
        pass
    return out


# ── live sockets ────────────────────────────────────────────────────────

# OpenSSH >= 9.8 (Ubuntu 24.04+, Debian 13) split the per-connection worker out
# of `sshd` into `sshd-session` (and `sshd-auth`). The socket that carries the
# tunnel is owned by that worker, whose /proc comm is therefore NOT "sshd" — an
# exact-match filter found zero processes on every modern box, so SSH users
# never showed as online and never accrued a single byte. Accept the whole
# family (comm is also truncated to 15 chars by the kernel).
_SSHD_COMMS = ("sshd", "sshd-session", "sshd-auth", "sshd-ses")


def _is_sshd_proc(pid: str, comm: str) -> bool:
    if comm in _SSHD_COMMS or comm.startswith("sshd"):
        return True
    # Last resort: some distros rename the binary (e.g. dropbear-style wrappers
    # or a hardened rebuild); look at argv[0] before giving up.
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as fh:
            argv0 = fh.read().split(b"\0", 1)[0].decode("utf-8", "replace")
        return os.path.basename(argv0).startswith("sshd")
    except Exception:
        return False


def _sshd_pid_owner() -> dict[str, str]:
    """sshd pid -> authenticated Linux login.

    The accepted TCP socket normally remains owned by the root ``[priv]``
    process, not by the unprivileged account process.  Mapping only the PID's
    uid therefore labels every real customer socket as ``root`` and drops it.
    Resolve the login from OpenSSH's process title first, then from the unique
    non-root sshd descendant belonging to that connection.
    """
    # Keep the complete process tree, not only processes whose executable is
    # named sshd.  On current OpenSSH builds the authenticated descendant may
    # be the configured tunnel-only login shell (grvpn-motd), while the TCP
    # socket remains attached to a root-owned sshd-session process.  The old
    # sshd-only tree could therefore never see the account-owned descendant and
    # silently discarded the connection before IP/usage reporting.
    procs: dict[str, tuple[str, str, str, str]] = {}
    sshd_pids: set[str] = set()
    try:
        for pid in os.listdir("/proc"):
            if not pid.isdigit():
                continue
            try:
                with open(f"/proc/{pid}/comm") as fh:
                    comm = fh.read().strip()
                uid = -1
                with open(f"/proc/{pid}/status") as fh:
                    for line in fh:
                        if line.startswith("Uid:"):
                            uid = int(line.split()[1])
                            break
                if uid < 0:
                    continue
                owner = pwd.getpwuid(uid).pw_name
                try:
                    with open(f"/proc/{pid}/stat") as fh:
                        tail = fh.read().rsplit(")", 1)[1].split()
                    ppid = tail[1] if len(tail) > 1 else ""
                except Exception:
                    ppid = ""
                try:
                    with open(f"/proc/{pid}/cmdline", "rb") as fh:
                        title = fh.read().replace(b"\0", b" ").decode("utf-8", "replace")
                except Exception:
                    title = ""
                procs[pid] = (owner, ppid, title, comm)
                if _is_sshd_proc(pid, comm):
                    sshd_pids.add(pid)
            except Exception:
                continue
    except Exception:
        return {}

    out: dict[str, str] = {}
    children: dict[str, list[str]] = {}
    for pid, (_, ppid, _, _) in procs.items():
        children.setdefault(ppid, []).append(pid)

    for pid in sshd_pids:
        proc = procs.get(pid)
        if proc is None:
            continue
        owner, _, title, _ = proc
        if owner not in ("root", "sshd"):
            out[pid] = owner
            continue

        # Typical titles: "sshd: grvpn-alice [priv]" and
        # "sshd-session: grvpn-alice@notty". Validate against passwd so an
        # arbitrary argv fragment can never be reported as a panel account.
        m = re.search(r"(?:sshd(?:-session|-auth)?):\s*([^\s@\[]+)", title)
        if m:
            candidate = m.group(1)
            try:
                pwd.getpwnam(candidate)
                if candidate not in ("root", "sshd"):
                    out[pid] = candidate
                    continue
            except KeyError:
                pass

        # Some builds hide/change argv. The root privilege process has one
        # account-owned session below it; map the socket only when that user is
        # unambiguous. This deliberately leaves the multi-session master sshd
        # unmapped rather than assigning its listener to the wrong customer.
        stack = list(children.get(pid, []))
        users: set[str] = set()
        seen: set[str] = set()
        while stack:
            child = stack.pop()
            if child in seen:
                continue
            seen.add(child)
            child_info = procs.get(child)
            if child_info is None:
                continue
            child_owner = child_info[0]
            if child_owner not in ("root", "sshd"):
                users.add(child_owner)
            stack.extend(children.get(child, []))
        if len(users) == 1:
            out[pid] = next(iter(users))
    return out


def _listen_ports() -> set[str]:
    ports = {"22"}
    try:
        r = subprocess.run(["ss", "-H", "-ltnp"], capture_output=True, text=True, timeout=3)
        for line in r.stdout.splitlines():
            if "sshd" not in line:
                continue
            parts = line.split()
            local = parts[3] if len(parts) > 3 else ""
            port = local.rsplit(":", 1)[-1].replace("]", "") if ":" in local else ""
            if port.isdigit():
                ports.add(port)
    except Exception:
        pass
    return ports


def _ws_peer_ip(peer: str) -> str:
    """Resolve sshd's loopback bridge peer to the original client IP."""
    raw_ip = peer.rsplit(":", 1)[0].strip("[]")
    if raw_ip not in ("127.0.0.1", "::1"):
        return raw_ip.replace("::ffff:", "")
    port = peer.rsplit(":", 1)[-1].replace("]", "")
    try:
        peers = json.loads(WS_PEERS.read_text())
        mapped = str(peers.get(port) or "").strip() if isinstance(peers, dict) else ""
        if mapped:
            return mapped.replace("::ffff:", "")
    except Exception:
        pass
    return raw_ip


def sample() -> list[dict]:
    """One row per live panel-managed SSH connection.

    Each row: {user (panel name), login, peer, local, ip, port, down, up, pids}.
    `peer`/`local` identify the individual TCP connection, which callers use as
    a stable key for byte-counter deltas across beats.
    `down` = bytes sent to the client, `up` = bytes received from the client.
    """
    # Three independent callers (heartbeat ~3 s, ssh reporter ~4 s, the local
    # sampler thread) used to each run their own full `/proc` walk plus
    # `ss -tinpe`. On a small node that is a constant CPU + netlink load that
    # competes with sshd and the SSH-over-WebSocket bridge, which showed up as
    # slow SSH-over-proxy throughput. Share one scan through a short TTL cache:
    # byte counters are cumulative per connection, so a slightly older sample
    # loses nothing — the next accumulate() picks the bytes up.
    now = time.monotonic()
    with _sample_lock:
        cached = _sample_cache.get("rows")
        if cached is not None and (now - float(_sample_cache.get("ts") or 0.0)) < SAMPLE_TTL:
            return [dict(r) for r in cached]  # type: ignore[union-attr]
    rows_out = _sample_uncached()
    with _sample_lock:
        _sample_cache["rows"] = [dict(r) for r in rows_out]
        _sample_cache["ts"] = time.monotonic()
    return rows_out


_RE_ACKED = re.compile(r"\bbytes_acked:(\d+)")
_RE_SENT = re.compile(r"\bbytes_sent:(\d+)")
_RE_RECEIVED = re.compile(r"\bbytes_received:(\d+)")


def _apply_tcp_info(cur: dict, raw: str) -> None:
    """Fold one `ss -i` detail line into a connection row's byte counters.

    DOWNLOAD (`down`) must come from `bytes_acked`: that is unique TCP payload
    the client acknowledged. `bytes_sent` also counts every RETRANSMISSION, so
    on a lossy link it runs far above the real transfer (a measured 43 MB
    download billed as ~75 MB).

    The previous version wrote `max(cur["down"], acked_value or sent_value)`,
    which still overbilled for two compounding reasons:

      * `acked_value or sent_value` cannot tell "kernel does not have the
        field" (fall back — correct) from "the field is present and reads 0
        right now" (a brand-new connection, or a transient TCP_INFO quirk).
        In the second case it fell back to the retransmit-inflated
        `bytes_sent`. Decide on the MATCH OBJECT, never on the parsed int.
      * the running `max()` never self-corrects, and accumulate() ratchets on
        top of it, so ONE bad sample locks the inflated figure in for the rest
        of the connection's life even though every later sample is accurate.

    So: once a connection has produced ONE `bytes_acked` reading, that field is
    the only accepted source of `down` for the rest of its life. `bytes_sent`
    remains the fallback purely for kernels that genuinely never emit
    `bytes_acked`, where it is the only signal there is. UPLOAD has no such ambiguity — `bytes_received` is the single source,
    with no alternative to be tricked into, so a transient 0 there simply does
    not move the max.
    """
    received = _RE_RECEIVED.search(raw)
    if received is not None:
        cur["up"] = max(int(cur.get("up") or 0), int(received.group(1)))

    acked = _RE_ACKED.search(raw)
    if acked is not None:
        cur["saw_acked"] = True
        cur["down"] = max(int(cur.get("down") or 0), int(acked.group(1)))
        return

    # No `bytes_acked` on this line. Trust `bytes_sent` only while this box has
    # never proven the accurate counter exists.
    if cur.get("saw_acked"):
        return
    sent = _RE_SENT.search(raw)
    if sent is not None:
        cur["down"] = max(int(cur.get("down") or 0), int(sent.group(1)))


def _sample_uncached() -> list[dict]:

    owners = _sshd_pid_owner()
    panel_of = _login_to_panel()
    managed_pids = {pid: login for pid, login in owners.items() if login in panel_of}
    # The socket UID is the most reliable identity on older OpenSSH builds and
    # on hardened/systemd layouts where the accepted socket remains attached to
    # a process whose /proc tree cannot be tied back to the authenticated user.
    # Keep the PID path for modern sshd-session, but never make it mandatory.
    managed_uids: dict[str, str] = {}
    for login in panel_of:
        try:
            managed_uids[str(pwd.getpwnam(login).pw_uid)] = login
        except KeyError:
            continue
    try:
        # -e emits uid:<n>; the previous command omitted it, so the fallback
        # used by the proven single-node accounting implementation could never
        # run and valid SSH traffic was silently discarded.
        res = subprocess.run(["ss", "-tinpeH", "state", "established"],
                             capture_output=True, text=True, timeout=5)
    except Exception:
        return []
    listen_ports = _listen_ports()
    rows: dict[str, dict] = {}
    cur: dict | None = None
    addr_re = re.compile(r"^\[?[0-9a-fA-F:.%\]]+\]?:(?:\d+|\*)$")
    for raw in res.stdout.splitlines():
        if raw and not raw[0].isspace():
            cur = None
            # Do NOT require the literal string "sshd" on the socket line. On
            # tunnel-only accounts the accepted socket can end up attached to
            # the configured login shell (grvpn-motd), and some ss builds emit
            # no process info at all — in both cases the line was dropped and
            # the account's SSH usage stayed frozen at 0 forever. Identity is
            # still proven below (managed pid OR managed uid) and the local
            # port must be an sshd listen port, so nothing foreign is admitted.
            hits = set(re.findall(r"pid=(\d+)", raw))
            login = next((managed_pids[p] for p in hits if p in managed_pids), "")
            if not login:
                uid_match = re.search(r"\buid:(\d+)\b", raw)
                if uid_match:
                    login = managed_uids.get(uid_match.group(1), "")
            if not login:
                continue
            # Column layout differs between ss versions and depends on whether a
            # `state` filter was given (the State column disappears), so never
            # index by position — pick the address:port tokens out of the row.
            addrs = [t for t in raw.split() if addr_re.match(t)]
            if len(addrs) < 2:
                continue
            local, peer = addrs[0], addrs[1]
            lport = local.rsplit(":", 1)[-1].replace("]", "")
            # ONLY inbound SSH counts: the local side must be a listening sshd
            # port. sshd also owns every OUTBOUND socket it opens for the
            # customer's port-forwarded / SOCKS traffic. Those sockets carry the
            # same payload a second time and with the directions mirrored
            # (there `bytes_received` is the customer's DOWNLOAD). The old code
            # swapped the pair whenever the REMOTE port was an sshd listen port
            # — and 80/443 are sshd/SSH-over-WS ports — so ordinary browsing to
            # :443 was admitted as a fake inbound session. That is what doubled
            # SSH usage and reported download as upload. Never swap: drop.
            if lport not in listen_ports:
                continue


            key = _conn_key(login, local, peer)
            if key in rows:
                continue

            cur = {
                "user": panel_of.get(login, login),
                "login": login,
                "peer": peer,
                "local": local,
                "ip": _ws_peer_ip(peer),
                "port": lport,
                "down": 0,
                "up": 0,
                # Latched once this connection has produced a bytes_acked
                # reading, so a later acked-less line can't reintroduce the
                # retransmit-inflated bytes_sent value.
                "saw_acked": False,
                "pids": sorted(hits),
            }
            rows[key] = cur
            continue
        if cur is None:
            continue
        _apply_tcp_info(cur, raw)


    # `saw_acked` is bookkeeping for the parser only — keep the public row
    # shape exactly as documented in sample().
    out = list(rows.values())
    for r in out:
        r.pop("saw_acked", None)
    return out


def totals_by_user(rows: list[dict] | None = None) -> dict[str, tuple[int, int]]:
    """panel username -> (download, upload) across their live connections."""
    out: dict[str, tuple[int, int]] = {}
    for r in rows if rows is not None else sample():
        dn, up = out.get(r["user"], (0, 0))
        out[r["user"]] = (dn + int(r.get("down") or 0), up + int(r.get("up") or 0))
    return out


def ips_by_user(rows: list[dict] | None = None) -> dict[str, list[str]]:
    out: dict[str, set[str]] = {}
    for r in rows if rows is not None else sample():
        ip = str(r.get("ip") or "")
        if ip:
            out.setdefault(r["user"], set()).add(ip)
    return {k: sorted(v) for k, v in out.items()}


def kill(panel_or_login: str, ip: str, rows: list[dict] | None = None) -> int:
    """Drop every live SSH connection of this user coming from `ip`."""
    name = str(panel_or_login or "").strip()
    target = str(ip or "").strip()
    if not name or not target:
        return 0
    owners = _sshd_pid_owner()
    killed = set()
    for r in rows if rows is not None else _sample_uncached():
        if name not in (r.get("user"), r.get("login")):
            continue
        if target and r.get("ip") != target:
            continue
        for pid in r.get("pids") or []:
            if owners.get(str(pid)) != r.get("login") or str(pid) in killed:
                continue
            try:
                os.kill(int(pid), 9)
                killed.add(str(pid))
            except OSError:
                continue
    return len(killed)


# ── usage accounting (exact, no loss, no double count) ──────────────────
#
# Xray hands the agent authoritative cumulative per-user counters, so its usage
# is simply "counter now minus counter last beat". SSH has no such API: the only
# counters are per-TCP-connection (`bytes_acked`/`bytes_received`), and they
# vanish the moment the connection closes. Two failure modes follow, and both
# produced wrong numbers:
#
#   * UNDER-COUNT — a tunnel that opened and closed between two heartbeats was
#     never sampled, so its bytes were lost. Fixed by sampling on a short timer
#     (independent of the heartbeat cadence) and accruing into a pending
#     bucket that the heartbeat drains.
#   * DOUBLE-COUNT — the per-connection baselines lived in memory only, so an
#     agent restart (or self-update) made every long-lived tunnel look brand
#     new and its whole lifetime total was billed a second time. Fixed by
#     persisting the baselines, so after a restart accounting resumes exactly
#     where it stopped.
#
# Everything below is byte-exact per direction: `down` = bytes delivered to the
# customer, `up` = bytes received from them.

def _norm_addr(raw) -> str:
    """Canonical address:port form.

    `ss` prints the same socket differently depending on the kernel/iproute2
    version and on whether the listener is dual-stack: `1.2.3.4:22`,
    `::ffff:1.2.3.4:22` and `[::ffff:1.2.3.4]:22` are one and the same peer.
    Keying connections by the raw string made one live tunnel look like two
    independent connections, and each sample credited BOTH — which is exactly
    the reported "SSH download counted twice". Normalising collapses them.
    """
    text = str(raw or "").strip().replace("[", "").replace("]", "")
    if "::ffff:" in text:
        text = text.replace("::ffff:", "")
    if text.startswith("*:"):
        text = "0.0.0.0:" + text.split(":", 1)[1]
    return text


def _conn_key(login, local, peer) -> str:
    return "%s|%s|%s" % (str(login or ""), _norm_addr(local), _norm_addr(peer))


_usage_lock = threading.Lock()
_conns: dict[str, list[int]] = {}      # conn key -> [down, up, last_seen_epoch]
# How long a connection baseline is kept after the socket stops showing up in a
# sample. `ss` output can transiently miss a live socket (parse hiccup, socket
# in a transitional state, a sample taken while the tunnel re-keys). Dropping
# the baseline on the FIRST miss meant the very next sample treated the same
# connection as brand-new and credited its whole cumulative counter again —
# the ~1.4x SSH over-billing seen on remote nodes. Keeping the baseline for a
# grace window makes a missed sample a no-op instead of a double charge.
_CONN_RETAIN_S = 900
_CONN_MAX = 20000


_pending: dict[str, list[int]] = {}    # panel user -> [down, up] not yet reported
# panel user -> [down, up] LIFETIME bytes measured on this node. This is the
# authoritative SSH counter: it is monotonic, survives restarts and is never
# drained, so the dedicated SSH usage reporter can post cumulative totals the
# panel can merge idempotently (a retried POST credits nothing twice).
_cum: dict[str, list[int]] = {}
_usage_loaded = [False]
_sampler = [None]


def _usage_load() -> None:
    if _usage_loaded[0]:
        return
    _usage_loaded[0] = True
    try:
        raw = json.loads(USAGE.read_text())
    except Exception:
        return
    try:
        for k, v in (raw.get("conns") or {}).items():
            seen = int(v[2]) if len(v) > 2 else int(time.time())
            _conns[str(k)] = [int(v[0]), int(v[1]), seen]

        for k, v in (raw.get("pending") or {}).items():
            _pending[str(k)] = [int(v[0]), int(v[1])]
        for k, v in (raw.get("cum") or {}).items():
            _cum[str(k)] = [int(v[0]), int(v[1])]
    except Exception:
        _conns.clear()
        _pending.clear()
        _cum.clear()


def _usage_save() -> None:
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = USAGE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"conns": _conns, "pending": _pending, "cum": _cum}))
        os.replace(tmp, USAGE)
    except Exception:
        pass



def accumulate(rows: list[dict] | None = None) -> None:
    """Fold the live connection counters into each user's pending bytes."""
    rows = sample() if rows is None else rows
    now = int(time.time())
    with _usage_lock:
        _usage_load()
        for r in rows:
            user = str(r.get("user") or "").strip()
            if not user:
                continue
            key = _conn_key(r.get("login"), r.get("local"), r.get("peer"))
            cdn = int(r.get("down") or 0)
            cup = int(r.get("up") or 0)
            prev = _conns.get(key)
            if prev is None:
                # First sighting of this connection: everything it has moved so
                # far is new usage.
                ddn, dup = cdn, cup
            else:
                # A smaller counter means the 4-tuple was reused by a fresh
                # connection; its own total is the delta.
                ddn = cdn - prev[0] if cdn >= prev[0] else cdn
                dup = cup - prev[1] if cup >= prev[1] else cup
            _conns[key] = [cdn, cup, now]
            if ddn <= 0 and dup <= 0:
                continue
            bucket = _pending.setdefault(user, [0, 0])
            bucket[0] += max(0, ddn)
            bucket[1] += max(0, dup)
            life = _cum.setdefault(user, [0, 0])
            life[0] += max(0, ddn)
            life[1] += max(0, dup)
        # Closed connections keep the bytes already accrued; their baseline is
        # only forgotten after _CONN_RETAIN_S of absence so a socket that is
        # transiently missing from one sample is not re-billed in full when it
        # shows up again. The size cap keeps the state file bounded.
        stale = [k for k, v in _conns.items() if now - (v[2] if len(v) > 2 else now) > _CONN_RETAIN_S]
        for key in stale:
            _conns.pop(key, None)
        if len(_conns) > _CONN_MAX:
            for key in sorted(_conns, key=lambda k: _conns[k][2] if len(_conns[k]) > 2 else 0)[: len(_conns) - _CONN_MAX]:
                _conns.pop(key, None)

        _usage_save()


def drain() -> dict[str, tuple[int, int]]:
    """Take and clear the accrued per-user bytes: panel user -> (down, up)."""
    with _usage_lock:
        _usage_load()
        out = {u: (int(v[0]), int(v[1])) for u, v in _pending.items() if v[0] or v[1]}
        _pending.clear()
        _usage_save()
    return out


def cumulative() -> dict[str, tuple[int, int]]:
    """Lifetime SSH bytes per panel user on this node: user -> (down, up).

    Never cleared. The SSH usage reporter ships this straight to the panel, so
    a dropped/retried POST, an agent restart or a panel restart can all be
    recovered from without losing or re-billing a single byte.
    """
    with _usage_lock:
        _usage_load()
        return {u: (int(v[0]), int(v[1])) for u, v in _cum.items() if v[0] or v[1]}



def start_sampler(interval: float = 4.0) -> None:
    """Sample SSH sockets on a short timer so sessions that start and finish
    between heartbeats still have their traffic counted.

    Kept deliberately gentle: per-connection counters are cumulative, so a 4 s
    cadence measures exactly the same bytes as a 2 s one while halving the
    CPU/netlink pressure on the data plane.
    """
    if _sampler[0] is not None:
        return

    def _loop() -> None:
        while True:
            try:
                accumulate()
            except Exception:
                pass
            time.sleep(max(2.0, interval))

    t = threading.Thread(target=_loop, name="sshsess-sampler", daemon=True)
    _sampler[0] = t
    t.start()
