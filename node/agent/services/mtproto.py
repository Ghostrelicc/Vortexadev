"""Telegram MTProto proxy data plane.

The installer (when the operator picks it) ships ``autoscript-mtproto``: the
vendored mtprotoproxy (``/opt/autoscript-node/mtproto``) reading the config
this module writes to ``/etc/grvpn-mtproto/config.py``.

Every delivered account is its own proxy user, keyed by accountId, with the
32-hex secret the panel generated. Expiry / quota / suspend are enforced by
the caller (``enforce.filter_active``): blocked accounts are absent from
``apply_users`` and the proxy is restarted so their open connections drop.
The account's IP limit (set when the account is created) is enforced by the
proxy as a cap on distinct client IPs connected at once
(``USER_MAX_UNIQUE_IPS``); a per-user TCP connection cap of
``ipLimit * connsPerDevice`` stays on top, because one Telegram app opens
several connections at once.

Usage is read per user from the proxy's local metrics endpoint (cumulative
counters since the proxy started; restarts are handled like counter resets).
Port, fake-TLS domain, ad tag and link modes come from the panel on every
heartbeat (``apply_settings``). Everything is a no-op when not installed.
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import secrets
import subprocess
import threading
import time
import urllib.request

UNIT = "autoscript-mtproto"
UNIT_FILE = pathlib.Path("/etc/systemd/system/%s.service" % UNIT)
SCRIPT = pathlib.Path("/opt/autoscript-node/mtproto/mtprotoproxy.py")
CONF_DIR = pathlib.Path("/etc/grvpn-mtproto")
CONF = CONF_DIR / "config.py"
ENABLED = CONF_DIR / "enabled"
STATE = pathlib.Path("/var/lib/autoscript-node/mtproto-state.json")
ENV_FILE = pathlib.Path("/etc/default/autoscript-node")
METRICS_PORT = 9785
DEFAULT_PORT = 9443
DEFAULT_DOMAIN = "www.google.com"
DEFAULT_CONNS = 8
# Ports this node already owns (SSH, nginx, stunnel, Cloudflare, agent, metrics).
RESERVED_TCP = {22, 80, 443, 445, 447, 777, 4001, 4002, 8080, 8443, 8880,
                2052, 2053, 2082, 2083, 2086, 2087, 2095, 2096, METRICS_PORT}
PLACEHOLDER = "_idle"

_HEX32 = re.compile(r"^[0-9a-f]{32}$")
_DOMAIN = re.compile(r"^(?=.{3,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$")

_lock = threading.RLock()
_state: dict = {}
_loaded = [False]
# accountId -> {"secret", "devices", "username"}
_desired: dict[str, dict] = {}
# accountId -> [from_client, to_client] last cumulative counters read
_prev: dict[str, list[int]] = {}
# accountId -> [up, down] bytes collected but not yet reported
_pending: dict[str, list[int]] = {}
_since: dict[str, float] = {}
_active_cache: list = [0.0, False]


# ── state ────────────────────────────────────────────────────────────────

def _run(cmd: list[str], timeout: float = 10.0) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _env_port() -> int:
    try:
        for line in ENV_FILE.read_text().splitlines():
            if line.startswith("MTPROTO_PORT="):
                return int(line.split("=", 1)[1].strip().strip('"') or 0) or DEFAULT_PORT
    except Exception:
        pass
    return DEFAULT_PORT


def _load() -> None:
    if _loaded[0]:
        return
    _loaded[0] = True
    try:
        raw = json.loads(STATE.read_text())
        if isinstance(raw, dict):
            _state.update(raw)
    except Exception:
        pass
    if not _valid_secret(_state.get("placeholder")):
        _state["placeholder"] = secrets.token_hex(16)
    s = _state.get("settings") if isinstance(_state.get("settings"), dict) else {}
    _state["settings"] = clean_settings(s, fallback_port=_env_port())
    prev = _state.get("prev") if isinstance(_state.get("prev"), dict) else {}
    for acc, val in prev.items():
        if isinstance(val, list) and len(val) == 2:
            _prev[str(acc)] = [int(val[0] or 0), int(val[1] or 0)]


def _save() -> None:
    _state["prev"] = _prev
    try:
        STATE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE.with_suffix(".tmp")
        tmp.write_text(json.dumps(_state, separators=(",", ":")))
        os.chmod(tmp, 0o600)
        tmp.replace(STATE)
    except Exception:
        pass


def _valid_secret(v) -> bool:
    return bool(_HEX32.match(str(v or "").strip().lower()))


def clean_settings(raw, fallback_port: int = DEFAULT_PORT) -> dict:
    """Panel settings for this node; anything invalid keeps a safe default."""
    raw = raw if isinstance(raw, dict) else {}
    try:
        port = int(raw.get("port") or 0)
    except Exception:
        port = 0
    if port < 1 or port > 65535 or port in RESERVED_TCP:
        port = fallback_port if fallback_port not in RESERVED_TCP else DEFAULT_PORT
    domain = str(raw.get("tlsDomain") or "").strip().lower()
    if not _DOMAIN.match(domain):
        domain = DEFAULT_DOMAIN
    tag = str(raw.get("adTag") or "").strip().lower()
    if not _HEX32.match(tag):
        tag = ""
    tls = bool(raw.get("tls", True))
    secure = bool(raw.get("secure", False))
    if not tls and not secure:
        tls = True
    try:
        conns = int(raw.get("connsPerDevice") or DEFAULT_CONNS)
    except Exception:
        conns = DEFAULT_CONNS
    conns = min(64, max(1, conns))
    return {"port": port, "tlsDomain": domain, "adTag": tag, "tls": tls,
            "secure": secure, "connsPerDevice": conns}


def is_installed() -> bool:
    from . import svcoff
    if svcoff.is_off("mtproto"):
        return False  # turned off by the admin: never start it
    return UNIT_FILE.exists() and SCRIPT.exists() and ENABLED.exists()


def is_running(max_age: float = 10.0) -> bool:
    now = time.monotonic()
    if now - _active_cache[0] < max_age:
        return bool(_active_cache[1])
    try:
        active = _run(["systemctl", "is-active", "--quiet", UNIT], timeout=5).returncode == 0
    except Exception:
        active = False
    _active_cache[0], _active_cache[1] = now, active
    return active


# ── config ───────────────────────────────────────────────────────────────

def desired_from(users: list[dict]) -> dict[str, dict]:
    """{accountId: {secret, devices, username}} for the accounts that may connect."""
    out: dict[str, dict] = {}
    for u in users or []:
        acc = str(u.get("accountId") or "").strip()
        secret = str(u.get("secret") or u.get("password") or "").strip().lower()
        if not acc or acc == PLACEHOLDER or not _valid_secret(secret):
            continue
        try:
            devices = int(u.get("ipLimit") or 0)
        except Exception:
            devices = 0
        out[acc] = {
            "secret": secret,
            "devices": max(0, devices),
            "username": str(u.get("username") or "").strip(),
        }
    return out


def render_config(desired: dict[str, dict], settings: dict, placeholder: str) -> str:
    """mtprotoproxy config.py. An empty user list would make the proxy invent
    an all-zero public secret, so an unguessable placeholder user is kept."""
    users = {acc: d["secret"] for acc, d in sorted(desired.items())}
    if not users:
        users = {PLACEHOLDER: placeholder}
    per = int(settings.get("connsPerDevice") or DEFAULT_CONNS)
    conns = {acc: int(d["devices"]) * per for acc, d in sorted(desired.items())
             if int(d.get("devices") or 0) > 0}
    ips = {acc: int(d["devices"]) for acc, d in sorted(desired.items())
           if int(d.get("devices") or 0) > 0}
    lines = [
        "# Managed by the GRVPN node agent. Do not edit; the panel rewrites it.",
        "PORT = %d" % int(settings["port"]),
        "USERS = %r" % users,
        "MODES = %r" % {"classic": False, "secure": bool(settings["secure"]), "tls": bool(settings["tls"])},
        "TLS_DOMAIN = %r" % settings["tlsDomain"],
        "USER_MAX_TCP_CONNS = %r" % conns,
        "USER_MAX_UNIQUE_IPS = %r" % ips,
        "METRICS_PORT = %d" % METRICS_PORT,
        "METRICS_LISTEN_ADDR_IPV4 = '127.0.0.1'",
        "METRICS_LISTEN_ADDR_IPV6 = None",
        "METRICS_WHITELIST = ['127.0.0.1']",
        "STATS_PRINT_PERIOD = 86400",
    ]
    if settings.get("adTag"):
        lines.append("AD_TAG = %r" % settings["adTag"])
    return "\n".join(lines) + "\n"


def _write_conf(text: str) -> bool:
    """Write the config when it changed. True when the file was rewritten."""
    try:
        if CONF.exists() and CONF.read_text() == text:
            return False
    except Exception:
        pass
    CONF_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CONF.with_suffix(".tmp")
    tmp.write_text(text)
    os.chmod(tmp, 0o640)
    try:
        import grp
        os.chown(tmp, 0, grp.getgrnam("grvpn-mtproto").gr_gid)
    except Exception:
        pass
    tmp.replace(CONF)
    return True


def needs_restart(old: dict[str, dict], new: dict[str, dict]) -> bool:
    """A reload adds users or changes limits; removing one or changing a
    secret needs a restart so open connections of the old credential drop."""
    for acc, d in old.items():
        if acc not in new or new[acc]["secret"] != d["secret"]:
            return True
    return False


SERVICE_USER = "grvpn-mtproto"


def ensure_service_user() -> bool:
    """Recreate the proxy's system user/group when it is missing.

    The unit runs as ``grvpn-mtproto``; without that user systemd refuses every
    start with 217/USER. Older agents' SSH sweep deleted it, so servers updated
    from those builds lost it. Returns True when something was created."""
    import grp
    import pwd
    created = False
    try:
        grp.getgrnam(SERVICE_USER)
    except KeyError:
        _run(["groupadd", "--system", SERVICE_USER])
        created = True
    try:
        pwd.getpwnam(SERVICE_USER)
    except KeyError:
        _run(["useradd", "--system", "--no-create-home", "--home-dir", "/nonexistent",
              "--shell", "/usr/sbin/nologin", "-g", SERVICE_USER, SERVICE_USER])
        created = True
    if created:
        try:
            os.chown(CONF_DIR, 0, grp.getgrnam(SERVICE_USER).gr_gid)
            if CONF.exists():
                os.chown(CONF, 0, grp.getgrnam(SERVICE_USER).gr_gid)
        except Exception:  # noqa: BLE001
            pass
        _run(["systemctl", "reset-failed", UNIT])
    return created


def _sync(restart: bool) -> None:
    settings = _state["settings"]
    text = render_config(_desired, settings, _state["placeholder"])
    changed = _write_conf(text)
    if not is_running(max_age=0):
        ensure_service_user()
        _run(["systemctl", "start", UNIT], timeout=30)
    elif restart:
        _collect()  # keep the bytes moved since the last beat
        _run(["systemctl", "restart", UNIT], timeout=30)
    elif changed:
        _run(["systemctl", "reload", UNIT], timeout=15)
    _active_cache[0] = 0.0


_ENSURE_EVERY = 60.0
_last_ensure = [0.0]


def ensure_running(now: float | None = None) -> bool:
    """Start the installed proxy when it is not running.

    The unit only starts once ``config.py`` exists, and the agent wrote it only
    when a user list was pushed — so a server with no proxy accounts yet (or a
    proxy that stopped) stayed "Stopped" on the Telegram Proxy page forever.
    Called on every heartbeat; acts at most once a minute. Returns True when a
    start was attempted."""
    t = time.monotonic() if now is None else now
    if t - _last_ensure[0] < _ENSURE_EVERY:
        return False
    _last_ensure[0] = t
    if not is_installed() or is_running(max_age=0):
        return False
    with _lock:
        _load()
        ensure_service_user()
        _write_conf(render_config(_desired, _state["settings"], _state["placeholder"]))
        _run(["systemctl", "start", UNIT], timeout=30)
        _active_cache[0] = 0.0
    return True


def apply_users(users: list[dict], policy: dict | None = None) -> None:
    """Make the proxy's user list match exactly the servable accounts."""
    with _lock:
        _load()
        new = desired_from(users)
        old = dict(_desired)
        _desired.clear()
        _desired.update(new)
        for acc in [a for a in _prev if a not in new]:
            _prev.pop(acc, None)
            _since.pop(acc, None)
        if not is_installed():
            return
        # After an agent restart ``old`` is empty: compare with what the
        # running proxy was last given instead.
        if not old and isinstance(_state.get("served"), dict):
            old = {a: {"secret": v} for a, v in _state["served"].items()}
        _sync(needs_restart(old, new))
        _state["served"] = {a: d["secret"] for a, d in new.items()}
        _save()


# ── settings from the panel ──────────────────────────────────────────────

def _port_busy(port: int, own: int) -> bool:
    if port == own:
        return False
    reserved = set(RESERVED_TCP)
    for env in ("AGENT_PORT", "GRPC_PORT"):
        try:
            reserved.add(int(os.environ.get(env) or 0))
        except ValueError:
            pass
    if port in reserved:
        return True
    try:
        r = _run(["ss", "-Hltn", "sport = :%d" % port], timeout=5)
        return r.returncode == 0 and bool(r.stdout.strip())
    except Exception:
        return False


def _persist_port(port: int) -> None:
    try:
        text = ENV_FILE.read_text() if ENV_FILE.exists() else ""
        lines = [ln for ln in text.splitlines() if not ln.startswith("MTPROTO_PORT=")]
        lines.append('MTPROTO_PORT="%d"' % int(port))
        ENV_FILE.write_text("\n".join(lines) + "\n")
    except Exception:
        pass


def apply_settings(raw) -> list[str]:
    """Follow the panel's port / domain / ad tag. Returns what changed."""
    if not isinstance(raw, dict):
        return []
    with _lock:
        _load()
        cur = dict(_state["settings"])
        want = clean_settings(raw, fallback_port=cur["port"])
        if want["port"] != cur["port"] and _port_busy(want["port"], cur["port"]):
            print("[warn] mtproto: tcp %d is in use on this server, keeping %d"
                  % (want["port"], cur["port"]), flush=True)
            want["port"] = cur["port"]
        changed = [k for k in want if want[k] != cur.get(k)]
        if not changed:
            return []
        _state["settings"] = want
        _save()
        if not is_installed():
            return changed
        if "port" in changed:
            from .wg import _fw_open
            _fw_open(want["port"], cur["port"], proto="tcp", label="mtproto")
            _persist_port(want["port"])
        _sync(restart=True)
        print("[mtproto] settings applied: %s" % ", ".join(changed), flush=True)
        return changed


def public_info() -> dict:
    """What the panel needs to build links (never a secret)."""
    if not is_installed():
        return {}
    with _lock:
        _load()
        s = _state["settings"]
        return {"installed": True, "port": s["port"], "tlsDomain": s["tlsDomain"],
                "adTag": bool(s["adTag"]), "running": is_running(), "users": len(_desired)}


# ── usage ────────────────────────────────────────────────────────────────

_METRIC = re.compile(r'^mtprotoproxy_(user_octets_from|user_octets_to|user_connects_curr)\{user="((?:[^"\\]|\\.)*)"\}\s+([0-9.eE+-]+)\s*$')


def parse_metrics(text: str) -> dict[str, dict[str, int]]:
    """{user: {"from": n, "to": n, "curr": n}} from the Prometheus text."""
    out: dict[str, dict[str, int]] = {}
    key = {"user_octets_from": "from", "user_octets_to": "to", "user_connects_curr": "curr"}
    for line in (text or "").splitlines():
        m = _METRIC.match(line.strip())
        if not m:
            continue
        user = m.group(2).replace('\\"', '"')
        try:
            val = int(float(m.group(3)))
        except ValueError:
            continue
        out.setdefault(user, {"from": 0, "to": 0, "curr": 0})[key[m.group(1)]] = max(0, val)
    return out


def _fetch_metrics() -> str:
    with urllib.request.urlopen("http://127.0.0.1:%d/" % METRICS_PORT, timeout=3) as r:
        return r.read().decode("utf-8", "replace")


_last_live: dict[str, int] = {}


def _invocation() -> str:
    try:
        r = _run(["systemctl", "show", "-p", "InvocationID", "--value", UNIT], timeout=5)
        return (r.stdout or "").strip()
    except Exception:
        return ""


def _collect(text: str | None = None, invocation: str | None = None) -> None:
    """Move counter growth since the last read into ``_pending``.

    Counters are cumulative for one proxy process. A new systemd invocation
    means they restarted at zero; the same invocation after an agent restart
    resumes from the persisted last reading, so nothing is billed twice."""
    try:
        text = _fetch_metrics() if text is None else text
    except Exception:
        return
    inv = _invocation() if invocation is None else invocation
    if inv and inv != _state.get("invocation"):
        _state["invocation"] = inv
        _prev.clear()
    rows = parse_metrics(text)
    _last_live.clear()
    for acc, row in rows.items():
        if acc == PLACEHOLDER or acc not in _desired:
            continue
        _last_live[acc] = row["curr"]
        prev = _prev.get(acc)
        _prev[acc] = [row["from"], row["to"]]
        if prev is None:
            # A user the proxy started or reloaded with begins at zero.
            prev = [0, 0]
        d_up = row["from"] - prev[0] if row["from"] >= prev[0] else row["from"]
        d_dn = row["to"] - prev[1] if row["to"] >= prev[1] else row["to"]
        if d_up > 0 or d_dn > 0:
            p = _pending.setdefault(acc, [0, 0])
            p[0] += max(0, d_up)
            p[1] += max(0, d_dn)


def empty_sample() -> dict:
    return {"delta": {}, "down": {}, "up": {}, "online": [], "ips": {},
            "sessions": [], "upTotal": 0, "downTotal": 0}


def _client_ips(port: int) -> list[str]:
    try:
        r = _run(["ss", "-Htn", "state", "established", "sport = :%d" % port], timeout=5)
    except Exception:
        return []
    ips: list[str] = []
    for line in (r.stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        peer = parts[-1]
        ip = peer.rsplit(":", 1)[0].strip("[]")
        if ip.startswith("::ffff:"):
            ip = ip[7:]
        if ip and ip not in ("127.0.0.1", "::1") and ip not in ips:
            ips.append(ip)
    return ips


def sample(now: float | None = None, metrics_text: str | None = None,
           invocation: str | None = None) -> dict:
    """Per-account usage since the previous call, keyed by accountId.
    ``up`` is what the customer sent, ``down`` what they received."""
    out = empty_sample()
    if not is_installed():
        return out
    now = time.time() if now is None else now
    with _lock:
        _load()
        _collect(metrics_text, invocation)
        for acc, (up, dn) in list(_pending.items()):
            if up or dn:
                out["up"][acc] = up
                out["down"][acc] = dn
                out["delta"][acc] = up + dn
                out["upTotal"] += up
                out["downTotal"] += dn
        _pending.clear()
        _save()
        online = sorted(a for a, curr in _last_live.items() if curr > 0)
        for acc in list(_since):
            if acc not in online:
                _since.pop(acc, None)
        # Device IPs can only be told apart when one customer is connected.
        ips = _client_ips(int(_state["settings"]["port"])) if len(online) == 1 else []
        for acc in online:
            started = _since.setdefault(acc, now)
            out["online"].append(acc)
            if ips:
                out["ips"][acc] = list(ips)
            out["sessions"].append({
                "user": acc, "accountId": acc, "ip": ips[0] if ips else "",
                "protocol": "mtproto", "transport": "tcp",
                "service": "mtproto", "since": int(started),
            })
    return out

