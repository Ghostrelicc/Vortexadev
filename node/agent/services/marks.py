"""Identity-based packet marking for shaping and accounting.

Why this exists
---------------
The old enforcement path shaped traffic by **client IP**: it waited for an IP
to show up in the Xray access log (or an SSH session), then attached an HTB
class to a `u32 match ip dst/src` filter. That fails in every one of these very
common cases:

* the client arrives through a CDN / reverse proxy, so the IP Xray logs never
  touches this box and no `tc` filter can ever match it;
* the client is behind carrier NAT with a changing address;
* the speedtest finishes inside the couple of seconds it takes for the IP to be
  discovered;
* the client (or the speedtest server) uses IPv6 — every legacy filter was
  `protocol ip`, i.e. IPv4 only.

The fix is to stop identifying users by address and identify them by the thing
the kernel already knows for certain:

* **SSH plane** — the sshd process serving the tunnel runs as the account's
  Linux login, so `-m owner --uid-owner <uid>` marks its packets exactly.
* **Xray plane** — Xray is told to set `SO_MARK` on the outbound sockets it
  opens for a capped user (see ``services/xray_config.py``), so its packets
  arrive pre-marked.

One `CONNMARK` save on egress plus a `connmark` action on tc ingress carries
the same mark onto the return packets, so both directions of a user's traffic
are identifiable no matter which address the client uses.

Mark layout (top 16 bits, mask ``0xffff0000`` — the low 16 bits are left alone
so other software on the box keeps working):

    mark = ((index * 2) + plane) << 16

``index`` is a stable per-account slot, ``plane`` is 0 for Xray and 1 for SSH.
The plane bit is what tells the shaper which *direction* a packet represents:

    plane        WAN egress          WAN ingress (mirrored to IFB)
    ---------    -----------------   -----------------------------
    Xray (0)     user's UPLOAD       user's DOWNLOAD
    SSH  (1)     user's DOWNLOAD     user's UPLOAD

(For Xray, the leg we can mark is node -> internet; for SSH it is node ->
client. They are mirror images, hence the plane bit.)

Everything degrades gracefully: if `iptables` is missing or a rule is refused,
the helpers return empty results and the caller falls back to the legacy
per-IP path instead of raising.
"""
from __future__ import annotations

import json
import pathlib
import pwd
import shutil
import subprocess
import threading

MASK = 0xFFFF0000
PLANE_XRAY = 0
PLANE_SSH = 1

# mangle chains we own end-to-end; uninstall is a flush + delete of these.
CH_OUT = "GRVPN_SHAPE_OUT"
CH_IN = "GRVPN_SHAPE_IN"
CH_ACCT_OUT = "GRVPN_ACCT_OUT"
CH_ACCT_IN = "GRVPN_ACCT_IN"

STATE_DIR = pathlib.Path("/var/lib/autoscript-node")
SLOTS_FILE = STATE_DIR / "mark-slots.json"

_MIN_SLOT = 1
_MAX_SLOT = 30000

_lock = threading.RLock()
_slots: dict[str, int] = {}
_loaded = [False]
_available = [True]


# ── slot allocation ──────────────────────────────────────────────────────

def _load() -> None:
    if _loaded[0]:
        return
    _loaded[0] = True
    try:
        data = json.loads(SLOTS_FILE.read_text())
        for name, slot in (data or {}).items():
            n = str(name).strip()
            try:
                s = int(slot)
            except (TypeError, ValueError):
                continue
            if n and _MIN_SLOT <= s <= _MAX_SLOT:
                _slots[n] = s
    except Exception:
        pass


def _save() -> None:
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = SLOTS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(_slots, separators=(",", ":")))
        tmp.replace(SLOTS_FILE)
    except Exception:
        pass


def slot_for(account_id: str) -> int:
    """Stable per-account slot. Persisted so marks survive an agent restart."""
    name = str(account_id or "").strip()
    if not name:
        return 0
    with _lock:
        _load()
        slot = _slots.get(name)
        if slot:
            return slot
        used = set(_slots.values())
        candidate = _MIN_SLOT
        while candidate in used:
            candidate += 1
        if candidate > _MAX_SLOT:
            return 0
        _slots[name] = candidate
        _save()
        return candidate


def release(usernames) -> None:
    """Forget slots for deleted accounts so the pool cannot grow forever."""
    with _lock:
        _load()
        changed = False
        for name in usernames or []:
            if _slots.pop(str(name).strip(), None) is not None:
                changed = True
        if changed:
            _save()


def mark_for(account_id: str, plane: int = PLANE_XRAY) -> int:
    slot = slot_for(account_id)
    if not slot:
        return 0
    return ((slot * 2) + (1 if plane == PLANE_SSH else 0)) << 16


def plane_of(mark: int) -> int:
    return PLANE_SSH if ((int(mark) >> 16) & 1) else PLANE_XRAY


# ── shell helpers ────────────────────────────────────────────────────────

def _run(cmd: list[str]) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        return r.returncode, (r.stdout or "")
    except Exception:
        return 1, ""


def _bins() -> list[str]:
    """iptables + ip6tables when present. Dual-stack is the point of this module."""
    out = []
    for b in ("iptables", "ip6tables"):
        if shutil.which(b):
            out.append(b)
    return out


def available() -> bool:
    return bool(_bins()) and _available[0]


def _chain_exists(binary: str, chain: str) -> bool:
    return _run([binary, "-t", "mangle", "-n", "-L", chain])[0] == 0


def _ensure_chains() -> bool:
    """Create our mangle chains and hook them once. Idempotent."""
    bins = _bins()
    if not bins:
        return False
    ok = False
    for b in bins:
        for chain in (CH_OUT, CH_IN, CH_ACCT_OUT, CH_ACCT_IN):
            if not _chain_exists(b, chain):
                _run([b, "-t", "mangle", "-N", chain])
        hooks = (
            ("OUTPUT", CH_OUT),
            ("OUTPUT", CH_ACCT_OUT),
            ("PREROUTING", CH_IN),
            ("PREROUTING", CH_ACCT_IN),
        )
        for parent, chain in hooks:
            if _run([b, "-t", "mangle", "-C", parent, "-j", chain])[0] != 0:
                _run([b, "-t", "mangle", "-A", parent, "-j", chain])
        # Inbound: pull the connection's mark back onto the packet so the
        # accounting rules below (and anything downstream) can see who it
        # belongs to. tc ingress runs BEFORE netfilter, so the shaper does its
        # own restore with `action connmark`; this one is for accounting.
        restore = [b, "-t", "mangle", "-A", CH_IN, "-j", "CONNMARK",
                   "--restore-mark", "--nfmask", hex(MASK), "--ctmask", hex(MASK)]
        check = list(restore)
        check[3] = "-C"
        if _run(check)[0] != 0:
            _run(restore)
        ok = True
    _available[0] = ok
    return ok


def _mark_rule(chain: str, mark: int, match: list[str]) -> list[str]:
    return ["-t", "mangle", "-A", chain] + match + [
        "-j", "MARK", "--set-xmark", "%s/%s" % (hex(mark), hex(MASK))]


def _rule_present(binary: str, args: list[str]) -> bool:
    check = list(args)
    # args always start with -t mangle -A <chain>
    check[2] = "-C"
    return _run([binary] + check)[0] == 0


def _add_rule(binary: str, args: list[str]) -> bool:
    if _rule_present(binary, args):
        return True
    return _run([binary] + args)[0] == 0


def _flush(chain: str) -> None:
    for b in _bins():
        _run([b, "-t", "mangle", "-F", chain])


def _uid_of(login: str) -> int | None:
    try:
        return pwd.getpwnam(login).pw_uid
    except Exception:
        return None


# ── public sync ──────────────────────────────────────────────────────────

def sync(users: list[dict]) -> dict[str, dict]:
    """Rebuild marking + accounting rules for the given accounts.

    ``users`` are panel rows; ``accountId`` is the accounting identity. Every account we
    can resolve to a Linux login is marked on the SSH plane, and every account
    gets an Xray-plane mark reserved (Xray applies it itself via SO_MARK).

    Returns ``{accountId: {"slot", "xray", "ssh", "uid"}}`` for the accounts we
    actually installed rules for. An empty dict means the mark path is not
    usable on this box and the caller should fall back to per-IP shaping.
    """
    if not _ensure_chains():
        return {}
    try:
        from . import sshsess
    except Exception:  # pragma: no cover - import guard
        sshsess = None  # type: ignore[assignment]

    wanted: dict[str, dict] = {}
    for u in users or []:
        name = str((u or {}).get("username") or "").strip()
        identity = str((u or {}).get("accountId") or name).strip()
        if not name or not identity:
            continue
        slot = slot_for(identity)
        if not slot:
            continue
        entry = {
            "username": name,
            "slot": slot,
            "xray": mark_for(identity, PLANE_XRAY),
            "ssh": mark_for(identity, PLANE_SSH),
            "uid": None,
        }
        login = ""
        if sshsess is not None and str(u.get("protocol") or "").lower() == "ssh":
            try:
                login = sshsess.login_for(name) or ""
            except Exception:
                login = ""
        if login:
            entry["uid"] = _uid_of(login)
        wanted[identity] = entry

    # Rebuild from scratch each sync: cheap (a handful of rules), and it
    # guarantees a removed account leaves no stale rule behind. Flushing only
    # touches chains we created.
    for chain in (CH_OUT, CH_ACCT_OUT, CH_ACCT_IN):
        _flush(chain)

    bins = _bins()
    for identity, entry in wanted.items():
        uid = entry.get("uid")
        for b in bins:
            if uid is not None and uid > 0:
                # SSH replies go to the customer. Connections opened by the
                # same sshd user go to the internet and carry the reverse leg.
                owner = ["-m", "owner", "--uid-owner", str(uid), "-m", "conntrack", "--ctdir"]
                _add_rule(b, _mark_rule(CH_OUT, entry["ssh"], owner + ["REPLY"]))
                _add_rule(b, _mark_rule(CH_OUT, entry["xray"], owner + ["ORIGINAL"]))
            # Accounting: one counter rule per (account, plane, direction).
            for plane_key in ("ssh", "xray"):
                mark = entry[plane_key]
                match = ["-m", "mark", "--mark", "%s/%s" % (hex(mark), hex(MASK))]
                _add_rule(b, ["-t", "mangle", "-A", CH_ACCT_OUT] + match + ["-j", "RETURN"])
                _add_rule(b, ["-t", "mangle", "-A", CH_ACCT_IN] + match + ["-j", "RETURN"])

    # Persist the mark on the connection so the return path can be identified.
    for b in bins:
        save = ["-t", "mangle", "-A", CH_OUT, "-j", "CONNMARK", "--save-mark",
                "--nfmask", hex(MASK), "--ctmask", hex(MASK)]
        _add_rule(b, save)

    return wanted


def clear() -> None:
    """Remove every rule we own (used by uninstall / disable paths)."""
    for b in _bins():
        for parent, chain in (("OUTPUT", CH_OUT), ("OUTPUT", CH_ACCT_OUT),
                              ("PREROUTING", CH_IN), ("PREROUTING", CH_ACCT_IN)):
            while _run([b, "-t", "mangle", "-C", parent, "-j", chain])[0] == 0:
                _run([b, "-t", "mangle", "-D", parent, "-j", chain])
        for chain in (CH_OUT, CH_IN, CH_ACCT_OUT, CH_ACCT_IN):
            _run([b, "-t", "mangle", "-F", chain])
            _run([b, "-t", "mangle", "-X", chain])


# ── accounting readback ──────────────────────────────────────────────────

def _parse_counters(text: str) -> dict[int, int]:
    """mark -> bytes, from `iptables -t mangle -nvxL <chain>` output."""
    out: dict[int, int] = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        try:
            byte_count = int(parts[1])
        except ValueError:
            continue
        mark = None
        for i, token in enumerate(parts):
            if token == "MARK" and i + 1 < len(parts):
                continue
            if token.startswith("0x") and "/" in token:
                left, _, right = token.partition("/")
                try:
                    if int(right, 16) == MASK:
                        mark = int(left, 16)
                except ValueError:
                    continue
            elif token.startswith("mark") and "match" in parts:
                continue
        if mark is None:
            continue
        out[mark] = out.get(mark, 0) + byte_count
    return out


def counters() -> dict[int, dict[str, int]]:
    """mark -> {"out": bytes, "in": bytes} summed over IPv4 + IPv6."""
    totals: dict[int, dict[str, int]] = {}
    for b in _bins():
        for chain, key in ((CH_ACCT_OUT, "out"), (CH_ACCT_IN, "in")):
            rc, text = _run([b, "-t", "mangle", "-nvxL", chain])
            if rc != 0:
                continue
            for mark, value in _parse_counters(text).items():
                slot = totals.setdefault(mark, {"out": 0, "in": 0})
                slot[key] += value
    return totals


def ssh_byte_totals() -> dict[str, tuple[int, int]]:
    """panel username -> (download bytes, upload bytes) from kernel counters.

    On the SSH plane the node's *egress* is the customer's download and its
    *ingress* is the customer's upload. These are cumulative since the rules
    were installed; the caller runs them through ``counter_delta`` so a rule
    rebuild (which zeroes the counters) is handled as a reset, not as traffic.
    """
    marks = counters()
    if not marks:
        return {}
    with _lock:
        _load()
        by_slot = {slot: name for name, slot in _slots.items()}
    out: dict[str, tuple[int, int]] = {}
    for mark, vals in marks.items():
        idx = mark >> 16
        if idx & 1 != PLANE_SSH:
            continue
        name = by_slot.get(idx >> 1)
        if not name:
            continue
        down, up = out.get(name, (0, 0))
        out[name] = (down + int(vals.get("out", 0)), up + int(vals.get("in", 0)))
    return out
