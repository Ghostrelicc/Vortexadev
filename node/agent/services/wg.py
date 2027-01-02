"""WireGuard + AmneziaWG data plane.

Two separate account types are served on up to two kernel interfaces that
the node installer creates when the operator picks them:

  * ``wg``  — plain WireGuard,  interface ``grvpn-wg``,  tool ``wg``
  * ``awg`` — AmneziaWG,        interface ``grvpn-awg``, tool ``awg``

The panel ships each account's *public* key, a stable ``wgIndex`` and its
``kind``; a WireGuard account is a peer on ``grvpn-wg`` only, an AmneziaWG
account on ``grvpn-awg`` only (entries without ``kind`` — older panels — go
on both). The client private key never reaches the node.

Listen ports, the interface MTU and the AmneziaWG obfuscation values come
from the panel's settings on every heartbeat (``apply_settings``); the node
rewrites its config and restarts the interface only when one changed.

WireGuard has real per-peer counters (``wg show <if> dump``), so usage, online
state and devices are measured per account — not guessed from sockets.
Speed limits are HTB classes (download) and ingress policers (upload) keyed by
the account's tunnel address on the interface itself. Expiry / quota / suspend
are enforced by the caller (``enforce.filter_active``): blocked accounts are
simply absent from ``apply_users`` and their peer is removed.

Everything degrades to a no-op when the tools or interfaces are missing.
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import shutil
import subprocess
import threading
import time

KINDS: dict[str, dict[str, str]] = {
    "wg": {
        "iface": "grvpn-wg", "tool": "wg", "unit": "wg-quick@grvpn-wg",
        "conf": "/etc/wireguard/grvpn-wg.conf", "net": "10.66",
        "protocol": "wireguard",
    },
    "awg": {
        "iface": "grvpn-awg", "tool": "awg", "unit": "awg-quick@grvpn-awg",
        "conf": "/etc/amnezia/amneziawg/grvpn-awg.conf", "net": "10.67",
        "protocol": "amneziawg",
    },
}

# AmneziaWG obfuscation parameters a client must copy verbatim.
AWG_PARAMS = ("Jc", "Jmin", "Jmax", "S1", "S2", "H1", "H2", "H3", "H4")

STATE = pathlib.Path("/var/lib/autoscript-node/wg-counters.json")
# A peer counts as connected while its last handshake is this recent.
# WireGuard re-handshakes every 2 minutes while traffic flows.
ONLINE_WINDOW_SEC = 180
# A recent handshake alone keeps a peer "online" for up to 3 minutes after the
# customer leaves. Clients send keepalives (usually every 25 s), so a peer also
# needs bytes received within this window to count as connected.
RECEIVE_WINDOW_SEC = 40
_last_rx: dict[str, float] = {}
MAX_INDEX = 65000

_lock = threading.RLock()
# kind -> {publicKey: {"ip", "accountId", "username", "up", "dn"}}
_desired: dict[str, dict[str, dict]] = {}
# "kind:pub" -> [rx, tx] last counters we read (persisted across restarts)
_prev: dict[str, list[int]] = {}
_prev_loaded = [False]
# iface -> signature of the shaping tree we last installed
_shape_sig: dict[str, tuple] = {}
_info_cache: dict[str, tuple[float, dict]] = {}
# "kind:pub" -> epoch seconds the current connection was first seen online
_since: dict[str, float] = {}


# ── helpers ──────────────────────────────────────────────────────────────

def client_ip(net: str, index: int) -> str:
    """Tunnel address for an account slot. Index 1 -> .0.2 (server is .0.1)."""
    host = int(index) + 1
    if host < 2 or host > MAX_INDEX + 1:
        return ""
    return "%s.%d.%d" % (net, host >> 8, host & 255)


def _valid_key(key: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9+/]{42,43}=?", str(key or "").strip()))


def _run(cmd: list[str], data: str | None = None, timeout: float = 5.0) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, input=data, capture_output=True, text=True, timeout=timeout)


def installed_kinds() -> list[str]:
    """Flavours this node actually serves: tool present AND config written."""
    from . import svcoff
    out = []
    for kind, k in KINDS.items():
        if svcoff.is_off(k["protocol"]):
            continue  # turned off by the admin: never start or heal it
        if shutil.which(k["tool"]) and os.path.exists(k["conf"]):
            out.append(kind)
    return out


def is_installed() -> bool:
    return bool(installed_kinds())


def _iface_up(iface: str) -> bool:
    return os.path.exists("/sys/class/net/%s" % iface)


def _ifindex(iface: str) -> str:
    try:
        return pathlib.Path("/sys/class/net/%s/ifindex" % iface).read_text().strip()
    except Exception:
        return ""


def _ensure_up(kind: str) -> bool:
    k = KINDS[kind]
    if _iface_up(k["iface"]):
        return True
    try:
        _run(["systemctl", "start", k["unit"]], timeout=30)
    except Exception:
        pass
    return _iface_up(k["iface"])


RECOVER_EVERY_SEC = 60
_recover_at: dict[str, float] = {}


def _recover_iface(kind: str, peers: dict[str, dict], now: float) -> bool:
    """Restart a missing interface (at most once a minute) and put its peers back."""
    if now - _recover_at.get(kind, 0.0) < RECOVER_EVERY_SEC:
        return False
    _recover_at[kind] = now
    k = KINDS[kind]
    if not _ensure_up(kind):
        print("[warn] wireguard: %s is down and did not start (systemctl status %s)"
              % (k["iface"], k["unit"]), flush=True)
        return False
    print("[info] wireguard: %s was down — started it again" % k["iface"], flush=True)
    try:
        _sync_kind(kind, peers)
    except Exception as e:  # noqa: BLE001
        print("[warn] wireguard: restoring %s peers failed: %s" % (kind, e), flush=True)
    return True


def is_up() -> bool:
    kinds = installed_kinds()
    return bool(kinds) and all(_iface_up(KINDS[k]["iface"]) for k in kinds)


def restart() -> None:
    for kind in installed_kinds():
        try:
            _run(["systemctl", "restart", KINDS[kind]["unit"]], timeout=30)
        except Exception:
            pass
    with _lock:
        _shape_sig.clear()
    try:
        _sync_peers()
    except Exception as e:  # noqa: BLE001
        print("[warn] wireguard: resync after restart failed: %s" % e, flush=True)


# ── server facts the panel needs to build client configs ────────────────

def parse_conf(text: str) -> dict:
    """Read the [Interface] section of a wg-quick / awg-quick config."""
    out: dict[str, str] = {}
    section = ""
    for raw in (text or "").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("["):
            section = line.strip("[]").strip().lower()
            continue
        if section != "interface" or "=" not in line:
            continue
        key, val = line.split("=", 1)
        out[key.strip()] = val.strip()
    return out


def _public_key(kind: str, private_key: str) -> str:
    k = KINDS[kind]
    try:
        r = _run([k["tool"], "show", k["iface"], "public-key"])
        if r.returncode == 0 and _valid_key(r.stdout.strip()):
            return r.stdout.strip()
    except Exception:
        pass
    try:
        r = _run([k["tool"], "pubkey"], data=private_key + "\n")
        if r.returncode == 0 and _valid_key(r.stdout.strip()):
            return r.stdout.strip()
    except Exception:
        pass
    return ""


def public_info() -> dict:
    """Public server parameters only (never the private key)."""
    info: dict[str, dict] = {}
    for kind in installed_kinds():
        k = KINDS[kind]
        try:
            st = os.stat(k["conf"])
        except OSError:
            continue
        cached = _info_cache.get(kind)
        if cached and cached[0] == st.st_mtime and cached[1].get("publicKey"):
            info[kind] = cached[1]
            continue
        try:
            conf = parse_conf(pathlib.Path(k["conf"]).read_text())
        except Exception:
            continue
        pub = _public_key(kind, conf.get("PrivateKey", ""))
        if not pub:
            continue
        row: dict = {
            "publicKey": pub,
            "port": int(conf.get("ListenPort") or 0),
            "net": k["net"],
            "mtu": int(conf.get("MTU") or 1420),
        }
        if kind == "awg":
            for p in AWG_PARAMS:
                if conf.get(p, "").strip().lstrip("-").isdigit():
                    row[p.lower()] = int(conf[p])
        _info_cache[kind] = (st.st_mtime, row)
        info[kind] = row
    return info


# ── peers ────────────────────────────────────────────────────────────────

def _live_peers(kind: str) -> set[str]:
    k = KINDS[kind]
    try:
        r = _run([k["tool"], "show", k["iface"], "peers"])
    except Exception:
        return set()
    if r.returncode != 0:
        return set()
    return {p.strip() for p in r.stdout.splitlines() if p.strip()}


def _load_prev() -> None:
    if _prev_loaded[0]:
        return
    _prev_loaded[0] = True
    try:
        raw = json.loads(STATE.read_text())
        if isinstance(raw, dict):
            for key, val in raw.items():
                if isinstance(val, list) and len(val) == 2:
                    _prev[str(key)] = [int(val[0] or 0), int(val[1] or 0)]
    except Exception:
        pass


def _save_prev() -> None:
    try:
        STATE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE.with_suffix(".tmp")
        tmp.write_text(json.dumps(_prev, separators=(",", ":")))
        tmp.replace(STATE)
    except Exception:
        pass


def desired_from(users: list[dict]) -> dict[str, dict]:
    """{publicKey: peer facts} for the accounts that may connect right now."""
    out: dict[str, dict] = {}
    for u in users or []:
        pub = str(u.get("publicKey") or u.get("wgPublicKey") or "").strip()
        try:
            idx = int(u.get("wgIndex") or 0)
        except Exception:
            idx = 0
        if not _valid_key(pub) or idx < 1 or idx > MAX_INDEX:
            continue
        kind = str(u.get("kind") or "").strip().lower()
        proto = str(u.get("protocol") or "").strip().lower()
        if kind not in KINDS:
            # Older panels sent no flavour: serve the peer on both interfaces.
            kind = "awg" if proto == "amneziawg" else ""
        out[pub] = {
            "kinds": (kind,) if kind else tuple(KINDS),
            "index": idx,
            "accountId": str(u.get("accountId") or u.get("username") or "").strip(),
            "username": str(u.get("username") or "").strip(),
            "up": max(0, int(u.get("speedUpKbps") or 0)),
            "dn": max(0, int(u.get("speedDnKbps") or 0)),
        }
    return out


def for_kind(desired: dict[str, dict], kind: str) -> dict[str, dict]:
    """The peers that belong on one flavour's interface."""
    return {pub: p for pub, p in desired.items() if kind in (p.get("kinds") or tuple(KINDS))}


def _sync_kind(kind: str, desired: dict[str, dict]) -> None:
    k = KINDS[kind]
    if not _ensure_up(kind):
        print("[warn] wireguard: interface %s is not up" % k["iface"], flush=True)
        return
    live = _live_peers(kind)
    _load_prev()
    for pub in live - set(desired):
        _run([k["tool"], "set", k["iface"], "peer", pub, "remove"])
        _prev.pop("%s:%s" % (kind, pub), None)
    for pub, peer in desired.items():
        ip = client_ip(k["net"], peer["index"])
        if not ip:
            continue
        r = _run([k["tool"], "set", k["iface"], "peer", pub, "allowed-ips", ip + "/32"])
        if r.returncode != 0:
            print("[warn] wireguard: %s peer for %s refused: %s"
                  % (kind, peer["username"], (r.stderr or "").strip()[:200]), flush=True)
            continue
        if pub not in live:
            # Freshly added peer: its counters start at zero right now.
            _prev["%s:%s" % (kind, pub)] = [0, 0]
    _shape(kind, desired)


def _sync_peers() -> None:
    with _lock:
        desired = dict(_desired.get("all") or {})
    for kind in installed_kinds():
        _sync_kind(kind, for_kind(desired, kind))
    try:
        ensure_network()
    except Exception as e:  # noqa: BLE001
        print("[warn] wireguard: firewall check failed: %s" % e, flush=True)
    with _lock:
        _save_prev()


def apply_users(users: list[dict], policy: dict | None = None) -> None:
    """Make the live peer set match exactly the servable accounts."""
    desired = desired_from(users)
    with _lock:
        _desired["all"] = desired
    _sync_peers()


# ── network path (firewall, forwarding, NAT) ─────────────────────────────
#
# A peer only completes its handshake when UDP reaches the listen port, and
# only gets internet when forwarding and NAT are in place. The wg-quick
# PostUp rules set this up ONCE, when the interface starts. Anything that
# rewrites the firewall afterwards silently cut every customer off while the
# app still showed "connected": the panel installer runs `ufw --force reset`
# and reopens only TCP ports, cloud images (Oracle Cloud's Ubuntu) end INPUT
# and FORWARD with a REJECT that a later appended rule never passes, ufw's
# default FORWARD policy is DROP, and a reboot can restore an older rule file.
# The agent therefore keeps its own chains at the top of INPUT / FORWARD /
# POSTROUTING and re-checks them every minute.

NET_CHAINS = (
    # (table, our chain, built-in chain it hangs off)
    ("filter", "GRVPN_WG_IN", "INPUT"),
    ("filter", "GRVPN_WG_FWD", "FORWARD"),
    ("nat", "GRVPN_WG_NAT", "POSTROUTING"),
    ("mangle", "GRVPN_WG_MSS", "FORWARD"),
)
NET_CHECK_SEC = 60
_net_state: dict = {"sig": None, "at": 0.0}


def network_targets() -> list[tuple[str, str, int, str]]:
    """(kind, interface, listen port, /16 prefix) for every installed flavour."""
    rows: list[tuple[str, str, int, str]] = []
    for kind in installed_kinds():
        k = KINDS[kind]
        try:
            conf = parse_conf(pathlib.Path(k["conf"]).read_text())
            port = int(conf.get("ListenPort") or 0)
        except Exception:
            continue
        if 1 <= port <= 65535:
            rows.append((kind, k["iface"], port, k["net"]))
    return rows


def network_rules(targets: list[tuple[str, str, int, str]]) -> dict[str, list[list[str]]]:
    """Rules for each of our chains (pure, so it can be tested)."""
    rules: dict[str, list[list[str]]] = {chain: [] for _t, chain, _h in NET_CHAINS}
    for _kind, iface, port, net in targets:
        cidr = "%s.0.0/16" % net
        rules["GRVPN_WG_IN"].append(["-p", "udp", "--dport", str(port), "-j", "ACCEPT"])
        rules["GRVPN_WG_FWD"].append(["-i", iface, "-j", "ACCEPT"])
        rules["GRVPN_WG_FWD"].append(["-o", iface, "-m", "conntrack", "--ctstate",
                                      "RELATED,ESTABLISHED", "-j", "ACCEPT"])
        rules["GRVPN_WG_NAT"].append(["-s", cidr, "!", "-d", cidr, "-j", "MASQUERADE"])
        for flag in ("-i", "-o"):
            rules["GRVPN_WG_MSS"].append([flag, iface, "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN",
                                          "-j", "TCPMSS", "--clamp-mss-to-pmtu"])
    return rules


def _ok(cmd: list[str]) -> bool:
    try:
        return _run(cmd).returncode == 0
    except Exception:
        return False


def _forwarding_on() -> None:
    path = pathlib.Path("/proc/sys/net/ipv4/ip_forward")
    try:
        if path.read_text().strip() == "1":
            return
    except Exception:
        return
    try:
        path.write_text("1\n")
    except Exception:
        _ok(["sysctl", "-w", "net.ipv4.ip_forward=1"])
    print("[info] wireguard: IP forwarding was off — turned it back on", flush=True)


def _jump_is_first(binary: str, table: str, hook: str, chain: str) -> bool:
    """True when our jump is the FIRST rule of `hook`.

    Merely existing is not enough: a provider image (Oracle Cloud ships
    `-A INPUT -j REJECT --reject-with icmp-host-prohibited`), a restored rule
    file or another firewall tool can put a REJECT/DROP above it. The handshake
    packet is then rejected before it ever reaches our ACCEPT and the client
    sees "connected, but the server never replies"."""
    try:
        r = _run([binary, "-t", table, "-S", hook])
    except Exception:
        return False
    if r.returncode != 0:
        return False
    for line in (r.stdout or "").splitlines():
        parts = line.split()
        if parts[:2] == ["-A", hook]:
            return parts[2:] == ["-j", chain]
    return False


def _network_intact(rules: dict[str, list[list[str]]], targets=None) -> bool:
    for table, chain, hook in NET_CHAINS:
        if not _ok(["iptables", "-t", table, "-C", hook, "-j", chain]):
            return False
        for rule in rules.get(chain) or []:
            if not _ok(["iptables", "-t", table, "-C", chain, *rule]):
                return False
    # UDP in is what the handshake needs: our accept must be evaluated first.
    if not _jump_is_first("iptables", "filter", "INPUT", "GRVPN_WG_IN"):
        return False
    if shutil.which("ip6tables"):
        if not _ok(["ip6tables", "-C", "INPUT", "-j", "GRVPN_WG_IN"]):
            return False
        for rule in rules.get("GRVPN_WG_IN") or []:
            if not _ok(["ip6tables", "-C", "GRVPN_WG_IN", *rule]):
                return False
    # A firewalld reload drops runtime ports without touching iptables.
    if targets and shutil.which("firewall-cmd") and _ok(["firewall-cmd", "--state"]):
        for _kind, _iface, port, _net in targets:
            if not _ok(["firewall-cmd", "--query-port=%d/udp" % port]):
                return False
    return True


def _rebuild_network(targets, rules: dict[str, list[list[str]]]) -> None:
    for table, chain, hook in NET_CHAINS:
        _ok(["iptables", "-t", table, "-N", chain])
        _ok(["iptables", "-t", table, "-F", chain])
        for rule in rules.get(chain) or []:
            _ok(["iptables", "-t", table, "-A", chain, *rule])
        # Position 1: above ufw's chains and any provider REJECT at the end.
        while _ok(["iptables", "-t", table, "-D", hook, "-j", chain]):
            pass
        _ok(["iptables", "-t", table, "-I", hook, "1", "-j", chain])
    if shutil.which("ip6tables"):
        _ok(["ip6tables", "-N", "GRVPN_WG_IN"])
        _ok(["ip6tables", "-F", "GRVPN_WG_IN"])
        for rule in rules.get("GRVPN_WG_IN") or []:
            _ok(["ip6tables", "-A", "GRVPN_WG_IN", *rule])
        while _ok(["ip6tables", "-D", "INPUT", "-j", "GRVPN_WG_IN"]):
            pass
        _ok(["ip6tables", "-I", "INPUT", "1", "-j", "GRVPN_WG_IN"])
    # firewalld filters in its own nftables table, which iptables rules
    # cannot override: open the port and masquerading there as well.
    if shutil.which("firewall-cmd") and _ok(["firewall-cmd", "--state"]):
        for _kind, _iface, port, _net in targets:
            spec = "--add-port=%d/udp" % port
            if not _ok(["firewall-cmd", "--query-port=%d/udp" % port]):
                _ok(["firewall-cmd", spec])
                _ok(["firewall-cmd", "--permanent", spec])
        if not _ok(["firewall-cmd", "--query-masquerade"]):
            _ok(["firewall-cmd", "--add-masquerade"])
            _ok(["firewall-cmd", "--permanent", "--add-masquerade"])


def ensure_network(force: bool = False, now: float | None = None) -> bool:
    """Keep UDP in, forwarding and NAT working for every installed flavour.
    Returns True when the rules had to be (re)built."""
    now = time.time() if now is None else now
    if not shutil.which("iptables"):
        return False
    targets = network_targets()
    if not targets:
        return False
    sig = tuple(targets)
    if not force and _net_state["sig"] == sig and now - _net_state["at"] < NET_CHECK_SEC:
        return False
    _net_state["at"] = now
    _forwarding_on()
    rules = network_rules(targets)
    if not force and _net_state["sig"] == sig and _network_intact(rules, targets):
        return False
    _rebuild_network(targets, rules)
    if _net_state["sig"] == sig:
        print("[info] wireguard: firewall rules for %s were missing — restored"
              % ", ".join("%s udp %d" % (t[0], t[2]) for t in targets), flush=True)
    _net_state["sig"] = sig
    return True


# ── speed limits ─────────────────────────────────────────────────────────

def _minor(index: int) -> str:
    return "%x" % (int(index) + 1)


def _burst_bytes(kbps: int) -> int:
    return max(16 * 1024, int(kbps * 1000 / 8 * 0.05))


def _shape(kind: str, desired: dict[str, dict]) -> None:
    if not shutil.which("tc"):
        return
    k = KINDS[kind]
    iface = k["iface"]
    rows = []
    for peer in desired.values():
        if not (peer["up"] or peer["dn"]):
            continue
        ip = client_ip(k["net"], peer["index"])
        if ip:
            rows.append((peer["index"], ip, peer["up"], peer["dn"]))
    sig = (_ifindex(iface), tuple(sorted(rows)))
    if _shape_sig.get(iface) == sig:
        return
    _run(["tc", "qdisc", "del", "dev", iface, "root"])
    _run(["tc", "qdisc", "del", "dev", iface, "ingress"])
    def install(args: list[str]) -> None:
        nonlocal ok
        ok = _run(args).returncode == 0 and ok

    ok = True
    if rows:
        # Unclassified traffic (uncapped accounts) bypasses the tree.
        install(["tc", "qdisc", "add", "dev", iface, "root", "handle", "1:", "htb", "default", "0", "r2q", "1000"])
        if any(r[2] for r in rows):
            install(["tc", "qdisc", "add", "dev", iface, "handle", "ffff:", "ingress"])
        for index, ip, up, dn in rows:
            if dn:
                cid = "1:%s" % _minor(index)
                install(["tc", "class", "add", "dev", iface, "parent", "1:", "classid", cid,
                         "htb", "rate", "%dkbit" % dn, "ceil", "%dkbit" % dn,
                         "burst", str(_burst_bytes(dn)), "cburst", str(_burst_bytes(dn))])
                install(["tc", "qdisc", "add", "dev", iface, "parent", cid, "fq_codel"])
                install(["tc", "filter", "add", "dev", iface, "parent", "1:", "protocol", "ip",
                         "prio", "1", "u32", "match", "ip", "dst", ip + "/32", "flowid", cid])
            if up:
                install(["tc", "filter", "add", "dev", iface, "parent", "ffff:", "protocol", "ip",
                         "prio", "1", "u32", "match", "ip", "src", ip + "/32",
                         "police", "rate", "%dkbit" % up, "burst", str(_burst_bytes(up)),
                         "drop", "flowid", ":1"])
    if not ok:
        _shape_sig.pop(iface, None)
        print(f"[warn] WireGuard speed limits were not fully installed on {iface}; will retry", flush=True)
        return
    _shape_sig[iface] = sig


# ── measurement ──────────────────────────────────────────────────────────

def parse_dump(text: str) -> list[dict]:
    """Peer rows of ``wg show <if> dump`` (the first line is the interface)."""
    rows: list[dict] = []
    for i, line in enumerate((text or "").splitlines()):
        parts = line.split("\t")
        if i == 0 or len(parts) < 8:
            continue
        endpoint = parts[2] if parts[2] != "(none)" else ""
        ip = ""
        if endpoint:
            ip = endpoint.rsplit(":", 1)[0].strip("[]")
        try:
            rows.append({
                "publicKey": parts[0],
                "endpointIp": ip,
                "handshake": int(parts[4] or 0),
                "rx": int(parts[5] or 0),
                "tx": int(parts[6] or 0),
            })
        except ValueError:
            continue
    return rows


def _delta(key: str, rx: int, tx: int) -> tuple[int, int]:
    prev = _prev.get(key)
    _prev[key] = [rx, tx]
    if prev is None:
        # Unknown peer (agent restarted with a lost state file): baseline only,
        # never re-bill bytes moved before we started watching.
        return 0, 0
    d_rx = rx - prev[0] if rx >= prev[0] else rx
    d_tx = tx - prev[1] if tx >= prev[1] else tx
    return max(0, d_rx), max(0, d_tx)


def empty_sample() -> dict:
    return {"delta": {}, "down": {}, "up": {}, "online": [], "ips": {},
            "sessions": [], "upTotal": 0, "downTotal": 0}


def sample(now: float | None = None) -> dict:
    """Per-account usage since the previous call, keyed by accountId.

    ``up`` is what the customer sent (peer rx), ``down`` what they received
    (peer tx) — the same convention as the rest of the agent.
    """
    out = empty_sample()
    kinds = installed_kinds()
    if not kinds:
        return out
    now = time.time() if now is None else now
    try:
        # Cheap: a time check, plus one rule check per minute.
        ensure_network()
    except Exception as e:  # noqa: BLE001
        print("[warn] wireguard: firewall check failed: %s" % e, flush=True)
    with _lock:
        desired = dict(_desired.get("all") or {})
        _load_prev()
        changed = False
        for kind in kinds:
            k = KINDS[kind]
            try:
                r = _run([k["tool"], "show", k["iface"], "dump"])
            except Exception:
                r = None
            if r is None or r.returncode != 0:
                # The interface is gone (crashed, stopped, failed restart):
                # nothing answers handshakes until it comes back. Bring it up
                # and reinstall its peers instead of silently skipping it.
                _recover_iface(kind, for_kind(desired, kind), now)
                continue
            rows = parse_dump(r.stdout)
            live = {row["publicKey"] for row in rows}
            mine = for_kind(desired, kind)
            if desired and live != set(mine):
                # Interface restarted (or someone edited it): put the peers back.
                try:
                    _sync_kind(kind, mine)
                except Exception:
                    pass
            for row in rows:
                peer = mine.get(row["publicKey"])
                if not peer or not peer["accountId"]:
                    continue
                acc = peer["accountId"]
                d_up, d_down = _delta("%s:%s" % (kind, row["publicKey"]), row["rx"], row["tx"])
                changed = True
                if d_up or d_down:
                    out["up"][acc] = out["up"].get(acc, 0) + d_up
                    out["down"][acc] = out["down"].get(acc, 0) + d_down
                    out["delta"][acc] = out["delta"].get(acc, 0) + d_up + d_down
                    out["upTotal"] += d_up
                    out["downTotal"] += d_down
                skey = "%s:%s" % (kind, row["publicKey"])
                # A handshake is itself a packet from the client.
                heard = max(_last_rx.get(skey, 0.0), float(row["handshake"] or 0))
                _last_rx[skey] = now if d_up else heard
                fresh = (row["handshake"] > 0 and now - row["handshake"] <= ONLINE_WINDOW_SEC
                         and now - _last_rx.get(skey, 0) <= RECEIVE_WINDOW_SEC)
                if not fresh:
                    _since.pop(skey, None)
                else:
                    started = _since.setdefault(skey, now)
                    if acc not in out["online"]:
                        out["online"].append(acc)
                    if row["endpointIp"]:
                        ips = out["ips"].setdefault(acc, [])
                        if row["endpointIp"] not in ips:
                            ips.append(row["endpointIp"])
                    out["sessions"].append({
                        "user": acc, "accountId": acc, "ip": row["endpointIp"],
                        "protocol": k["protocol"], "transport": "udp",
                        "service": "wireguard", "since": int(started),
                    })
        if changed:
            _save_prev()
    return out


# ── settings from the panel (ports, MTU, AmneziaWG obfuscation) ─────────

ENV_FILE = pathlib.Path("/etc/default/autoscript-node")
ENV_PORT_KEY = {"wg": "WG_PORT", "awg": "AWG_PORT"}
_RESERVED_UDP = {53, 5667}
_applied_sig: list = [""]


def rewrite_conf(text: str, updates: dict[str, str]) -> str:
    """Set ``Key = value`` lines inside [Interface]; missing keys are added
    right after the ListenPort line (or the section header)."""
    lines = (text or "").splitlines()
    out: list[str] = []
    section = ""
    seen: set[str] = set()
    anchor = -1
    for raw in lines:
        stripped = raw.strip()
        if stripped.startswith("["):
            section = stripped.strip("[]").strip().lower()
            out.append(raw)
            if section == "interface":
                anchor = len(out) - 1
            continue
        if section == "interface" and "=" in stripped and not stripped.startswith("#"):
            key = stripped.split("=", 1)[0].strip()
            if key in updates:
                out.append("%s = %s" % (key, updates[key]))
                seen.add(key)
                if key == "ListenPort":
                    anchor = len(out) - 1
                continue
            if key == "ListenPort":
                anchor = len(out) - 1
        out.append(raw)
    missing = [k for k in updates if k not in seen]
    if missing and anchor >= 0:
        for offset, key in enumerate(missing, 1):
            out.insert(anchor + offset, "%s = %s" % (key, updates[key]))
    return "\n".join(out) + "\n"


def _port_busy(port: int) -> bool:
    """True when some other socket already listens on this UDP port."""
    reserved = set(_RESERVED_UDP)
    for env in ("AGENT_PORT", "GRPC_PORT"):
        try:
            reserved.add(int(os.environ.get(env) or 0))
        except ValueError:
            pass
    if port in reserved:
        return True
    try:
        r = _run(["ss", "-Hlun", "sport = :%d" % port])
        return r.returncode == 0 and bool(r.stdout.strip())
    except Exception:
        return False


def _fw_open(port: int | str, old: int | str, proto: str = "udp", label: str = "wireguard") -> None:
    """Let the new port (or ``start:end`` range) in and close the old one
    (ufw / firewalld / iptables — whichever the installer used)."""
    try:
        ufw_port = str(port)
        fw_port = str(port).replace(":", "-") if isinstance(port, str) and ":" in port else str(port)
        if shutil.which("ufw") and "Status: active" in (_run(["ufw", "status"]).stdout or ""):
            _run(["ufw", "allow", "%s/%s" % (ufw_port, proto), "comment", "grvpn " + label], timeout=20)
            if old:
                _run(["ufw", "delete", "allow", "%s/%s" % (str(old), proto)], timeout=20)
            return
        if shutil.which("firewall-cmd") and _run(["firewall-cmd", "--state"]).returncode == 0:
            for extra in ([], ["--permanent"]):
                _run(["firewall-cmd", *extra, "--add-port=%s/%s" % (fw_port, proto)], timeout=20)
                if old:
                    old_fw = str(old).replace(":", "-") if isinstance(old, str) and ":" in old else str(old)
                    _run(["firewall-cmd", *extra, "--remove-port=%s/%s" % (old_fw, proto)], timeout=20)
            return
        if shutil.which("iptables"):
            rule = ["INPUT", "-p", proto, "--dport", str(port), "-j", "ACCEPT"]
            if _run(["iptables", "-C", *rule]).returncode != 0:
                _run(["iptables", "-I", *rule])
            if old:
                _run(["iptables", "-D", "INPUT", "-p", proto, "--dport", str(old), "-j", "ACCEPT"])
            rules = pathlib.Path("/etc/iptables/rules.v4")
            if rules.parent.exists() and shutil.which("iptables-save"):
                saved = _run(["iptables-save"], timeout=10)
                if saved.returncode == 0 and saved.stdout:
                    rules.write_text(saved.stdout)
    except Exception as e:  # noqa: BLE001
        print("[warn] %s: firewall update for %s %s failed: %s" % (label, proto, port, e), flush=True)


def _persist_env(key: str, value: int) -> None:
    """Remember the port so a reinstall/update keeps the panel's choice."""
    try:
        text = ENV_FILE.read_text() if ENV_FILE.exists() else ""
        lines = [ln for ln in text.splitlines() if not ln.startswith(key + "=")]
        lines.append('%s="%d"' % (key, int(value)))
        ENV_FILE.write_text("\n".join(lines) + "\n")
    except Exception:
        pass


def _int_or_none(v) -> int | None:
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def wanted_updates(kind: str, current: dict, want: dict) -> dict[str, str]:
    """Config lines that differ from what the panel asked for."""
    updates: dict[str, str] = {}
    port = _int_or_none(want.get("port"))
    if port and 1 <= port <= 65535 and str(port) != str(current.get("ListenPort", "")).strip():
        updates["ListenPort"] = str(port)
    mtu = _int_or_none(want.get("mtu"))
    if mtu and 1280 <= mtu <= 1500 and str(mtu) != str(current.get("MTU", "")).strip():
        updates["MTU"] = str(mtu)
    if kind == "awg":
        for p in ("S1", "S2", "H1", "H2", "H3", "H4"):
            v = _int_or_none(want.get(p.lower()))
            if v is not None and v >= 0 and str(v) != str(current.get(p, "")).strip():
                updates[p] = str(v)
    return updates


def apply_settings(settings) -> list[str]:
    """Bring each installed interface in line with the panel's settings.
    Returns the flavours that were changed (and restarted)."""
    if not isinstance(settings, dict):
        return []
    sig = json.dumps(settings, sort_keys=True)
    if _applied_sig[0] == sig:
        return []
    changed: list[str] = []
    failed_restart = False
    for kind in installed_kinds():
        want = settings.get(kind)
        if not isinstance(want, dict):
            continue
        k = KINDS[kind]
        try:
            text = pathlib.Path(k["conf"]).read_text()
        except Exception:
            continue
        current = parse_conf(text)
        updates = wanted_updates(kind, current, want)
        if "ListenPort" in updates and _port_busy(int(updates["ListenPort"])):
            print("[warn] wireguard: udp %s is already in use on this server — keeping %s for %s"
                  % (updates["ListenPort"], current.get("ListenPort"), kind), flush=True)
            updates.pop("ListenPort")
        if not updates:
            continue
        path = pathlib.Path(k["conf"])
        tmp = path.with_suffix(".tmp")
        try:
            tmp.write_text(rewrite_conf(text, updates))
            os.chmod(tmp, 0o600)
            tmp.replace(path)
        except Exception as e:  # noqa: BLE001
            print("[warn] wireguard: could not rewrite %s: %s" % (path, e), flush=True)
            continue
        if "ListenPort" in updates:
            _fw_open(int(updates["ListenPort"]), _int_or_none(current.get("ListenPort")) or 0)
            _persist_env(ENV_PORT_KEY[kind], int(updates["ListenPort"]))
        try:
            rr = _run(["systemctl", "restart", k["unit"]], timeout=30)
            if rr.returncode != 0:
                print("[warn] wireguard: restarting %s failed: %s"
                      % (k["unit"], ((rr.stderr or rr.stdout or "").strip())[:300]), flush=True)
        except Exception as e:  # noqa: BLE001
            print("[warn] wireguard: restarting %s failed: %s" % (k["unit"], e), flush=True)
        if not _iface_up(k["iface"]):
            # Do not remember these settings as applied: the next push retries
            # instead of leaving the server with no listener at all.
            _info_cache.pop(kind, None)
            print("[warn] wireguard: %s is down after the settings change" % k["iface"], flush=True)
            failed_restart = True
        _info_cache.pop(kind, None)
        print("[info] wireguard: %s now %s" % (kind, ", ".join("%s=%s" % i for i in updates.items())),
              flush=True)
        changed.append(kind)
    if changed:
        with _lock:
            _shape_sig.clear()
        try:
            _sync_peers()
        except Exception as e:  # noqa: BLE001
            print("[warn] wireguard: resync after settings change failed: %s" % e, flush=True)
    if not failed_restart:
        _applied_sig[0] = sig
    return changed
