import json
import pathlib
import secrets
import shutil
import subprocess
import tempfile
import time
from threading import RLock

# Layout mirrors the official zahidbd2/udp-zivpn installer (zi.sh/zi2.sh) so a
# node looks and behaves the same whether ZiVPN was set up by our installer or
# theirs: same files, same cert subject, same systemd unit, same kernel buffers
# and the same NAT/ufw rules. The only difference is that the password list is
# owned by the panel (one password per account).
CONFIG = pathlib.Path("/etc/zivpn/config.json")
CERT = pathlib.Path("/etc/zivpn/zivpn.crt")
KEY = pathlib.Path("/etc/zivpn/zivpn.key")
UNIT = pathlib.Path("/etc/systemd/system/zivpn.service")
_CONFIG_LOCK = RLock()
_FW_CHECKED_AT: dict[int, float] = {}
_WARNED_AT: dict[str, float] = {}
_SYSCTL_CHECKED = False
_HOP_CHAIN = "REIGNOVAX_ZIVPN"
_HOP_RANGE = "6000:19999"
_DEFAULT_PORT = 5667
# Official config.json values.
_CERT_SUBJ = "/C=US/ST=California/L=Los Angeles/O=Example Corp/OU=IT Department/CN=zivpn"
_CERT_DAYS = "365"
_RMEM_MAX = 16777216
_WMEM_MAX = 16777216
# The bundled udp-zivpn binary ignores config.json's ``obfs`` field and always
# speaks its fixed built-in Salamander key.
_APP_OBFS = "hu``hqb`c"
# The bundled udp-zivpn binary decodes config.json into a strict Go struct:
# ``resolver`` is a serverConfigResolver object there, so a string value makes
# json5.Unmarshal fail and the daemon exits on startup. ``resolvers`` and
# ``outbound`` are legacy fields the binary does not apply. DNS/egress policy is
# enforced at the kernel level by services.system_policy instead.
_LEGACY_CONFIG_KEYS = ("resolver", "resolvers", "outbound")
_UNIT_BODY = """[Unit]
Description=zivpn VPN Server
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/etc/zivpn
ExecStart=/usr/local/bin/zivpn server -c /etc/zivpn/config.json
Restart=always
RestartSec=3
Environment=ZIVPN_LOG_LEVEL=info
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
"""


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
            return {"port": port, "obfs": _APP_OBFS,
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


def _warn_once(key: str, message: str, every: float = 3600.0) -> None:
    now = time.monotonic()
    last = _WARNED_AT.get(key)
    if last is not None and now - last < every:
        return
    _WARNED_AT[key] = now
    print("[warn] " + message, flush=True)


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


def _run(cmd: list[str], timeout: float = 10.0) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _ensure_unit() -> bool:
    """Install the official zivpn.service unit (User=root, caps, env, restart).

    The pre-official grvpn-zivpn.service unit is retired so only the vendor
    service can run. Returns True when systemd needs a restart of the daemon.
    """
    changed = False
    try:
        current = UNIT.read_text() if UNIT.exists() else ""
    except OSError:
        current = ""
    if current != _UNIT_BODY:
        UNIT.parent.mkdir(parents=True, exist_ok=True)
        UNIT.write_text(_UNIT_BODY)
        changed = True
    legacy = UNIT.parent / "grvpn-zivpn.service"
    try:
        legacy_present = legacy.exists()
    except OSError:
        legacy_present = False
    if legacy_present:
        _run(["systemctl", "disable", "--now", "grvpn-zivpn.service"], timeout=15)
        try:
            legacy.unlink()
        except OSError:
            pass
        changed = True
    if changed:
        _run(["systemctl", "daemon-reload"], timeout=20)
    return changed


def _ensure_sysctl() -> None:
    """Raise the kernel UDP buffers to the official 16 MiB minimum.

    Never lowers larger node tuning (the node installer sets 128 MiB), so this
    only repairs legacy nodes that still have the distribution defaults.
    """
    global _SYSCTL_CHECKED
    if _SYSCTL_CHECKED:
        return
    _SYSCTL_CHECKED = True
    if not shutil.which("sysctl"):
        return
    for key, want in (("net.core.rmem_max", _RMEM_MAX), ("net.core.wmem_max", _WMEM_MAX)):
        proc = pathlib.Path("/proc/sys/net/core/%s" % key.rsplit(".", 1)[-1])
        try:
            current = int(proc.read_text().strip())
        except (OSError, ValueError):
            current = 0
        if current >= want:
            continue
        # `sysctl -w` matches the official installer and takes effect even when
        # /etc/sysctl.d is not reloaded by systemd-sysctl.
        _run(["sysctl", "-w", "%s=%d" % (key, want)], timeout=5)


def _ensure_cert() -> bool:
    """Generate the official RSA-4096 self-signed cert when missing.

    Existing cert files are never replaced (pinned or admin-provided material
    must survive upgrades).
    """
    if CERT.exists() and KEY.exists() and CERT.stat().st_size > 0 and KEY.stat().st_size > 0:
        return False
    if not shutil.which("openssl"):
        _warn_once("cert-openssl", "ZiVPN certificate missing and openssl is not installed")
        return False
    try:
        CERT.parent.mkdir(parents=True, exist_ok=True)
        res = _run(["openssl", "req", "-new", "-newkey", "rsa:4096", "-days", _CERT_DAYS,
                    "-nodes", "-x509", "-subj", _CERT_SUBJ,
                    "-keyout", str(KEY), "-out", str(CERT)], timeout=120)
        if res.returncode != 0:
            _warn_once("cert-gen", "ZiVPN certificate generation failed: %s" % (res.stderr or res.stdout or "").strip())
            return False
        try:
            KEY.chmod(0o600)
        except OSError:
            pass
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        _warn_once("cert-gen", "ZiVPN certificate generation failed: %s" % exc)
        return False


def _default_iface() -> str:
    """Default-route interface, same lookup as the official installer."""
    if not shutil.which("ip"):
        return ""
    try:
        res = _run(["ip", "-4", "route", "show", "default"], timeout=5)
        for line in (res.stdout or "").splitlines():
            parts = line.split()
            if "dev" in parts:
                idx = parts.index("dev")
                if idx + 1 < len(parts):
                    return parts[idx + 1]
    except (OSError, subprocess.SubprocessError):
        pass
    return ""


def _iface_up(iface: str) -> bool:
    return bool(iface) and pathlib.Path("/sys/class/net/%s" % iface).exists()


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


def _dnat_rule(iface: str, port: int, hop: str = _HOP_RANGE) -> tuple[str, ...]:
    """Official rule: PREROUTING on the default iface, DNAT range -> listener."""
    return ("PREROUTING", "-i", iface, "-p", "udp", "--dport", hop,
            "-j", "DNAT", "--to-destination", ":%d" % port)


def _legacy_hop_rules() -> None:
    """Remove the pre-official REIGNOVAX_ZIVPN REDIRECT chain (any address)."""
    for binary in ("iptables", "ip6tables"):
        if not shutil.which(binary):
            continue

        def run(*args: str) -> bool:
            result = subprocess.run([binary, "-w", "2", "-t", "nat", *args], capture_output=True, timeout=5)
            return result.returncode == 0

        jump = ("PREROUTING", "-p", "udp", "--dport", _HOP_RANGE, "-m", "addrtype", "--dst-type", "LOCAL",
                "-m", "conntrack", "--ctstate", "NEW", "-j", _HOP_CHAIN)
        plain_jump = ("PREROUTING", "-p", "udp", "--dport", _HOP_RANGE, "-j", _HOP_CHAIN)
        for rule in (jump, plain_jump):
            while run("-C", *rule):
                if not run("-D", *rule):
                    break
        if run("-S", _HOP_CHAIN):
            run("-F", _HOP_CHAIN)
            run("-X", _HOP_CHAIN)


def _repair_hop_rule(binary: str, port: int | None) -> None:
    """Keep exactly one official PREROUTING DNAT (6000:19999 -> :port).

    Same rule the official installer adds with -A, but idempotent: duplicates
    and stale interface/port rules (including ours from earlier releases) are
    dropped first. IPv4-only, matching the vendor installer; the legacy
    REIGNOVAX_ZIVPN chain is retired on both binaries.
    """
    _legacy_hop_rules()
    if binary != "iptables" or not shutil.which(binary):
        return

    def run(*args: str) -> bool:
        result = subprocess.run([binary, "-w", "2", "-t", "nat", *args], capture_output=True, timeout=5)
        return result.returncode == 0

    try:
        listed = subprocess.run([binary, "-w", "2", "-t", "nat", "-S", "PREROUTING"],
                                capture_output=True, text=True, timeout=5)
        lines = listed.stdout.splitlines() if listed.returncode == 0 else []
    except (OSError, subprocess.SubprocessError):
        lines = []
    for line in lines:
        if not line.startswith("-A PREROUTING "):
            continue
        if ("--dport %s" % _HOP_RANGE) not in line or "DNAT" not in line:
            continue
        run("-D", *line.split()[1:])
    iface = _default_iface()
    if port is None or not iface or not _iface_up(iface):
        return
    if not run("-C", *_dnat_rule(iface, port)):
        run("-A", *_dnat_rule(iface, port))


def ensure_udp_health(active_users: bool) -> None:
    from . import svcoff, wg
    if svcoff.is_off("zivpn") or not CONFIG.exists():
        _repair_hop_rule("iptables", None)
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
        # Converge existing nodes onto the official layout without touching
        # live clients unless something actually changed.
        unit_changed = _ensure_unit()
        _ensure_sysctl()
        _ensure_cert()
        if unit_changed:
            try:
                restart()
            except Exception:
                pass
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
    # Keep the official config keys present (the daemon needs cert/key/obfs).
    cfg.setdefault("cert", str(CERT))
    cfg.setdefault("key", str(KEY))
    cfg.setdefault("obfs", "zivpn")
    # Existing nodes are repaired in place: official unit, buffers and cert.
    unit_changed = _ensure_unit()
    _ensure_sysctl()
    _ensure_cert()

    _ensure_udp(port, open_port)
    changed = cfg != original or raw != original or unit_changed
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
