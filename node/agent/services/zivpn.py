import json
import pathlib
import subprocess
import time

CONFIG = pathlib.Path("/etc/zivpn/config.json")


def is_up() -> bool:
    r = subprocess.run(["systemctl", "is-active", "zivpn"], capture_output=True, text=True)
    return r.stdout.strip() == "active"


def is_installed() -> bool:
    """True only when a zivpn unit actually exists on this node.

    Nodes provisioned without the ZIVPN plane have no unit, so `is-active`
    returns `inactive`/`unknown` forever. Treating that as a health failure
    made every safe-update abort with "health failed: zivpn".
    """
    try:
        r = subprocess.run(
            ["systemctl", "list-unit-files", "zivpn.service", "--no-legend"],
            capture_output=True, text=True, timeout=10,
        )
        return bool(r.stdout.strip())
    except Exception:
        pass
    # Only a leftover config file is NOT an installed plane: a node that once
    # had ZIVPN (or got a stray config) would otherwise fail every health
    # check forever because the unit it reports on does not exist.
    return False


def wait_until_up(timeout: float = 15.0, interval: float = 0.5) -> bool:
    """Give systemd time to finish (re)starting zivpn after a restart."""
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        if is_up():
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(max(0.05, interval))


def restart() -> None:
    from . import svcoff
    if svcoff.is_off("zivpn"):
        return  # the admin turned ZIVPN off on this node
    subprocess.run(["systemctl", "restart", "zivpn"], check=False)


def stop() -> None:
    subprocess.run(["systemctl", "stop", "zivpn"], check=False)


def set_obfs(value: str) -> bool:
    """Panel-wide ZIVPN OBFS password. One value is shared by every node so a
    client profile works on the whole fleet."""
    value = (value or "").strip()
    if not value or not CONFIG.exists():
        return False
    try:
        cfg = json.loads(CONFIG.read_text())
    except json.JSONDecodeError:
        return False
    if cfg.get("obfs") == value:
        return False
    cfg["obfs"] = value
    CONFIG.write_text(json.dumps(cfg, indent=2))
    restart()
    return True


def apply_users(users: list[dict], policy: dict | None = None) -> None:
    """Sync the password set and the node-level egress policy.

    ZIVPN is install-and-connect: it has no per-user routing table, so the
    panel's outbound choice for the ZIVPN plane is applied as the node's
    default egress (resolver + optional SOCKS/WARP upstream) and the rest of
    the policy (blocked ports / domains / torrent) is enforced by
    ``services.system_policy`` at the kernel level.
    """
    if not CONFIG.exists():
        return
    try:
        cfg = json.loads(CONFIG.read_text())
    except json.JSONDecodeError:
        return
    passwords = sorted({u["password"] for u in users if u.get("password")})
    cfg.setdefault("auth", {})["config"] = passwords or ["disabled"]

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

    CONFIG.write_text(json.dumps(cfg, indent=2))
    restart()
