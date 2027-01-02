import json
import pathlib
import secrets
import shutil
import subprocess
import tempfile
import time
from threading import RLock

CONFIG = pathlib.Path("/etc/zivpn/config.json")
_CONFIG_LOCK = RLock()
_FW_CHECKED_AT: dict[int, float] = {}
_HOP_CHAIN = "REIGNOVAX_ZIVPN"
_HOP_RANGE = "6000:19999"
# The bundled udp-zivpn binary decodes config.json into a strict Go struct:
# ``resolver`` is a serverConfigResolver object there, so a string value makes
# json5.Unmarshal fail and the daemon exits on startup. ``resolvers`` and
# ``outbound`` are legacy fields the binary does not apply. DNS/egress policy is
# enforced at the kernel level by services.system_policy instead.
_LEGACY_CONFIG_KEYS = ("resolver", "resolvers", "outbound")


def _sanitize_config(cfg: dict) -> dict:
    """Return a config copy without fields that break the bundled daemon."""
    clean = dict(cfg) if isinstance(cfg, dict) else {}
    for key in _LEGACY_CONFIG_KEYS:
        clean.pop(key, None)
    return clean


def _listen_port(cfg: dict) -> int:
    value = str(cfg.get("listen") or "").rsplit(":", 1)[-1]
    port = int(value) if value.isdecimal() and len(value) <= 5 else 0
    return port if 0 < port <= 65535 else 0


def public_info() -> dict:
    from . import svcoff
    try:
        cfg = json.loads(CONFIG.read_text())
        port = _listen_port(cfg) if isinstance(cfg, dict) else 0
        if port:
            return {"port": port, "obfs": str(cfg.get("obfs") or "zivpn")[:128],
                    "ready": not svcoff.is_off("zivpn") and udp_listening(port)}
    except (OSError, ValueError, AttributeError):
        pass
    # Report an explicit not-ready fact instead of an empty object so the panel
    # can tell "ZiVPN config is missing/invalid on this node" apart from "this
    # node has not checked in yet", and avoids advertising a dead endpoint.
    return {"ready": False}


def _write_config(cfg: dict) -> None:
    payload = _sanitize_config(cfg)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=CONFIG.parent, delete=False, encoding="utf-8") as fh:
            tmp = pathlib.Path(fh.name)
            json.dump(payload, fh, indent=2)
            fh.write("\n")
        tmp.replace(CONFIG)
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)


def _passwords(users: list[dict], current: dict) -> list[str]:
    values = sorted({str(u["password"]) for u in users if u.get("password")})
    if not values:
        old = current.get("config")
        sentinel = old[0] if isinstance(old, list) and old and isinstance(old[0], str) else ""
        values = [sentinel if sentinel.startswith("__grvpn_disabled_") else "__grvpn_disabled_" + secrets.token_hex(24)]
    return values if len(values) > 1 else values * 2


def _service_unit() -> str:
    first_loaded = ""
    for unit in ("zivpn.service", "grvpn-zivpn.service"):
        try:
            result = subprocess.run(["systemctl", "show", "-p", "LoadState", "-p", "ActiveState", "--value", unit],
                                    capture_output=True, text=True, timeout=5)
            states = result.stdout.splitlines()
            if "loaded" in states:
                first_loaded = first_loaded or unit
                if "active" in states:
                    return unit
        except (OSError, subprocess.SubprocessError):
            break
    return first_loaded


def is_up() -> bool:
    unit = _service_unit()
    if not unit:
        return False
    r = subprocess.run(["systemctl", "is-active", unit], capture_output=True, text=True, timeout=5)
    return r.stdout.strip() == "active"


def is_installed() -> bool:
    return bool(_service_unit())


def udp_listening(port: int) -> bool:
    try:
        result = subprocess.run(["ss", "-Hlunp", "sport = :%d" % port], capture_output=True, text=True, timeout=3)
        return result.returncode == 0 and any('("zivpn",' in line for line in result.stdout.splitlines())
    except (OSError, subprocess.SubprocessError):
        return False


def wait_until_up(timeout: float = 15.0, interval: float = 0.5, port: int = 0) -> bool:
    """Give systemd time to finish (re)starting zivpn after a restart."""
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        ready = udp_listening(port) if port else is_up()
        if ready:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(max(0.05, interval))


def restart() -> None:
    from . import svcoff
    if svcoff.is_off("zivpn"):
        return  # the admin turned ZIVPN off on this node
    unit = _service_unit()
    if not unit:
        raise RuntimeError("ZiVPN service is missing")
    # Clear a systemd start-limit latch left by a previous crash-looping config
    # (the invalid legacy resolver field used to make every restart fail here).
    subprocess.run(["systemctl", "reset-failed", unit], capture_output=True, timeout=10)
    subprocess.run(["systemctl", "restart", unit], check=True, timeout=20)


def stop() -> None:
    if unit := _service_unit():
        subprocess.run(["systemctl", "stop", unit], check=False, timeout=20)


def _ensure_udp(port: int, open_port) -> None:
    now = time.monotonic()
    last = _FW_CHECKED_AT.get(port)
    if last is None or now - last >= 60:
        open_port(port, 0, proto="udp", label="zivpn")
        # The ZiVPN app dials 6000-19999 by default; keep that UDP range open
        # too so a missing/racing redirect rule never silently drops packets.
        open_port(_HOP_RANGE, 0, proto="udp", label="zivpn hop")
        for binary in ("iptables", "ip6tables"):
            _repair_hop_rule(binary, port)
        _FW_CHECKED_AT.clear()
        _FW_CHECKED_AT[port] = now


def _repair_hop_rule(binary: str, port: int | None) -> None:
    if not shutil.which(binary):
        return

    def run(*args: str) -> bool:
        result = subprocess.run([binary, "-w", "2", "-t", "nat", *args], capture_output=True, timeout=5)
        return result.returncode == 0

    jump = ("PREROUTING", "-p", "udp", "--dport", _HOP_RANGE, "-m", "addrtype", "--dst-type", "LOCAL",
            "-m", "conntrack", "--ctstate", "NEW", "-j", _HOP_CHAIN)
    plain_jump = ("PREROUTING", "-p", "udp", "--dport", _HOP_RANGE, "-j", _HOP_CHAIN)
    if port is None:
        for rule in (jump, plain_jump):
            if run("-C", *rule):
                run("-D", *rule)
        run("-F", _HOP_CHAIN)
        return
    exempt = (_HOP_CHAIN, "-m", "socket", "--nowildcard", "-j", "RETURN")
    redirect = (_HOP_CHAIN, "-j", "REDIRECT", "--to-ports", str(port))
    if not (run("-C", *exempt) and run("-C", *redirect)):
        run("-N", _HOP_CHAIN)
        run("-F", _HOP_CHAIN)
        # --nowildcard keeps locally-originated traffic on its real port. Some
        # kernels/containers lack the socket match; the redirect must still be
        # installed in that case, otherwise the whole port range stays dead.
        run("-A", *exempt)
        if not run("-A", *redirect):
            return
    if not (run("-C", *jump) or run("-C", *plain_jump)):
        if not run("-A", *jump):
            run("-A", *plain_jump)


def ensure_udp_health(active_users: bool) -> None:
    from . import svcoff, wg
    if svcoff.is_off("zivpn") or not CONFIG.exists():
        for binary in ("iptables", "ip6tables"):
            _repair_hop_rule(binary, None)
        _FW_CHECKED_AT.clear()
        return
    if not is_installed():
        return
    with _CONFIG_LOCK:
        try:
            raw = json.loads(CONFIG.read_text())
        except (OSError, ValueError, AttributeError):
            return
        if not isinstance(raw, dict):
            return
        cfg = _sanitize_config(raw)
        port = _listen_port(cfg)
        if not port:
            return
        # Range redirect + firewall must exist whenever the service is
        # configured, even with zero active accounts or while the daemon is
        # restarting, because clients dial 6000-19999 from the first try.
        _ensure_udp(port, wg._fw_open)
        if raw != cfg:
            # Repair configs written by older agents (invalid resolver/outbound
            # keys) and clear the crash-loop latch so the daemon can bind again.
            _write_config(cfg)
            try:
                restart()
            except Exception:
                return
            if active_users:
                wait_until_up(port=port)


def set_obfs(value: str) -> bool:
    """Store the panel-wide ZIVPN OBFS value.

    The bundled udp-zivpn daemon ignores config.json's ``obfs`` field and
    always speaks its fixed built-in Salamander key, so updating this value
    must not bounce live client connections.
    """
    value = (value or "").strip()
    if not value or not CONFIG.exists():
        return False
    with _CONFIG_LOCK:
        try:
            raw = json.loads(CONFIG.read_text())
        except (OSError, ValueError, AttributeError):
            return False
        if not isinstance(raw, dict):
            return False
        cfg = _sanitize_config(raw)
        if cfg.get("obfs") == value and raw == cfg:
            return False
        _write_config({**cfg, "obfs": value})
        return True


def apply_users(users: list[dict], policy: dict | None = None) -> None:
    """Sync the password set and the node-level egress policy.

    ZIVPN is install-and-connect: it has no per-user routing table. The panel's
    blocked ports / domains / DoH / torrent / DNS / outbound policy is enforced
    by ``services.system_policy`` at the kernel level; the daemon config keeps
    only the fields the bundled udp-zivpn binary can decode and apply (writing
    resolver/outbound fields there made it abort on startup).
    """
    from . import svcoff, wg
    if svcoff.is_off("zivpn") or not CONFIG.exists() or not is_installed():
        if users:
            raise RuntimeError("ZiVPN is unavailable on this node")
        return
    with _CONFIG_LOCK:
        _apply_config(users, policy or {}, wg._fw_open)


def _apply_config(users: list[dict], policy: dict, open_port) -> None:
    raw = json.loads(CONFIG.read_text())
    if not isinstance(raw, dict):
        raise ValueError("Invalid ZiVPN config")
    original = _sanitize_config(raw)
    cfg = dict(original)
    port = _listen_port(cfg)
    if not port:
        raise ValueError("Invalid ZiVPN UDP listen port")
    auth = cfg.get("auth") if isinstance(cfg.get("auth"), dict) else {}
    cfg["auth"] = {**auth, "mode": "passwords", "config": _passwords(users, auth)}

    _ensure_udp(port, open_port)
    changed = cfg != original or raw != original
    if changed:
        _write_config(cfg)
    if changed or (users and not udp_listening(port)):
        try:
            restart()
            if users and not wait_until_up(port=port):
                raise RuntimeError(f"ZiVPN did not bind UDP port {port} after applying accounts")
        except Exception:
            if changed:
                # Restore the sanitized original, never an invalid legacy file.
                try:
                    _write_config(original)
                    restart()
                except Exception:
                    pass
            raise
