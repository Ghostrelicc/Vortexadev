"""SSH-plane WARP egress via a kernel WireGuard interface + uid policy routing.

Why this exists
---------------
Assigning an account to a WARP outbound only ever affected Xray: SSH tunnel
traffic never passes through xray-core, so it kept leaving the node on the
node's own IP. Worse, when the WARP profile was missing the Xray side silently
fell back to `direct`, so from the panel the assignment looked applied while
nothing had changed — and on nodes where a half-configured WARP *was* present
the user ended up with no internet at all.

The fix for the SSH plane is to do at the kernel what Xray does internally:

* bring up a real WireGuard interface (`grvpn-warp`) from the wgcf profile,
* put a default route through it in a dedicated routing table,
* add `ip rule ... uidrange <uid>-<uid> lookup <table>` for exactly the Linux
  logins whose account is assigned to a WARP outbound.

Everything is conditional on a **verified handshake**. If the tunnel does not
come up, no rule is installed and the account keeps working on direct egress
instead of losing internet. That is the deliberate trade-off: degrade to
direct, log it, never black-hole a customer.
"""
from __future__ import annotations

import os
import pwd
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from threading import RLock

IFACE = "grvpn-warp"
TABLE = "51821"
RULE_PRIO = "8341"
PROFILE = Path("/etc/wireguard") / f"{IFACE}.conf"
_lock = RLock()
_state: dict[str, object] = {"up": False, "checked": 0.0, "uids": set()}
HANDSHAKE_TIMEOUT = 15.0


def _run(cmd: list[str], timeout: int = 20) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except Exception as e:
        return 1, str(e)


def available() -> bool:
    return all(shutil.which(cmd) for cmd in ("wg", "wg-quick", "ip")) and os.geteuid() == 0


def _kernel_profile(profile: str) -> str:
    """Render only WireGuard fields and keep the host routing table untouched."""
    allowed = {
        "[interface]": {"privatekey", "address", "mtu", "listenport"},
        "[peer]": {"publickey", "presharedkey", "endpoint", "allowedips"},
    }
    lines: list[str] = []
    section = ""
    for raw in profile.splitlines():
        line = raw.partition("#")[0].strip()
        name = line.lower()
        if name in allowed:
            section = name
            lines.append(line)
            lines.append("Table = off" if section == "[interface]" else "PersistentKeepalive = 25")
        elif line.partition("=")[0].strip().lower() in allowed.get(section, set()):
            lines.append(line)
    return "\n".join(lines) + "\n"


def _profile_from_policy(policy: dict) -> str | None:
    for outbound in policy.get("outbounds") or []:
        if str(outbound.get("kind") or "").lower() not in ("warp", "warp_cf"):
            continue
        config = outbound.get("config") or {}
        profile = config.get("wg_profile") or config.get("profile")
        if isinstance(profile, str) and profile.strip():
            return _kernel_profile(profile)
    return None


def _configure_interface(policy: dict) -> bool:
    body = _profile_from_policy(policy)
    if not body:
        return False
    try:
        previous = PROFILE.read_text(encoding="utf-8") if PROFILE.exists() else ""
        linked = _run(["ip", "link", "show", IFACE])[0] == 0
        if linked and body == previous:
            return True
        if linked and _run(["ip", "link", "delete", IFACE])[0] != 0:
            return False
        PROFILE.parent.mkdir(parents=True, exist_ok=True)
        # NamedTemporaryFile creates the profile with mode 0600 before writing
        # the private key, and replace publishes the complete file atomically.
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=PROFILE.parent, delete=False) as fh:
            staged = Path(fh.name)
            try:
                fh.write(body)
                fh.close()
                staged.replace(PROFILE)
            finally:
                staged.unlink(missing_ok=True)
    except OSError as exc:
        print(f"[warn] warp: cannot stage profile: {exc}", flush=True)
        return False
    rc, out = _run(["wg-quick", "up", IFACE], timeout=30)
    if rc:
        print(f"[warn] warp: wg-quick up failed: {out.strip()}", flush=True)
    return rc == 0


def _handshake_ok() -> bool:
    """True once Cloudflare has answered. Without this check we would route a
    customer into a dead tunnel."""
    rc, out = _run(["wg", "show", IFACE, "latest-handshakes"])
    if rc != 0:
        return False
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 2:
            try:
                ts = int(parts[1])
            except ValueError:
                continue
            if 0 < ts and time.time() - ts < 180:
                return True
    return False


def ensure_up(policy: dict | None = None) -> bool:
    """Bring the interface up (idempotent) and confirm the handshake."""
    if not _configure_interface(policy or {}):
        return False
    _state["configured"] = True
    deadline = time.monotonic() + HANDSHAKE_TIMEOUT
    while time.monotonic() < deadline:
        if _handshake_ok():
            break
        time.sleep(1.0)
    else:
        print("[warn] warp: no handshake on %s; leaving accounts on direct"
              % IFACE, flush=True)
        return False
    # Dedicated table: default route through the tunnel, nothing else changes.
    for family in ([], ["-6"]):
        rc, out = _run(["ip"] + family + ["route", "replace", "default",
                                             "dev", IFACE, "table", TABLE])
        if rc != 0:
            print("[warn] warp: cannot install %s route: %s"
                  % ("IPv6" if family else "IPv4", out.strip()), flush=True)
            _run(["ip", "route", "flush", "table", TABLE])
            _state["up"] = False
            return False
    _state["up"] = True
    return True


def _clear_rules() -> None:
    for family in ([], ["-6"]):
        while _run(["ip"] + family + ["rule", "del", "priority", RULE_PRIO])[0] == 0:
            pass


def _uid_of(login: str) -> int | None:
    try:
        return pwd.getpwnam(login).pw_uid
    except Exception:
        return None


def _verify_uid_egress(uid: int) -> bool:
    """Confirm an installed uid rule really exits through Cloudflare WARP.

    Route-table inspection alone is not enough: a missing WireGuard peer or a
    policy-rule ordering error can still send an SSH customer's tunnel direct.
    The probe runs as the assigned account *after* its uid rule is installed,
    so it exercises exactly the path their forwarded connections use.
    """
    curl = shutil.which("curl")
    setpriv = shutil.which("setpriv")
    if not curl or not setpriv:
        print("[warn] warp: cannot verify uid %d egress (curl/setpriv missing)" % uid, flush=True)
        return False
    rc, out = _run([
        setpriv, "--reuid=%d" % uid, "--regid=%d" % uid, "--clear-groups",
        curl, "--disable", "--noproxy", "*", "--fail", "--silent", "--show-error", "--max-time", "12",
        "https://www.cloudflare.com/cdn-cgi/trace",
    ], timeout=16)
    # Cloudflare's trace explicitly reports whether this request arrived over
    # WARP; accepting a generic HTTP success would only prove internet access.
    if rc == 0 and {"warp=on", "warp=plus"}.intersection(out.lower().splitlines()):
        return True
    print("[warn] warp: uid %d external egress verification failed: %s" % (uid, out.strip()[-300:]), flush=True)
    return False


def _warp_outbound_ids(policy: dict) -> set[str]:
    out: set[str] = set()
    for ob in (policy or {}).get("outbounds") or []:
        oid = str((ob or {}).get("id") or "").strip()
        if oid and str(ob.get("kind") or "").lower() in ("warp", "warp_cf"):
            out.add(oid)
    return out


def apply(users: list[dict] | None, policy: dict | None = None) -> dict:
    with _lock:
        return _apply(users, policy or {})


def pending_ssh_routes(users: list[dict], policy: dict, failed_logins: list[str]) -> list[str]:
    """Return usernames whose requested SSH route could not be verified."""
    failed = set(failed_logins)
    selected = [
        user for user in users
        if user.get("username") and user["username"] not in failed and user.get("outboundId")
    ]
    if not selected:
        try:
            apply([], policy)
        except Exception as exc:
            print(f"[warn] warp: could not clear account routing: {exc}", flush=True)
        return []

    # The node owns one kernel tunnel. Never use a different registered
    # identity when the selected profile is unavailable.
    targets = {user["outboundId"] for user in selected}
    matching = [
        outbound for outbound in policy.get("outbounds") or []
        if outbound.get("id") in targets
        and str(outbound.get("kind") or "").lower() in ("warp", "warp_cf")
    ]
    try:
        if len(targets) != 1 or len(matching) != 1:
            apply([], policy)
            return sorted({user["username"] for user in selected})
        result = apply(
            [{**user, "protocol": "ssh"} for user in selected],
            {**policy, "outbounds": matching},
        )
    except Exception as exc:
        print(f"[warn] warp: could not apply account routing: {exc}", flush=True)
        return sorted({user["username"] for user in selected})
    return result.get("failed", [])


def _apply(users: list[dict] | None, policy: dict) -> dict:
    """Sync uid policy routing for accounts assigned to a WARP outbound.

    Returns the installed UIDs and usernames whose routes are still pending.
    """
    assigned = sorted({u["username"] for u in users or [] if u.get("username")})
    if not available():
        return {"up": False, "uids": [], "failed": assigned}
    warp_ids = _warp_outbound_ids(policy or {})
    try:
        from . import sshsess
    except Exception:  # pragma: no cover
        sshsess = None  # type: ignore[assignment]

    uid_by_user: dict[str, int] = {}
    for u in users or []:
        oid = str((u or {}).get("outboundId") or "").strip()
        if u.get("protocol") != "ssh" or not oid or oid not in warp_ids:
            continue
        name = str(u.get("username") or "").strip()
        if not name:
            continue
        login = name
        if sshsess is not None:
            try:
                login = sshsess.login_for(name) or name
            except Exception:
                login = name
        uid = _uid_of(login)
        if uid is not None and uid > 0:
            uid_by_user[name] = uid

    unresolved = sorted(set(assigned) - uid_by_user.keys())
    uids = set(uid_by_user.values())
    same_uids = uids == _state["uids"]
    if (uids and same_uids and _state["up"] and time.monotonic() - float(_state["checked"]) < 30
            and _profile_from_policy(policy) == _state.get("profile")):
        return {"up": True, "uids": sorted(uids), "failed": unresolved}
    initialized = _state.get("initialized")
    if uids or not same_uids or not initialized:
        _clear_rules()
        _state["initialized"] = True
    if not uids:
        if not initialized or _state.pop("configured", False):
            _run(["ip", "link", "delete", IFACE])
        _state.pop("profile", None)
        _state["up"] = False
        _state["uids"] = set()
        return {"up": False, "uids": [], "failed": assigned}

    if not ensure_up(policy or {}):
        # Deliberate: no tunnel means no rule, so the account keeps its
        # (non-WARP) internet instead of black-holing.
        _state["up"] = False
        _state["uids"] = set()
        return {"up": False, "uids": [], "failed": assigned}

    installed: list[int] = []
    failed = False
    for uid in sorted(uids):
        for family in ([], ["-6"]):
            rc, out = _run(["ip"] + family + ["rule", "add", "priority", RULE_PRIO,
                                                 "uidrange", "%d-%d" % (uid, uid),
                                                 "lookup", TABLE])
            if rc != 0:
                failed = True
                print("[warn] warp: cannot route uid %d over %s: %s"
                      % (uid, "IPv6" if family else "IPv4", out.strip()), flush=True)
        if not failed:
            installed.append(uid)
    if failed:
        # Never claim WARP is active while one address family can leak through
        # the VPS route. Remove the partial rule set and fail closed to direct.
        _clear_rules()
        _state["uids"] = set()
        return {"up": False, "uids": [], "failed": assigned}
    # Every installed UID rule uses the same interface and table. One trace
    # request verifies that shared egress without one HTTPS call per account.
    if not _verify_uid_egress(installed[0]):
        _clear_rules()
        _state["uids"] = set()
        return {"up": False, "uids": [], "failed": assigned}
    _state["uids"] = set(installed)
    _state["checked"] = time.monotonic()
    _state["profile"] = _profile_from_policy(policy)
    return {"up": True, "uids": installed, "failed": unresolved}


def clear() -> None:
    """Uninstall path: drop the rules and the interface."""
    if not available():
        return
    _clear_rules()
    _run(["ip", "route", "flush", "table", TABLE])
    _run(["ip", "-6", "route", "flush", "table", TABLE])
    if _run(["ip", "link", "show", IFACE])[0] == 0:
        _run(["wg-quick", "down", IFACE], timeout=45)
    _state["up"] = False
    _state["uids"] = set()
