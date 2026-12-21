"""Xray control surface on the node side."""
from __future__ import annotations
import json
import os
import tempfile
import re
import pathlib
import shutil
import subprocess
import threading
import time


# Xray must be able to set SO_MARK on the sockets it opens for speed-capped
# accounts (services/xray_config.py stamps `sockopt.mark`). SO_MARK needs
# CAP_NET_ADMIN, but the upstream xray unit runs as `nobody` with only
# CAP_NET_BIND_SERVICE, so the mark was silently dropped: tc never matched the
# account's traffic and a "2 Mbps" cap did nothing at all. This drop-in is
# written by node/install.sh, and re-applied here so nodes installed before the
# fix are healed by an agent update alone.
_XRAY_OVERRIDE_DIR = pathlib.Path("/etc/systemd/system/xray.service.d")
_XRAY_OVERRIDE = _XRAY_OVERRIDE_DIR / "99-autoscript-tuning.conf"
_XRAY_OVERRIDE_BODY = """[Service]
LimitNOFILE=1048576
LimitNPROC=65535
Restart=always
RestartSec=2
User=root
Group=root
UMask=0022
LogsDirectory=xray
LogsDirectoryMode=0755
ExecStartPre=+/usr/bin/install -d -m 0755 /var/log/xray
ExecStartPre=+/usr/bin/touch /var/log/xray/access.log /var/log/xray/error.log
ExecStartPre=+/usr/bin/chmod 0600 /var/log/xray/access.log /var/log/xray/error.log
ReadWritePaths=/var/log/xray
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW
NoNewPrivileges=false
"""

# A drop-in is worthless without a base unit. Nodes where xray was installed by
# hand, where the official installer only dropped the binary, or where the unit
# file was removed by an uninstall/upgrade end up with a working `xray` binary
# and `Unit xray.service could not be found` — nothing ever starts it again and
# the panel raises "Service down: xray". The agent owns the base unit too.
_XRAY_UNIT = pathlib.Path("/etc/systemd/system/xray.service")
_XRAY_UNIT_ALT = (
    pathlib.Path("/lib/systemd/system/xray.service"),
    pathlib.Path("/usr/lib/systemd/system/xray.service"),
)
_XRAY_UNIT_BODY = """[Unit]
Description=Xray Service
Documentation=https://github.com/xtls
After=network.target nss-lookup.target

[Service]
Type=simple
ExecStart=/usr/local/bin/xray run -config /usr/local/etc/xray/config.json
Restart=always
RestartSec=2
RestartPreventExitStatus=23
LimitNPROC=65535
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
"""


def ensure_unit() -> bool:
    """Recreate xray.service when systemd has no unit for it. True when written."""
    if not shutil.which("xray"):
        return False
    subprocess.run(["systemctl", "unmask", "xray"], capture_output=True, check=False)
    if _XRAY_UNIT.exists() or any(p.exists() for p in _XRAY_UNIT_ALT):
        return False
    try:
        _XRAY_UNIT.write_text(_XRAY_UNIT_BODY)
        os.chmod(_XRAY_UNIT, 0o644)
    except Exception as e:
        print("[warn] xray: could not create systemd unit: %s" % e, flush=True)
        return False
    subprocess.run(["systemctl", "daemon-reload"], check=False)
    subprocess.run(["systemctl", "enable", "xray"], capture_output=True, check=False)
    print("[info] xray: systemd unit was missing — recreated", flush=True)
    return True


def ensure_privileges() -> bool:
    """Make sure xray runs with CAP_NET_ADMIN. True when the unit changed."""
    ensure_log_paths()
    if os.geteuid() != 0 or not shutil.which("systemctl"):
        return False
    changed = ensure_unit()
    try:
        current = _XRAY_OVERRIDE.read_text() if _XRAY_OVERRIDE.exists() else ""
        if current != _XRAY_OVERRIDE_BODY:
            _XRAY_OVERRIDE_DIR.mkdir(parents=True, exist_ok=True)
            _XRAY_OVERRIDE.write_text(_XRAY_OVERRIDE_BODY)
            changed = True
    except Exception as e:
        print("[warn] xray: could not apply CAP_NET_ADMIN override: %s" % e, flush=True)
        return False
    # Always reload. A previous agent can be killed after writing the drop-in
    # but before daemon-reload; treating an identical file as proof that PID 1
    # has loaded it leaves Xray running as upstream `nobody` indefinitely.
    subprocess.run(["systemctl", "daemon-reload"], check=False)
    return changed



LOG_DIR = pathlib.Path("/var/log/xray")
LOG_FILES = ("access.log", "error.log")


def ensure_log_paths() -> None:
    """Guarantee Xray can open its log files.

    Xray refuses to start with "failed to initialize access logger > open
    /var/log/xray/access.log: permission denied" whenever the directory or the
    log files are missing, or owned root-only while xray still runs as
    `nobody` (nodes installed before the CAP_NET_ADMIN override). The janitor
    in services/logclean.py truncates these files. Keep the two non-sensitive
    service logs writable even during the short legacy-user repair window;
    VPN accounts have no shell access to the host.
    """
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        os.chmod(LOG_DIR, 0o755)
    except Exception:
        return
    for name in LOG_FILES:
        p = LOG_DIR / name
        try:
            if not p.exists():
                p.touch()
            os.chmod(p, 0o666)
        except Exception:
            continue


def is_up() -> bool:
    r = subprocess.run(["systemctl", "is-active", "xray"], capture_output=True, text=True)
    return r.stdout.strip() == "active"


def wait_until_up(timeout: float = 12.0, interval: float = 0.5) -> bool:
    """Allow systemd's Restart=always policy to complete after a restart.

    Xray may briefly pass through activating/auto-restart while binding all
    listeners. A one-shot is-active check during that window falsely reports a
    failed update even though Xray becomes active and serves users moments later.
    """
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        if is_up():
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(max(0.05, interval))


def restart() -> None:
    from . import svcoff
    if svcoff.is_off("xray"):
        return  # the admin turned Xray off on this node
    ensure_privileges()
    ensure_log_paths()
    # `restart` alone leaves a disabled unit stopped across reboots, which is
    # how a node comes back from a reboot with xray permanently down.
    subprocess.run(["systemctl", "enable", "xray"], capture_output=True, check=False)
    # A bad config can exhaust systemd's start burst while the panel is still
    # applying a policy. Clear that latch before restarting a config we have
    # already validated, so a later valid push can recover Xray immediately.
    subprocess.run(["systemctl", "reset-failed", "xray"], capture_output=True, check=False)
    subprocess.run(["systemctl", "restart", "xray"], check=False)


def repair_startup() -> None:
    """Repair legacy units/logs during every agent boot and revive Xray if needed."""
    changed = ensure_privileges()
    ensure_log_paths()
    # Configs written by older installs (or by hand) can be missing the stats
    # plumbing entirely. Without it Xray answers the stats API but reports no
    # `user>>>` counters, so every account's usage stays 0 forever while the
    # node looks perfectly healthy.
    changed = ensure_stats_config() or changed
    from . import svcoff
    if svcoff.is_off("xray"):
        return
    if changed or not is_up():
        subprocess.run(["systemctl", "enable", "xray"], capture_output=True, check=False)
        subprocess.run(["systemctl", "restart", "xray"], check=False)


CFG_PATH = pathlib.Path("/usr/local/etc/xray/config.json")


def ensure_stats_config(restart_if_changed: bool = False) -> bool:
    """Guarantee per-user accounting exists in the ON-DISK Xray config.

    Requires four things, all of which older configs may lack:
      * top-level `"stats": {}`
      * `"api"` with StatsService (+ the loopback `api-in` inbound and the
        routing rule that feeds it)
      * `policy.levels."0"/"1".statsUserUplink/statsUserDownlink`

    Returns True when the file was modified. Idempotent and never raises.
    """
    import json

    try:
        if not CFG_PATH.exists():
            return False
        cfg = json.loads(CFG_PATH.read_text() or "{}")
        if not isinstance(cfg, dict):
            return False
    except Exception:
        return False

    dirty = False

    if not isinstance(cfg.get("stats"), dict):
        cfg["stats"] = {}
        dirty = True

    api = cfg.get("api")
    services = list((api or {}).get("services") or []) if isinstance(api, dict) else []
    if not isinstance(api, dict) or "StatsService" not in services:
        merged = sorted(set(services) | {"HandlerService", "StatsService"})
        cfg["api"] = {"tag": "api", "services": merged}
        dirty = True

    policy = cfg.get("policy")
    if not isinstance(policy, dict):
        policy = {}
        cfg["policy"] = policy
        dirty = True
    levels = policy.get("levels")
    if not isinstance(levels, dict):
        levels = {}
        policy["levels"] = levels
        dirty = True
    for lvl in ("0", "1"):
        level = levels.get(lvl)
        if not isinstance(level, dict):
            level = {}
            levels[lvl] = level
        for flag in ("statsUserUplink", "statsUserDownlink"):
            if level.get(flag) is not True:
                level[flag] = True
                dirty = True
        if not level.get("bufferSize"):
            level["bufferSize"] = 4096
            dirty = True

    inbounds = cfg.get("inbounds")
    if isinstance(inbounds, list) and not any(
        isinstance(i, dict) and i.get("tag") == "api-in" for i in inbounds
    ):
        inbounds.insert(0, {
            "tag": "api-in",
            "listen": "127.0.0.1",
            "port": 10085,
            "protocol": "dokodemo-door",
            "settings": {"address": "127.0.0.1", "port": 10085, "network": "tcp"},
        })
        dirty = True

    routing = cfg.get("routing")
    if not isinstance(routing, dict):
        routing = {}
        cfg["routing"] = routing
        dirty = True
    rules = routing.get("rules")
    if not isinstance(rules, list):
        rules = []
        routing["rules"] = rules
        dirty = True
    if not any(
        isinstance(r, dict) and r.get("outboundTag") == "api" and "api-in" in (r.get("inboundTag") or [])
        for r in rules
    ):
        rules.insert(0, {"type": "field", "inboundTag": ["api-in"], "outboundTag": "api"})
        dirty = True

    if not dirty:
        return False

    try:
        tmp = CFG_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cfg, indent=2) + "\n")
        tmp.replace(CFG_PATH)
    except Exception:
        return False
    print("[info] xray config repaired: per-user stats accounting enabled", flush=True)
    if restart_if_changed:
        restart()
    return True


def stop() -> None:
    subprocess.run(["systemctl", "stop", "xray"], check=False)



STATS_API = "127.0.0.1:10085"


# Emails removed from the LIVE instance by drop_users(). The generated config
# on disk may still list them (it is rewritten from the servable set only when
# the panel pushes), so a user that comes back — quota topped up, renewed,
# ban lifted — could stay invisible to xray-core forever because
# `xray_config.write` reported "nothing changed" and no restart happened.
# Tracking the live removals lets apply_users() force one restart to heal that.
_live_dropped: set[str] = set()


def _emails_for(names, users: list[dict] | None = None) -> set[str]:
    """Resolve pushed account labels to the identity Xray meters (accountId).

    Blocked accounts arrive keyed by USERNAME, while the generated config keys
    every client by `accountId`. Removing by username matched nothing, so an
    expired / over-quota account kept passing traffic on the live instance
    until the next config rewrite.
    """
    by_name: dict[str, str] = {}
    for u in users or []:
        name = str((u or {}).get("username") or "").strip()
        acc = str((u or {}).get("accountId") or "").strip()
        if name and acc:
            by_name[name] = acc
    out: set[str] = set()
    for raw in names or []:
        label = str(raw or "").strip()
        if not label:
            continue
        out.add(label)
        if by_name.get(label):
            out.add(by_name[label])
    return out


def drop_users(names, users: list[dict] | None = None) -> None:
    """Kick users out of the RUNNING Xray instance immediately.

    Rewriting the config and restarting also removes them, but that costs a
    reload (and drops everyone else's sessions). The gRPC handler API removes
    a single email from every managed inbound in a few milliseconds, so a
    just-expired / over-quota account stops passing traffic at once.
    """
    if not shutil.which("xray"):
        return
    from . import xray_config
    tags = [f"{proto}-{kind}" for proto in xray_config.PROTOS for kind in xray_config.KINDS]
    for email in _emails_for(names, users):
        for tag in tags:
            subprocess.run(
                ["xray", "api", "rmu", f"--server={STATS_API}", f"-tag={tag}", email],
                capture_output=True, text=True, timeout=3, check=False,
            )
        _live_dropped.add(email)


def _port_owner(port: int) -> str:
    try:
        out = subprocess.run(["ss", "-ltnpH", f"sport = :{port}"], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return ""
    if not out.strip():
        return ""
    m = re.search(r'users:\(\("([^"]+)"', out)
    return m.group(1) if m else "unknown"


def _open_port(port: int) -> None:
    cmds: list[list[str]] = []
    if shutil.which("ufw"):
        cmds.append(["ufw", "allow", f"{port}/tcp", "comment", "grvpn-config"])
    elif shutil.which("firewall-cmd"):
        cmds += [["firewall-cmd", "--permanent", f"--add-port={port}/tcp"], ["firewall-cmd", "--reload"]]
    elif shutil.which("iptables"):
        if subprocess.run(["iptables", "-C", "INPUT", "-p", "tcp", "--dport", str(port), "-j", "ACCEPT"],
                          capture_output=True, timeout=5).returncode != 0:
            cmds.append(["iptables", "-I", "INPUT", "-p", "tcp", "--dport", str(port), "-j", "ACCEPT"])
    for c in cmds:
        try:
            subprocess.run(c, capture_output=True, timeout=15)
        except Exception:
            pass


_opened_ports: set[int] = set()


def open_direct_ports(ports: dict) -> None:
    from .wg import _fw_open
    public = [*ports["tls"], ports["vmessTls"], ports.get("directTls"), ports.get("directRealityTcp")]
    for port in public:
        if port in (2443, 2444, 2445, 2446, 2447, 2448, 2449, 2450) and port not in _opened_ports:
            _fw_open(port, 0, proto="tcp", label="xray")
            _opened_ports.add(port)
last_config_warnings: list[str] = []
CONFIG_STATUS_PATH = pathlib.Path("/var/lib/autoscript-node/xray-config-status.json")


def _load_config_status() -> list[dict]:
    try:
        rows = json.loads(CONFIG_STATUS_PATH.read_text(encoding="utf-8"))
        return [row for row in rows[:100] if isinstance(row, dict)] if isinstance(rows, list) else []
    except (OSError, ValueError):
        return []


last_config_status: list[dict] = _load_config_status()


def _store_config_status(rows: list[dict]) -> None:
    path = None
    try:
        CONFIG_STATUS_PATH.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=CONFIG_STATUS_PATH.parent, delete=False) as file:
            path = pathlib.Path(file.name)
            json.dump(rows[:100], file)
        path.replace(CONFIG_STATUS_PATH)
    except OSError:
        if path is not None:
            path.unlink(missing_ok=True)


def _ensure_reality(policy: dict) -> None:
    if not any(str(c.get("security")) == "reality" for c in policy.get("customConfigs") or [] if isinstance(c, dict)):
        return
    try:
        from . import reality, xray_config
        if xray_config.reality_settings():
            return
        names = [n for c in policy.get("customConfigs") or [] if isinstance(c, dict) for n in (c.get("realityServerNames") or [])]
        reality.ensure_env(str(names[0]) if names else "www.cloudflare.com")
    except Exception as e:
        print(f"[warn] reality keys not generated: {type(e).__name__}", flush=True)


def _filter_custom_ports(policy: dict | None) -> dict | None:
    if not policy or not policy.get("customConfigs"):
        _pending_status.clear()
        return policy
    from . import xray_config
    _ensure_reality(policy)
    cfgs, errors = xray_config.custom_configs_detailed(policy)
    keep: list[dict] = []
    for c in cfgs:
        fallback_ports = [rule["port"] for rule in c["advancedTransport"].get("inbound", {}).get("fallbacks", []) if "port" in rule]
        unavailable = next((port for port in fallback_ports if _port_owner(port) != "nginx"), None)
        if unavailable is not None:
            errors[c["id"]] = f"Fallback port {unavailable} must belong to a running Nginx listener"
            continue
        if not c.get("shared"):
            owner = _port_owner(c["port"])
            if owner and owner != "xray" and not (owner == "nginx" and c.get("directFrontend")):
                errors[c["id"]] = f"config {c.get('name') or c['id']!r}: port {c['port']} is in use by {owner}"
                continue
            if c["port"] not in _opened_ports:
                _open_port(c["port"])
                _opened_ports.add(c["port"])
        keep.append(c)
    for w in errors.values():
        print(f"[warn] custom config skipped: {w}", flush=True)
    last_config_warnings[:] = list(errors.values())
    _pending_status[:] = [
        {"id": str(c.get("id")), "rev": int(c.get("updatedAt") or 0), "error": errors.get(str(c.get("id")), "")}
        for c in policy.get("customConfigs") or [] if isinstance(c, dict) and c.get("enabled", True)
    ]
    return {**policy, "customConfigs": keep}


_pending_status: list[dict] = []


def _finalize_status(ok: bool, err: str = "") -> None:
    from . import xray_config
    build_errors = dict(xray_config.LAST_BUILD_ERRORS)
    out = []
    for s in _pending_status:
        e = s["error"] or build_errors.get(s["id"], "") or ("" if ok else err or "xray rejected the config")
        out.append({**s, "error": e, "ok": not e})
    if out != last_config_status:
        last_config_status[:] = out
        _store_config_status(out)
    last_config_warnings[:] = [x["error"] for x in out if x["error"]]


POLICY_SNAPSHOT = pathlib.Path("/usr/local/etc/xray/policy.json")

def profile_check(body: dict) -> dict:
    from . import nginx, xray_config

    if "findPortAbove" in body:
        threshold = body["findPortAbove"]
        if type(threshold) is not int or not 1 <= threshold < 65535:
            return {"ok": False, "error": "Enter a port between 1 and 65534"}
        try:
            sockets = subprocess.run(["ss", "-Hltn"], capture_output=True, text=True, timeout=5, check=True)
            occupied = {int(match[1]) for line in sockets.stdout.splitlines()
                        if len(parts := line.split()) >= 4
                        and (match := re.search(r":(\d+)$", parts[-2]))}
        except (OSError, subprocess.SubprocessError):
            return {"ok": False, "error": "Could not read the node’s listening ports"}
        reserved = body.get("occupiedPorts")
        if isinstance(reserved, list):
            occupied.update(port for port in reserved[:4096] if type(port) is int)
        candidate = next((port for port in range(max(threshold + 1, 1024), 65536) if port not in occupied), None)
        return {"ok": True, "port": candidate} if candidate else {"ok": False, "error": "No free port above that value"}

    profile = body.get("profile")
    if not isinstance(profile, dict) or type(profile.get("port")) is not int:
        return {"ok": True, "ready": False, "errors": ["Invalid profile"]}
    cid, port = profile.get("id"), profile["port"]
    if not isinstance(cid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", cid) or not 1 <= port <= 65535:
        return {"ok": True, "ready": False, "errors": ["Invalid profile ID or port"]}
    try:
        policy = json.loads(POLICY_SNAPSHOT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        policy = {}
    try:
        users = json.loads(POLICY_SNAPSHOT.with_name("users.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        users = []
    try:
        live = json.loads(CFG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        live = {}
    saved = [item for item in policy.get("customConfigs", []) if isinstance(item, dict) and item.get("id") != cid]
    prior = next((item for item in policy.get("customConfigs", []) if isinstance(item, dict) and item.get("id") == cid), {})
    for key in ("vlessDecryption", "echServerKey", "realityMldsaSeed"):
        if profile.get(key) == "__stored__":
            profile[key] = prior.get(key, "")
    errors = []
    compiled, invalid = xray_config.custom_configs_detailed({**policy, "customConfigs": [*saved, profile]})
    if cid in invalid:
        errors.append(invalid[cid])
    selected = next((item for item in compiled if item["id"] == cid), None)
    if selected and not selected.get("shared"):
        owner = _port_owner(port)
        current = any(item.get("tag") == f"cfg-{cid}" and item.get("port") == port for item in live.get("inbounds", []))
        if owner and (owner != "xray" or not current) and not (owner == "nginx" and selected.get("directFrontend")):
            errors.append(f"Port {port} is in use by {owner}. Enter another port or skip this node.")
    routes = []
    if selected:
        if selected.get("directFrontend"):
            try:
                nginx.check_managed_ports({port})
                routes.append({"match": "Exclusive Xray listener", "target": f"0.0.0.0:{port}"})
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                errors.append(str(error))
        elif selected.get("nginxShared"):
            routes.append({"match": f"Nginx :{port}{selected['path']}", "target": f"127.0.0.1:{selected['listenPort']}"})
        try:
            nginx.profile_routes(compiled)
        except ValueError as error:
            errors.append(str(error))
        for rule in selected["advancedTransport"].get("inbound", {}).get("fallbacks", []):
            target = next((item for item in compiled if item["id"] == rule.get("profile")), None)
            target_port = target["port"] if target else rule.get("port")
            if rule.get("port") is not None and _port_owner(target_port) != "nginx":
                errors.append(f"Fallback port {target_port} must belong to a running Nginx listener.")
            routes.append({"match": " · ".join(rule[key] for key in ("name", "alpn", "path") if rule.get(key)) or "Default",
                           "target": f"127.0.0.1:{target_port}" if target_port else "Missing profile"})
    nginx_ok, nginx_error = nginx.config_valid()
    if not nginx_ok:
        errors.append("Nginx configuration check failed: " + nginx_error)
    if selected and not errors:
        if selected["advancedTransport"].get("inbound", {}).get("reverseProxy") and not any(cid in u.get("configIds", []) for u in users):
            users = [*users, {"username": "profile-check", "uuid": "00000000-0000-4000-8000-000000000001", "protocol": "vless", "configIds": [cid]}]
        validation = {}
        config = xray_config.build(users, {**policy, "customConfigs": [*saved, profile]}, build_errors=validation)
        if cid in validation:
            errors.append(validation[cid])
        else:
            with tempfile.NamedTemporaryFile(suffix=".json", mode="w", encoding="utf-8", delete=False) as file:
                test_file = pathlib.Path(file.name)
                json.dump(config, file)
            try:
                valid, detail = config_valid(test_file)
                if not valid:
                    errors.append("Xray configuration check failed: " + detail)
            finally:
                test_file.unlink(missing_ok=True)
    return {"ok": True, "ready": not errors, "errors": errors, "routes": routes}


def config_valid(path: "pathlib.Path | str | None" = None, *, asset_dir: pathlib.Path | None = None) -> tuple[bool, str]:
    """`xray run -test` on a config file. (True, "") when Xray accepts it."""
    if not shutil.which("xray"):
        return True, ""
    try:
        env = {**os.environ, "XRAY_LOCATION_ASSET": str(asset_dir)} if asset_dir else None
        r = subprocess.run(["xray", "run", "-test", "-config", str(path or CFG_PATH)],
                           capture_output=True, text=True, timeout=30, check=False, env=env)
    except Exception as e:  # noqa: BLE001
        return False, str(e)
    return r.returncode == 0, (r.stderr or r.stdout or "").strip()[-1200:]


def write_safe(users: list[dict]) -> bool:
    """Write the core managed inbounds (no policy extras) when they validate.

    Returns True when a validated safe config is now on disk."""
    import json
    from . import xray_config
    try:
        cfg = xray_config.build(users or [], {})
        tmp = CFG_PATH.with_suffix(".safe.json")
        tmp.write_text(json.dumps(cfg, indent=2))
        ok, _ = config_valid(tmp)
        if not ok:
            # A bad account entry is the last suspect — keep the listeners up
            # with no clients rather than leaving every path dead.
            cfg = xray_config.build([], {})
            tmp.write_text(json.dumps(cfg, indent=2))
            ok, _ = config_valid(tmp)
        if ok:
            tmp.replace(CFG_PATH)
        else:
            tmp.unlink(missing_ok=True)
        return ok
    except Exception:
        return False


def apply_users(users: list[dict], policy: dict | None = None, *, keep_previous: bool = False) -> None:
    """Master pushes the full user set. We rebuild the node's Xray config with
    every managed inbound (ws / xhttp / httpupgrade for vmess, vless, trojan)
    and place each user only on the transports the panel granted, then reload
    only when something actually changed."""
    from . import nginx, svcoff, xray_config

    if not shutil.which("xray") or svcoff.is_off("xray"):
        _pending_status[:] = [
            {"id": str(c["id"]), "rev": int(c.get("updatedAt") or 0), "error": "Xray is disabled or unavailable on this node"}
            for c in (policy or {}).get("customConfigs") or []
            if isinstance(c, dict) and c.get("id") and c.get("enabled", True)
        ]
        _finalize_status(False)
        if (policy or {}).get("xrayRuleSet"):
            raise RuntimeError("Xray is disabled or unavailable on this node")
        return

    policy = _filter_custom_ports(policy)

    # Never replace a working runtime configuration with an invalid outbound
    # (most commonly a malformed WARP/WireGuard profile). Validate the exact
    # generated JSON before systemd sees it; otherwise Restart=always burns
    # through StartLimitBurst and leaves the entire node's Xray service down.
    previous: str | None = None
    try:
        previous = CFG_PATH.read_text() if CFG_PATH.exists() else None
    except Exception:
        pass
    # REALITY keys are generated once on first use (0600 file); without them
    # the :443 REALITY chain is never built. Domain = the node's VPN domain.
    try:
        from . import reality as _reality
        _env = xray_config._env_values()
        _name = (_env.get("VPN_DOMAIN") or os.environ.get("VPN_DOMAIN") or _env.get("DOMAIN") or "").strip()
        if not _name:
            try:
                import json as _json
                _name = str(_json.loads(pathlib.Path("/var/lib/autoscript-node/install-complete.json").read_text()).get("vpnDomain") or "")
            except Exception:
                _name = ""
        if _name:
            _reality.ensure_env(_name)
    except Exception as _e:
        print(f"[warn] reality key setup skipped: {_e}", flush=True)
    open_direct_ports(xray_config.front_ports())
    profiles, _ = xray_config.custom_configs_detailed(policy)
    changed = False
    port_change = False
    returning = _emails_for(
        [str((u or {}).get("username") or "") for u in users or []], users
    ) & _live_dropped

    def validate_candidate(path):
        if profiles:
            valid, detail = nginx.config_valid()
            if not valid:
                return False, "Nginx configuration check failed: " + detail
        return config_valid(path)

    def validate_takeover():
        nginx_ok, nginx_detail = nginx.config_valid()
        if not nginx_ok:
            raise ValueError("Nginx configuration check failed: " + nginx_detail)
        validation = {}
        config = xray_config.build(users or [], policy or {}, build_errors=validation)
        if validation:
            raise ValueError(next(iter(validation.values())))
        with tempfile.NamedTemporaryFile(suffix=".json", mode="w", encoding="utf-8", delete=False) as file:
            candidate = pathlib.Path(file.name)
            json.dump(config, file)
        try:
            valid, detail = config_valid(candidate)
            if not valid:
                raise ValueError(detail or "Xray rejected the port change")
        finally:
            candidate.unlink(missing_ok=True)

    try:
        with nginx.stage_managed_ports(profiles, _port_owner, validate_takeover) as port_change:
            with nginx.stage_profile_routes(profiles):
                changed = xray_config.write(users or [], policy or {}, validate=validate_candidate)
                if ensure_privileges() or changed or returning or not is_up():
                    restart()
                    if not wait_until_up():
                        raise RuntimeError("Xray did not start after applying the configuration")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        detail = str(error)
        _finalize_status(False, detail[-300:])
        if previous is not None and changed:
            CFG_PATH.write_text(previous, encoding="utf-8")
            restart()
        elif previous is None and not keep_previous and write_safe(users or []):
            restart()
            raise RuntimeError("Xray is serving the fallback configuration: " + detail[-400:]) from error
        if port_change:
            nginx.restart()
        raise RuntimeError("Profile configuration rejected: " + detail[-1200:]) from error
    for path, payload in ((POLICY_SNAPSHOT.with_name("users.json"), users or []), (POLICY_SNAPSHOT, policy or {})):
        pending = None
        try:
            with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as handle:
                pending = pathlib.Path(handle.name)
                json.dump(payload, handle, indent=2)
            pending.replace(path)
        except OSError:
            if pending is not None:
                pending.unlink(missing_ok=True)
    _live_dropped.difference_update(returning)
    _finalize_status(True)


# ── version management ──────────────────────────────────────────────────
# The panel can pin any released Xray-core version per node (upgrade or
# downgrade). We reuse the official install-release.sh installer, which
# accepts `--version vX.Y.Z`, then restart and report back.

def version() -> str:
    """Currently installed Xray-core version, e.g. '26.3.27' ('' if absent)."""
    if not shutil.which("xray"):
        return ""
    r = subprocess.run(["xray", "version"], capture_output=True, text=True)
    head = (r.stdout or "").strip().splitlines()
    if not head:
        return ""
    parts = head[0].split()
    # "Xray 26.3.27 (Xray, Penetrates Everything.) ..."
    return parts[1].lstrip("v") if len(parts) > 1 else ""


def list_versions(limit: int = 30) -> list[str]:
    """Recent released versions from the GitHub API (best effort)."""
    import json
    import urllib.request
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/XTLS/Xray-core/releases?per_page=%d" % limit,
            headers={"User-Agent": "grvpn-node", "Accept": "application/vnd.github+json"},
        )
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8", "ignore"))
        return [str(r.get("tag_name", "")).lstrip("v") for r in data if r.get("tag_name")]
    except Exception:
        return []


def vlessenc() -> dict:
    """Generate VLESS Encryption client/server token pairs with this node's
    Xray binary (`xray vlessenc`). Every pair the command prints is returned;
    the preferred choice is the post-quantum ML-KEM-768 pair when present."""
    import re
    if not shutil.which("xray"):
        return {"ok": False, "error": "Xray is not installed on this node", "pairs": []}
    try:
        r = subprocess.run(["xray", "vlessenc"], capture_output=True, text=True, timeout=25)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": "xray vlessenc failed: %s" % type(e).__name__, "pairs": []}
    out = (r.stdout or "") + "\n" + (r.stderr or "")
    tokens = list(re.finditer(r'"(decryption|encryption)"\s*:\s*"([^"]+)"', out))
    pairs: list[dict] = []
    pending: tuple[str, int] | None = None
    for m in tokens:
        kind, val = m.group(1), m.group(2).strip()
        if kind == "decryption":
            pending = (val, m.start())
        elif pending:
            dec, start = pending
            head = out[max(0, start - 400):start]
            mk = head.rfind("ML-KEM-768")
            x2 = head.rfind("X25519")
            label = "ML-KEM-768" if mk > x2 else ("X25519" if x2 >= 0 else "")
            pairs.append({"decryption": dec, "encryption": val, "label": label})
            pending = None
    if not pairs:
        return {
            "ok": False,
            "error": "xray vlessenc returned no token pair (update Xray-core on this node)",
            "pairs": [],
        }
    preferred = next((p for p in pairs if "ML-KEM" in p["label"]), pairs[0])
    return {"ok": True, "pairs": pairs, "pair": preferred, "version": version()}


def generate_profile_keys(kind: str, public_name: str = "") -> dict:
    import re
    if kind == "ech":
        if not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", public_name):
            return {"ok": False, "error": "Enter a valid ECH public hostname"}
        args = ["tls", "ech", "--serverName", public_name]
        pattern = r"ECH config list:\s*([A-Za-z0-9+/]+={0,2})\s*ECH server keys:\s*([A-Za-z0-9+/]+={0,2})"
    elif kind == "mldsa65":
        args = ["mldsa65"]
        pattern = r"Seed:\s*([A-Za-z0-9_-]{43})\s+Verify:\s*([A-Za-z0-9_-]{2603})(?:\s|$)"
    else:
        return {"ok": False, "error": "Unsupported key type"}
    try:
        result = subprocess.run(["xray", *args], capture_output=True, text=True, timeout=20, check=True)
    except (OSError, subprocess.SubprocessError):
        return {"ok": False, "error": "Xray could not generate keys on this node"}
    match = re.search(pattern, result.stdout)
    if not match:
        return {"ok": False, "error": "Update Xray on this node to generate this key type"}
    if kind == "ech":
        return {"ok": True, "publicConfig": match[1], "serverKey": match[2]}
    return {"ok": True, "seed": match[1], "verify": match[2]}


_INSTALL_LOCK = threading.Lock()
_XRAY_BIN = "/usr/local/bin/xray"


def _run_xray_installer(want: str) -> tuple[int, str]:
    script = (
        "set -o pipefail; "
        "curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh "
        "| bash -s -- install --version %s" % want
    )

    # The agent unit is sandboxed (ProtectSystem=strict) and children inherit
    # that sandbox, so the official installer failed on every REMOTE node with
    # "Read-only file system" while the panel's own box (unsandboxed) worked.
    # Run the installer in its OWN transient systemd unit so it escapes the
    # sandbox, exactly like the agent self-update does.
    out = ""
    rc = 1
    if shutil.which("systemd-run"):
        transient = [
            "systemd-run",
            "--unit=autoscript-xray-install",
            "--collect", "--wait", "--pipe", "--quiet",
            "--description=GRVPN Xray-core install",
            "--property=Type=oneshot",
            "--property=TimeoutStartSec=600",
            "--setenv=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "bash", "-lc", script,
        ]
        try:
            r = subprocess.run(transient, capture_output=True, text=True, timeout=600)
            rc, out = r.returncode, (r.stdout or "") + (r.stderr or "")
        except Exception as e:  # noqa: BLE001 — fall back to a direct run
            rc, out = 1, "systemd-run failed: %s\n" % e
    if rc != 0:
        try:
            r = subprocess.run(["bash", "-lc", script], capture_output=True, text=True, timeout=600)
            rc = r.returncode
            out += (r.stdout or "") + (r.stderr or "")
        except Exception as e:  # noqa: BLE001
            out += "installer failed: %s\n" % e
    return rc, out


def install_version(tag: str) -> dict:
    """Install (upgrade or downgrade) Xray-core to `tag`.

    The previous binary is kept as a rollback copy: if the installer does not
    produce the requested version, the config no longer validates, or Xray does
    not come back up, the old binary is restored and the service restarted so a
    bad release can never leave a node offline. Returns before/after, log tail
    and a rollback flag."""
    before = version()
    want = (tag or "").strip().lstrip("v")
    if not want:
        return {"ok": False, "error": "no version given", "before": before, "after": before, "rolledBack": False}
    if not re.fullmatch(r"[0-9A-Za-z._-]{1,32}", want):
        return {"ok": False, "error": "invalid version tag", "before": before, "after": before, "rolledBack": False}
    if not _INSTALL_LOCK.acquire(blocking=False):
        return {
            "ok": False, "error": "another Xray install is already running on this node",
            "before": before, "after": before, "rolledBack": False,
        }

    backup = ""
    try:
        binary = shutil.which("xray") or _XRAY_BIN
        if os.path.isfile(binary):
            backup = os.path.join(tempfile.gettempdir(), "xray-backup-%d" % os.getpid())
            try:
                shutil.copy2(binary, backup)
            except OSError:
                backup = ""
        rc, out = _run_xray_installer(want)
        after = version()
        problems: list[str] = []
        if rc != 0:
            problems.append("installer exited with code %d" % rc)
        if after != want:
            problems.append("installer finished but version is %s" % (after or "unknown"))
        ok_cfg, cfg_err = config_valid()
        if not ok_cfg:
            problems.append("config check failed: %s" % (cfg_err or "unknown"))
        if not problems:
            from . import svcoff
            if not svcoff.is_off("xray"):
                restart()
                if not wait_until_up(20.0):
                    problems.append("xray did not come back up after restart")
        log = out.strip().splitlines()[-25:]
        if problems:
            err = "; ".join(problems)
            rolled = False
            if backup:
                try:
                    shutil.copy2(backup, binary)
                    os.chmod(binary, 0o755)
                    from . import svcoff
                    if not svcoff.is_off("xray"):
                        restart()
                        wait_until_up(15.0)
                    rolled = version() == before
                except Exception as e:  # noqa: BLE001
                    err += "; rollback failed: %s" % e
            if rolled:
                err += " (rolled back to %s)" % before
            return {
                "ok": False,
                "before": before,
                "after": version(),
                "requested": want,
                "log": "\n".join(log),
                "error": err,
                "rolledBack": rolled,
            }
        return {
            "ok": True,
            "before": before,
            "after": after,
            "requested": want,
            "log": "\n".join(log),
            "error": "",
            "rolledBack": False,
        }
    finally:
        if backup:
            try:
                os.unlink(backup)
            except OSError:
                pass
        _INSTALL_LOCK.release()
