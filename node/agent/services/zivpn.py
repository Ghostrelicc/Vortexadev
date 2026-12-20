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


def _listen_port(cfg: dict) -> int:
    value = str(cfg.get("listen") or "").rsplit(":", 1)[-1]
    port = int(value) if value.isdecimal() and len(value) <= 5 else 0
    return port if 0 < port <= 65535 else 0


def public_info() -> dict:
    from . import svcoff
    try:
        cfg = json.loads(CONFIG.read_text())
        port = _listen_port(cfg)
        if port:
            return {"port": port, "obfs": str(cfg.get("obfs") or "zivpn")[:128],
                    "ready": not svcoff.is_off("zivpn") and udp_listening(port)}
    except (OSError, ValueError, AttributeError):
        pass
    return {}


def _write_config(cfg: dict) -> None:
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=CONFIG.parent, delete=False, encoding="utf-8") as fh:
            tmp = pathlib.Path(fh.name)
            json.dump(cfg, fh, indent=2)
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
    subprocess.run(["systemctl", "restart", unit], check=True, timeout=20)


def stop() -> None:
    if unit := _service_unit():
        subprocess.run(["systemctl", "stop", unit], check=False, timeout=20)


def _ensure_udp(port: int, open_port) -> None:
    now = time.monotonic()
    last = _FW_CHECKED_AT.get(port)
    if last is None or now - last >= 60:
        open_port(port, 0, proto="udp", label="zivpn")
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
    if port is None:
        if run("-C", *jump):
            run("-D", *jump)
        return
    exempt = (_HOP_CHAIN, "-m", "socket", "--nowildcard", "-j", "RETURN")
    redirect = (_HOP_CHAIN, "-j", "REDIRECT", "--to-ports", str(port))
    if not (run("-C", *exempt) and run("-C", *redirect)):
        if run("-C", *jump):
            run("-D", *jump)
        run("-N", _HOP_CHAIN)
        if not run("-F", _HOP_CHAIN) or not run("-A", *exempt) or not run("-A", *redirect):
            return
    if not run("-C", *jump):
        run("-A", *jump)


def ensure_udp_health(active_users: bool) -> None:
    from . import svcoff, wg
    if svcoff.is_off("zivpn") or not CONFIG.exists():
        for binary in ("iptables", "ip6tables"):
            _repair_hop_rule(binary, None)
        _FW_CHECKED_AT.clear()
        return
    if not active_users or not is_installed():
        return
    with _CONFIG_LOCK:
        cfg = json.loads(CONFIG.read_text())
        port = _listen_port(cfg)
        if not port:
            return
        if udp_listening(port):
            _ensure_udp(port, wg._fw_open)


def set_obfs(value: str) -> bool:
    """Panel-wide ZIVPN OBFS password. One value is shared by every node so a
    client profile works on the whole fleet."""
    value = (value or "").strip()
    if not value or not CONFIG.exists():
        return False
    with _CONFIG_LOCK:
        try:
            cfg = json.loads(CONFIG.read_text())
        except (OSError, ValueError):
            return False
        if cfg.get("obfs") == value:
            return False
        from . import svcoff
        running = not svcoff.is_off("zivpn") and is_up()
        _write_config({**cfg, "obfs": value})
        if not running:
            return True
        try:
            restart()
            if port := _listen_port(cfg):
                if not wait_until_up(port=port):
                    raise RuntimeError(f"ZiVPN did not bind UDP port {port} after updating OBFS")
        except Exception:
            _write_config(cfg)
            restart()
            raise
        return True


def apply_users(users: list[dict], policy: dict | None = None) -> None:
    """Sync the password set and the node-level egress policy.

    ZIVPN is install-and-connect: it has no per-user routing table, so the
    panel's outbound choice for the ZIVPN plane is applied as the node's
    default egress (resolver + optional SOCKS/WARP upstream) and the rest of
    the policy (blocked ports / domains / torrent) is enforced by
    ``services.system_policy`` at the kernel level.
    """
    from . import svcoff, wg
    if svcoff.is_off("zivpn") or not CONFIG.exists() or not is_installed():
        if users:
            raise RuntimeError("ZiVPN is unavailable on this node")
        return
    with _CONFIG_LOCK:
        _apply_config(users, policy or {}, wg._fw_open)


def _apply_config(users: list[dict], policy: dict, open_port) -> None:
    original = json.loads(CONFIG.read_text())
    cfg = dict(original)
    port = _listen_port(cfg)
    if not port:
        raise ValueError("Invalid ZiVPN UDP listen port")
    auth = cfg.get("auth") if isinstance(cfg.get("auth"), dict) else {}
    cfg["auth"] = {**auth, "mode": "passwords", "config": _passwords(users, auth)}

    pol = policy or {}
    dns = (pol.get("dns") or {})
    resolvers = [s for s in (str(dns.get("primary") or "").strip(),
                             str(dns.get("secondary") or "").strip()) if s]
    if resolvers:
        cfg["resolver"] = resolvers[0]
        cfg["resolvers"] = resolvers

    # Outbound for the ZIVPN plane: panel policy byProtocol.zivpn, else the
    # node default. WARP-style outbounds expose a local SOCKS port.
    by_proto = ((pol.get("policy") or {}).get("byProtocol") or {})
    oid = by_proto.get("zivpn") or (pol.get("policy") or {}).get("default")
    upstream = ""
    if oid:
        for ob in pol.get("outbounds") or []:
            if str(ob.get("id")) != str(oid):
                continue
            conf = ob.get("config") or {}
            kind = str(ob.get("kind") or "")
            if kind in ("warp", "warp_cf"):
                upstream = "socks5://127.0.0.1:%d" % int(conf.get("port") or 40000)
            elif conf.get("address") and conf.get("port"):
                upstream = "socks5://%s:%s" % (conf.get("address"), conf.get("port"))
            break
    if upstream:
        cfg["outbound"] = upstream
    else:
        cfg.pop("outbound", None)

    _ensure_udp(port, open_port)
    changed = cfg != original
    if changed:
        _write_config(cfg)
    if changed or (users and not udp_listening(port)):
        try:
            restart()
            if users and not wait_until_up(port=port):
                raise RuntimeError(f"ZiVPN did not bind UDP port {port} after applying accounts")
        except Exception:
            if changed:
                _write_config(original)
                restart()
            raise
