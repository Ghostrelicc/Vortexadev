import pathlib
import pwd
import re
import subprocess
import time
import logging
import urllib.parse

log = logging.getLogger(__name__)


def _hash_password(password: str) -> str:
    """Pre-hash so `usermod -p` bypasses PAM cracklib (weak/short passwords)."""
    # crypt() first: it takes the password as a Python value, so a password
    # starting with "-" (or containing shell-special bytes) can never be
    # mis-parsed as an option the way `openssl passwd -6 <pw>` does — that
    # produced a hash of the WRONG string and the user's real password was
    # then rejected at login.
    try:
        import crypt
        h = crypt.crypt(password, crypt.mksalt(crypt.METHOD_SHA512))
        if h and h.startswith("$"):
            return h
    except Exception:  # noqa: BLE001 — python 3.13 removed crypt
        pass
    try:
        r = subprocess.run(["openssl", "passwd", "-6", "-stdin"],
                           input=password + "\n",
                           capture_output=True, text=True, check=True)
        h = r.stdout.strip()
        if h.startswith("$"):
            return h
    except Exception:  # noqa: BLE001
        pass
    return ""


# ── login shell ─────────────────────────────────────────────────────────
# Panel accounts are TUNNEL-ONLY: they exist so a client app can forward
# traffic through the node, never so someone can operate the VPS. So this
# wrapper NEVER execs a real shell and never runs a remote command — it prints
# the node banner and then parks the session forever, which keeps sshd's port
# forwarding alive (an exiting shell would tear the tunnel down seconds after
# connecting) while giving the user no command execution at all.
LOGIN_SHELL = "/usr/local/sbin/grvpn-motd"
# Older agent units sandbox /usr/local/sbin read-only (ProtectSystem=strict
# without a ReadWritePaths entry), so writing the wrapper failed with
# "[Errno 30] Read-only file system" and every account silently fell back to
# /bin/sh — which exits immediately and kills the tunnel. Keep writable
# fallbacks so an un-updated unit can never break SSH accounts again.
LOGIN_SHELL_FALLBACKS = ("/usr/local/bin/grvpn-motd", "/etc/autoscript/grvpn-motd")
LOGIN_SHELL_SCRIPT = """#!/bin/sh
# Managed by GRVPN node agent. Do not edit.
# Tunnel-only login shell: no interactive shell, no remote commands, no sftp.
trap '' HUP INT QUIT TERM TSTP

BANNER="/etc/grvpn/banners/$(id -un 2>/dev/null).html"
[ -r "$BANNER" ] || BANNER=/etc/grvpn-ssh-banner.html
[ -r "$BANNER" ] && cat "$BANNER" 2>/dev/null

# Post-login server message. Written only when the admin enabled it in the
# panel, so an absent file simply means "say nothing here".
[ -r /etc/grvpn-ssh-message.txt ] && cat /etc/grvpn-ssh-message.txt 2>/dev/null

# Park the session forever so sshd keeps the connection (and every port
# forward on it) open. Exiting here would kill the client's tunnel.
while :; do
    sleep 3600
done
"""

# Resolved once per process: the path the wrapper actually landed on.
_active_shell: list[str] = [""]


def _register_shell(path: str) -> None:
    """sshd/PAM and `chsh` only accept shells listed in /etc/shells."""
    try:
        shells = pathlib.Path("/etc/shells")
        text = shells.read_text() if shells.exists() else ""
        if path not in text.split():
            shells.write_text(text.rstrip("\n") + "\n" + path + "\n")
    except Exception as exc:  # noqa: BLE001
        log.error("/etc/shells update failed: %s", exc)


def install_login_shell() -> str:
    """Idempotently install the banner/keep-alive login shell wrapper.

    Returns the path that is usable now (may be a fallback), or "" if none
    could be written.
    """
    import os
    last: Exception | None = None
    for candidate in (LOGIN_SHELL, *LOGIN_SHELL_FALLBACKS):
        try:
            p = pathlib.Path(candidate)
            if not p.exists() or p.read_text() != LOGIN_SHELL_SCRIPT:
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(LOGIN_SHELL_SCRIPT)
                os.chmod(p, 0o755)
            _register_shell(candidate)
            if candidate != LOGIN_SHELL:
                log.warning("login shell installed at fallback path %s (%s not writable)",
                            candidate, LOGIN_SHELL)
            _active_shell[0] = candidate
            return candidate
        except Exception as exc:  # noqa: BLE001
            last = exc
            continue
    log.error("login shell install failed: %s", last)
    _active_shell[0] = ""
    return ""


def login_shell_path() -> str:
    """Path to use as the accounts' login shell (never a real shell)."""
    if _active_shell[0] and pathlib.Path(_active_shell[0]).exists():
        return _active_shell[0]
    for candidate in (LOGIN_SHELL, *LOGIN_SHELL_FALLBACKS):
        if pathlib.Path(candidate).exists():
            _active_shell[0] = candidate
            return candidate
    return ""



_ssh_unit: list[str] = [""]
_sshd_config_ready: list[bool] = [False]


def _service_unit() -> str:
    """Resolve Debian's ``ssh`` and RHEL-family ``sshd`` unit names."""
    if _ssh_unit[0]:
        return _ssh_unit[0]
    for candidate in ("ssh", "sshd"):
        r = subprocess.run(
            ["systemctl", "show", "-p", "LoadState", "--value", f"{candidate}.service"],
            capture_output=True,
            text=True,
            check=False,
        )
        if r.returncode == 0 and r.stdout.strip() not in ("", "not-found"):
            _ssh_unit[0] = candidate
            return candidate
    # Preserve the Debian default, but restart() will now report the failure.
    _ssh_unit[0] = "ssh"
    return _ssh_unit[0]


def is_up() -> bool:
    r = subprocess.run(["systemctl", "is-active", _service_unit()], capture_output=True, text=True)
    return r.stdout.strip() == "active"


def restart() -> bool:
    unit = _service_unit()
    r = subprocess.run(["systemctl", "restart", unit], capture_output=True, text=True, check=False)
    if r.returncode != 0:
        log.error("%s restart failed: %s", unit, (r.stderr or r.stdout or "unknown error").strip())
        return False
    return True


def stop() -> None:
    subprocess.run(["systemctl", "stop", _service_unit()], check=False)


def _expiry_date(raw) -> str:
    """Panel expiry -> the following UTC day for date-only ``chage -E``.

    Linux disables an account at the start of the date supplied to ``chage``.
    The panel stores an exact timestamp, so using that same calendar date can
    reject a still-active account hours early as an apparent bad password.
    """
    if raw in (None, "", 0):
        return ""
    try:
        if isinstance(raw, (int, float)):
            ms = float(raw)
            ts = ms / 1000.0 if ms > 1e11 else ms
        else:
            import datetime
            ts = datetime.datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp()
        import datetime
        expiry = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).date()
        return (expiry + datetime.timedelta(days=1)).isoformat()
    except Exception:
        return ""


from ..ssh_namespace import ALL_LOGIN_PREFIXES, LEGACY_LOGIN_PREFIXES, LOGIN_PREFIX

# System users other node services run as. They share the old `grvpn-` prefix,
# so the stale sweep used to delete them — deleting `grvpn-mtproto` made the
# Telegram proxy unit fail with 217/USER ("Failed to determine user
# credentials") on every start.
SERVICE_ACCOUNTS = frozenset({"grvpn-mtproto"})


def _uid_min() -> int:
    try:
        for line in pathlib.Path("/etc/login.defs").read_text().splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0] == "UID_MIN":
                return int(parts[1])
    except Exception:  # noqa: BLE001
        pass
    return 1000


def _sweepable(name: str, uid: int, keep: set[str], uid_min: int | None = None) -> bool:
    """True when a Linux account is a panel login the panel no longer grants.

    Never true for service users or system accounts (uid below UID_MIN):
    panel logins are always regular users, so a system uid is never ours."""
    if name in SERVICE_ACCOUNTS or name in keep:
        return False
    if not name.startswith(ALL_LOGIN_PREFIXES):
        return False
    return uid >= (_uid_min() if uid_min is None else uid_min)


def _strip_login_prefix(name: str) -> str:
    n = str(name or "").strip()
    prefixes = ALL_LOGIN_PREFIXES
    while True:
        prefix = next((pre for pre in prefixes if n.lower().startswith(pre)), None)
        if not prefix:
            return n.lstrip("-")
        n = n[len(prefix):]


def _prefixed(stem: str, prefix: str) -> str:
    import hashlib
    base = re.sub(r"[^A-Za-z0-9_-]", "-", str(stem).strip()) or "user"
    raw = f"{prefix}{base}"
    if len(raw) <= 32:
        return raw
    keep = 32 - len(prefix) - 9
    return f"{prefix}{base[:keep]}-{hashlib.sha256(base.encode()).hexdigest()[:8]}"


def _login_name(username: str, account_id: str | None = None) -> str:
    """Return the same collision-safe Linux login the master panel derives.

    LOGIN vs IDENTITY: the Linux login is the human-readable
    `reignovax-<username>` — that is what new clients type, so it must stay
    recognisable and predictable. Older prefixes remain valid aliases for
    existing accounts. It is NOT an identity: every counter, session row and
    quota ledger is keyed by the account's stable UUID (`accountId`), which is
    what this agent reports back. Reusing a deleted username therefore reuses
    the login string but never the old account's data, because the UUID
    differs.

    `account_id` is accepted (and ignored) so older call sites keep working.
    """
    return _prefixed(_strip_login_prefix(username), LOGIN_PREFIX)


def _legacy_login_names(username: str) -> list[str]:
    stem = _strip_login_prefix(username)
    return [_prefixed(stem, prefix) for prefix in LEGACY_LOGIN_PREFIXES]


def _login_names(username: str) -> list[str]:
    """Canonical login plus every legacy spelling for the same username."""
    out: list[str] = []
    for name in (_login_name(username), *_legacy_login_names(username)):
        if name and name not in out:
            out.append(name)
    return out


def _is_panel_managed(name: str) -> bool:
    if name.startswith(ALL_LOGIN_PREFIXES):
        return True
    try:
        return "GRVPN panel" in pwd.getpwnam(name).pw_gecos
    except KeyError:
        return False


def _account_gecos(panel_name: str) -> str:
    """Persist the exact panel identity in passwd for registry recovery."""
    return "GRVPN panel user=" + urllib.parse.quote(str(panel_name), safe="")


# OpenSSH keeps the FIRST value it sees for a keyword, and drop-ins are read in
# lexical order, so a cloud image's 50-cloud-init.conf ("PasswordAuthentication
# no") wins over our 99-grvpn-node.conf and every panel account fails to
# authenticate with a correct password. Comment those directives out wherever
# they are set ahead of us.
_CONFLICT_KEYS = ("passwordauthentication", "kbdinteractiveauthentication",
                  "challengeresponseauthentication", "authenticationmethods", "usepam")
_CONFLICT_WANTED = {"passwordauthentication": "yes",
                    # Tunnel clients should receive the normal SSH password
                    # prompt.  Leaving keyboard-interactive enabled made some
                    # clients try that method first, reject it, then show a
                    # second Password prompt even when password auth was
                    # configured correctly.
                    "kbdinteractiveauthentication": "no",
                    "challengeresponseauthentication": "no",
                    "authenticationmethods": "any",
                    "usepam": "yes"}


def _neutralize_file(path: pathlib.Path) -> bool:
    """Comment out conflicting auth directives in one sshd config file."""
    try:
        text = path.read_text()
    except Exception:  # noqa: BLE001
        return False
    out: list[str] = []
    changed = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#"):
            parts = stripped.split(None, 1)
            key = parts[0].lower()
            val = (parts[1].strip() if len(parts) > 1 else "").split()[0:1]
            val = (val[0].lower() if val else "")
            if key in _CONFLICT_KEYS and val != _CONFLICT_WANTED[key]:
                out.append("# disabled by GRVPN node agent: " + line)
                changed = True
                continue
        out.append(line)
    if changed:
        path.write_text("\n".join(out) + "\n")
    return changed


def _neutralize_conflicting_sshd() -> bool:
    changed = False
    main = pathlib.Path("/etc/ssh/sshd_config")
    if main.exists():
        changed |= _neutralize_file(main)
    d = pathlib.Path("/etc/ssh/sshd_config.d")
    if d.is_dir():
        for conf in sorted(d.glob("*.conf")):
            if "grvpn" in conf.name or "autoscript" in conf.name:
                continue
            changed |= _neutralize_file(conf)
    if changed:
        log.warning("neutralised conflicting sshd auth directives (password login was denied)")
    return changed


# 256/512-bit SSH crypto policy. Only algorithms this OpenSSH build actually
# supports are written (an unknown name makes sshd refuse its whole config).
# SHA-1 MACs/KEX and 128-bit ciphers are left out.
SSH_STRONG = {
    "Ciphers": ["chacha20-poly1305@openssh.com", "aes256-gcm@openssh.com", "aes256-ctr"],
    "MACs": ["hmac-sha2-512-etm@openssh.com", "hmac-sha2-256-etm@openssh.com",
             "hmac-sha2-512", "hmac-sha2-256"],
    "KexAlgorithms": ["sntrup761x25519-sha512@openssh.com", "curve25519-sha256",
                      "curve25519-sha256@libssh.org", "ecdh-sha2-nistp521", "ecdh-sha2-nistp384",
                      "diffie-hellman-group18-sha512", "diffie-hellman-group16-sha512",
                      "diffie-hellman-group-exchange-sha256", "diffie-hellman-group14-sha256"],
}
_SSH_QUERY = {"Ciphers": "cipher", "MACs": "mac", "KexAlgorithms": "kex"}


def strong_crypto_block(query=None) -> str:
    """sshd lines for the strong policy, filtered to what `ssh -Q` reports."""
    def _supported(kind: str) -> set[str]:
        try:
            out = subprocess.run(["ssh", "-Q", kind], capture_output=True, text=True, timeout=5)
            return {l.strip() for l in out.stdout.splitlines() if l.strip()} if out.returncode == 0 else set()
        except Exception:
            return set()
    query = query or _supported
    lines = []
    for key, wanted in SSH_STRONG.items():
        have = query(_SSH_QUERY[key])
        pick = [a for a in wanted if a in have]
        if pick:
            lines.append(f"{key} {','.join(pick)}")
    return ("# 256/512-bit crypto only\n" + "\n".join(lines) + "\n") if lines else ""


def _ensure_sshd_proxy_config() -> None:
    """Install forwarding-safe sshd settings required by tunnel clients."""
    if _sshd_config_ready[0]:
        return
    try:
        changed = _neutralize_conflicting_sshd()
        # Our drop-in is worthless if the main config never includes the
        # drop-in directory (some hardened images strip the Include line):
        # password auth then stays whatever the image decided and every panel
        # account fails with a correct password.
        main = pathlib.Path("/etc/ssh/sshd_config")
        try:
            text = main.read_text() if main.exists() else ""
            if "sshd_config.d" not in text:
                main.write_text("Include /etc/ssh/sshd_config.d/*.conf\n" + text)
                log.warning("added missing sshd_config.d Include to sshd_config")
                changed = True
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError("cannot update sshd_config Include: %s" % exc) from exc
        dropin = pathlib.Path("/etc/ssh/sshd_config.d/99-grvpn-node.conf")
        dropin.parent.mkdir(parents=True, exist_ok=True)
        desired = """# Managed by GRVPN node agent
PasswordAuthentication yes
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
AuthenticationMethods any
UsePAM yes
AllowTcpForwarding yes
AllowStreamLocalForwarding yes
PermitTunnel yes
GatewayPorts no
X11Forwarding no
TCPKeepAlive yes
ClientAliveInterval 30
ClientAliveCountMax 6
MaxStartups 500:30:1000
MaxSessions 200
UseDNS no
"""
        strong = desired + strong_crypto_block()
        if not dropin.exists() or dropin.read_text() != strong:
            dropin.write_text(strong)
            changed = True
        # Validate and reload on the first apply after every agent start. This
        # also activates a drop-in written by an older agent whose hard-coded
        # `ssh.service` restart failed on an `sshd.service` host.
        if strong != desired and subprocess.run(["sshd", "-t"], capture_output=True, text=True).returncode != 0:
            # This OpenSSH build refused the crypto lines: keep logins working.
            log.warning("sshd rejected the 256/512-bit crypto policy — using system defaults")
            dropin.write_text(desired)
            changed = True
        subprocess.run(["sshd", "-t"], check=True, capture_output=True, text=True)
        if not restart():
            raise RuntimeError("could not reload the SSH service")
        _sshd_config_ready[0] = True
        if changed:
            log.info("SSH password-authentication and forwarding config activated")
    except Exception as exc:
        log.error("SSH server configuration failed: %s", exc)
        raise


# ── connect-time admission hook ─────────────────────────────────────────
# sshd asks this tiny script during the PAM *account* phase, i.e. before the
# session starts. It only stats two tmpfs markers written by `enforce`, so an
# expired / over-quota / disabled account is refused in well under a
# millisecond, with no panel round-trip and no dependency on the next push.

GATE_BIN = "/usr/local/sbin/autoscript-admit"
PAM_LINE = "account required pam_exec.so quiet %s" % GATE_BIN
GATE_SCRIPT = """#!/bin/sh
u="${PAM_USER:-$1}"
g=/run/autoscript-node/gate
[ -n "$u" ] || exit 0
[ -e "$g/managed/$u" ] || exit 0
[ -e "$g/allow/$u" ] || exit 1
exit 0
"""


def install_gate() -> None:
    """Idempotently install the PAM admission hook for sshd."""
    import os
    import pathlib
    try:
        binp = pathlib.Path(GATE_BIN)
        if not binp.exists() or binp.read_text() != GATE_SCRIPT:
            binp.write_text(GATE_SCRIPT)
            os.chmod(binp, 0o755)
        pam = pathlib.Path("/etc/pam.d/sshd")
        if pam.exists():
            text = pam.read_text()
            if PAM_LINE not in text:
                pam.write_text(text.rstrip("\n") + "\n" + PAM_LINE + "\n")
                restart()
    except Exception:
        pass


def _ensure_account(name: str, panel_name: str, password, shell: str) -> bool:
    try:
        pwd.getpwnam(name)
        exists = True
    except KeyError:
        exists = False
    if not exists and not password:
        log.warning("SSH user %s is not installed and push has no password", name)
        return False
    if not exists:
        r = subprocess.run(["useradd", "-m", "-s", shell, "-c", _account_gecos(panel_name), name],
                           check=False, capture_output=True, text=True)
        if r.returncode != 0:
            r2 = subprocess.run(["useradd", "-M", "-s", shell, "-c", _account_gecos(panel_name), name],
                                check=False, capture_output=True, text=True)
            if r2.returncode != 0:
                log.error("useradd failed for %s: %s | %s",
                          name, (r.stderr or "").strip(), (r2.stderr or "").strip())
                return False
    else:
        subprocess.run(["usermod", "-s", shell, "-c", _account_gecos(panel_name), name],
                       check=False, capture_output=True)
    if password:
        hashed = _hash_password(str(password))
        if hashed:
            r = subprocess.run(["usermod", "-p", hashed, name],
                               check=False, capture_output=True, text=True)
            if r.returncode != 0:
                log.error("usermod -p failed for %s: %s", name, (r.stderr or "").strip())
                fallback = subprocess.run(["chpasswd"], input=f"{name}:{password}", text=True,
                                          check=False, capture_output=True)
                if fallback.returncode != 0:
                    log.error("password update failed for %s: %s | %s", name,
                              (r.stderr or "").strip(), (fallback.stderr or "").strip())
                    return False
        else:
            r = subprocess.run(["chpasswd"], input=f"{name}:{password}", text=True,
                               check=False, capture_output=True)
            if r.returncode != 0:
                log.error("chpasswd failed for %s: %s", name, (r.stderr or "").strip())
                return False
    # Do not claim success for a locked/no-password shadow entry. This result is
    # propagated through users.apply so the panel can show the real node error.
    state = subprocess.run(["passwd", "-S", name], capture_output=True, text=True, check=False)
    fields = state.stdout.split()
    if state.returncode != 0 or (len(fields) > 1 and fields[1] in ("L", "LK", "NP")):
        log.error("SSH account %s is not password-login ready: %s", name,
                  (state.stderr or state.stdout or "unknown state").strip())
        return False
    return True


def apply_users(users: list[dict], blocked: dict[str, str] | None = None) -> list[str]:
    """Create / update the SSH accounts the panel granted to this node.

    Returns the panel usernames whose Linux account could NOT be created or
    whose password could not be set. Previously every failure was only written
    to the agent log and the RPC handler still answered `ok: true`, so the
    panel reported "synced" for users that do not exist on the box — the
    "user push says success but nobody can log in" bug.

    Unlike the first multi-node build this now mirrors the full single-server
    behaviour: account expiry is written into shadow (`chage -E`) so sshd
    refuses an expired login even if the panel is unreachable, users the panel
    dropped (or that busted their quota) are locked, and re-enabled users are
    unlocked again.
    """
    blocked = blocked or {}
    failures: list[str] = []
    install_gate()
    install_login_shell()
    _ensure_sshd_proxy_config()
    wanted: set[str] = set()
    logins: dict[str, str] = {}
    for u in users:
        panel_name = str(u.get("username") or "").strip()
        password = u.get("password")
        if not panel_name:
            continue
        name = _login_name(panel_name, u.get("accountId"))
        wanted.add(str(name))
        # Usage / IP / limit accounting all happen per Linux login, but the
        # panel only knows the panel username. Persist the mapping so the
        # heartbeat can report SSH bytes under the name the panel expects.
        logins[panel_name] = str(name)

        # The canonical `reignovax-<username>` login (plus existing legacy
        # aliases for the same account) is the ONLY accepted login, so a client
        # can never authenticate as a name the gate/usage registry does not
        # track, and no orphan home survives into a recreated account.
        shell = login_shell_path() or "/bin/false"
        names = [name]
        for legacy in _legacy_login_names(panel_name):
            try:
                entry = pwd.getpwnam(legacy)
            except KeyError:
                continue
            if "GRVPN panel" in (entry.pw_gecos or ""):
                names.append(legacy)

        made_any = False
        for login in names:
            if _ensure_account(login, panel_name, password, shell):
                wanted.add(login)
                made_any = True
        if not made_any:
            failures.append(panel_name)
            # No usable Linux account: shadow tweaks below would only produce
            # noise (and mask the real error) for a login that does not exist.
            continue
        exp = _expiry_date(u.get("expiresAt"))
        for login in names:
            subprocess.run(["chage", "-E", exp or "-1", login], check=False, capture_output=True)
            subprocess.run(["usermod", "-U", login], check=False, capture_output=True)
            subprocess.run(["chage", "-I", "-1", "-m", "0", "-M", "99999", login],
                           check=False, capture_output=True)

    try:
        from . import sshsess
        sshsess.register(logins)
    except Exception as exc:  # noqa: BLE001
        log.error("ssh login registry update failed: %s", exc)

    # Reconcile: any panel-managed Linux account the panel no longer grants to
    # this node is DELETED (home included). Without this a deleted user
    # survived on the node, and a brand-new account created later with the same
    # username inherited the old home, shell state and shadow entry instead of
    # starting clean. Existing legacy-prefix logins for active accounts are
    # kept as compatibility aliases; all other legacy accounts are swept.
    # `blocked` is username-keyed; keep the login spellings so a blocked (but
    # still existing) account is not swept away by the reconciler.
    keep = set(wanted)
    for n in blocked:
        keep.update(_login_names(str(n)))
    for u in users:
        keep.update(_login_names(str(u.get("username") or "")))
    swept: list[str] = []
    try:
        uid_min = _uid_min()
        for entry in pwd.getpwall():
            name = entry.pw_name
            if name.startswith(LEGACY_LOGIN_PREFIXES) and (failures or "GRVPN panel" not in entry.pw_gecos):
                continue
            if not _sweepable(name, entry.pw_uid, keep, uid_min):
                continue
            subprocess.run(["pkill", "-KILL", "-u", name], check=False, capture_output=True)
            subprocess.run(["userdel", "-r", name], check=False, capture_output=True)
            swept.append(name)
            log.info("removed stale SSH account %s (not granted by panel)", name)
    except Exception as exc:  # noqa: BLE001
        log.error("stale ssh account sweep failed: %s", exc)

    # A swept account's measured bytes go with it, so a later account reusing
    # the same username starts at zero instead of inheriting a lifetime total.
    if swept:
        try:
            from . import sshsess
            panel_names = [sshsess._login_to_panel().get(n, n) for n in swept]
            sshsess.forget_usage(panel_names, swept)
        except Exception as exc:  # noqa: BLE001
            log.error("ssh usage purge for swept accounts failed: %s", exc)

    # Quota / expiry cutoff decided locally: lock instead of delete so the
    # account comes straight back when the panel tops it up.
    for panel_name in blocked:
        spellings = set(_login_names(str(panel_name)))
        # Resolve the exact login through the registry as well.
        try:
            from . import sshsess
            spellings.add(sshsess.login_for(str(panel_name)))
        except Exception:  # noqa: BLE001
            pass
        for name in spellings:
            if name in ("root", "ubuntu", "debian", "admin"):
                continue
            try:
                pwd.getpwnam(name)
            except KeyError:
                continue
            subprocess.run(["usermod", "-L", name], check=False, capture_output=True)
            subprocess.run(["pkill", "-KILL", "-u", name], check=False, capture_output=True)

    if failures:
        log.error("SSH accounts NOT applied: %s", ", ".join(failures))
    return failures


def remove_users(names: list[str]) -> None:
    """Hard-delete accounts the panel no longer knows about (user deleted)."""
    try:
        from . import sshsess
        sshsess.forget([str(n).strip() for n in names or []])
    except Exception:
        pass
    for name in names or []:

        panel_name = str(name).strip()
        if not panel_name:
            continue
        spellings = set(_login_names(panel_name))
        # Logins are derived from the ACCOUNT ID, which a plain username list
        # cannot reproduce — the persisted registry is the only way back to it.
        try:
            spellings.add(sshsess.login_for(panel_name))
        except Exception:  # noqa: BLE001
            pass
        for n in spellings:
            if n in ("root", "ubuntu", "debian", "admin") or n in SERVICE_ACCOUNTS or not _is_panel_managed(n):
                continue
            subprocess.run(["pkill", "-KILL", "-u", n], check=False, capture_output=True)
            subprocess.run(["userdel", "-r", n], check=False, capture_output=True)
