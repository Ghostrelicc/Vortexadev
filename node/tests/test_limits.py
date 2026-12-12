"""Regression tests for per-IP shaping bugs (see node/agent/services/limits.py).

Covers:
  (a) Bug 1 — a rate change on an already-shaped IP actually re-runs
      `tc class replace` instead of being silently skipped.
  (b) Bug 2 — no two concurrently-active IPs are ever handed the same
      classid, even under many simulated IPs.
  (c) Bug 2 — a classid is returned to the pool when its IP ages out and
      then reused on the next allocation (no unbounded growth).
  (d) Bug 3 — _shape() bails when it sees a foreign htb root qdisc, and
      the install-time guards refuse to co-enable both shaping paths.
"""
from __future__ import annotations

import os
import pathlib
import sys
from unittest import mock

# Import the module under test.
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from agent.services import limits  # noqa: E402


def test_wireguard_routes_are_detected_from_the_applied_xray_config(monkeypatch, tmp_path):
    from agent.services import xray_config
    import json

    config = tmp_path / "config.json"
    config.write_text(json.dumps({
        "outbounds": [{"tag": "warp", "protocol": "wireguard"}, {"tag": "mk-42", "protocol": "freedom"}],
        "routing": {"rules": [
            {"user": ["warp-customer"], "outboundTag": "warp"},
            {"user": ["direct-customer"], "outboundTag": "mk-42"},
            {"outboundTag": "warp"},
        ]},
    }), encoding="utf-8")
    monkeypatch.setattr(xray_config, "CFG", config)
    assert limits._wireguard_routed_accounts({}) == {"warp-customer"}


def _reset_state():
    limits._ip_class.clear()
    limits._used_cids.clear()
    limits._free_cids.clear()
    limits._next_cid[0] = limits._MIN_CID
    limits._shaped.clear()
    limits._mark_shaped.clear()
    limits._mark_refreshed.clear()
    limits._foreign_qdisc[0] = False


def _fake_shell(qdisc_show_out: str = "qdisc htb 1: root ... default 0xfff0 r2q 1000",
                ifb_show_out: str = "qdisc htb 1: root ... default 0xfff0 r2q 1000",
                ingress: bool = True):
    """Build a subprocess.run stand-in that records calls and returns
    plausible tc output so _tc_root() thinks our tree is already there.
    """
    calls: list[list[str]] = []

    def run(cmd, capture_output=False, text=False, timeout=None):
        calls.append(list(cmd))
        out = ""
        if cmd[:2] == ["ip", "route"]:
            out = "1.1.1.1 via 10.0.0.1 dev eth0 src 10.0.0.2"
        elif cmd[:3] == ["tc", "qdisc", "show"]:
            dev = cmd[cmd.index("dev") + 1] if "dev" in cmd else ""
            if dev == limits.IFB:
                out = ifb_show_out
            else:
                out = qdisc_show_out + ("\nqdisc ingress ffff:" if ingress else "")
        return mock.Mock(returncode=0, stdout=out, stderr="")

    return run, calls


def test_rate_change_reapplies_tc_class():
    """Bug 1: changing up/dn kbps for an already-shaped IP must re-run
    `tc class replace`, not be short-circuited by the _shaped cache."""
    _reset_state()
    run, calls = _fake_shell()
    with mock.patch.object(limits.subprocess, "run", side_effect=run), \
         mock.patch.object(limits.shutil, "which", return_value="/usr/sbin/tc"):
        limits._shape("10.0.0.5", up_kbps=1000, dn_kbps=2000)
        first = [c for c in calls if c[:2] == ["tc", "class"] and "replace" in c]
        assert first, "expected initial tc class replace calls"

        calls.clear()
        # Same IP, DIFFERENT rate — must not be skipped.
        limits._shape("10.0.0.5", up_kbps=5000, dn_kbps=8000)
        second = [c for c in calls if c[:2] == ["tc", "class"] and "replace" in c]
        assert second, "rate change was silently skipped (Bug 1 regression)"
        joined = " ".join(" ".join(c) for c in second)
        assert "5000kbit" in joined and "8000kbit" in joined
        assert "9000kbit" not in joined and "10800kbit" not in joined
        assert "13500kbit" not in joined and "14580kbit" not in joined, (
            "tc classes must keep rate/ceil at the admin cap instead of adding hidden headroom"
        )

        # Identical repeat call — SHOULD be skipped.
        calls.clear()
        limits._shape("10.0.0.5", up_kbps=5000, dn_kbps=8000)
        assert not [c for c in calls if c[:2] == ["tc", "class"]], \
            "unchanged rate should be a no-op"


def test_unlimited_speed_removes_our_qdisc_roots():
    """Unlimited up/down must bypass our tc shaper completely."""
    _reset_state()
    run, calls = _fake_shell()
    with mock.patch.object(limits.subprocess, "run", side_effect=run), \
         mock.patch.object(limits.shutil, "which", return_value="/usr/sbin/tc"):
        limits._cleanup_shaping_if_idle({"alice": {"up": 0, "dn": 0, "ipLimit": 1}})

    joined = [" ".join(c) for c in calls]
    assert any(c == "tc qdisc del dev eth0 ingress" for c in joined)
    assert any(c == "tc qdisc del dev eth0 root" for c in joined)
    assert any(c == f"tc qdisc del dev {limits.IFB} root" for c in joined)
    assert not any("qdisc add" in c for c in joined), (
        "unlimited users must not create shaping qdiscs"
    )


def test_clearing_speed_limit_removes_shape():
    """Bug 4: removing a configured speed limit immediately unthrottles the IP."""
    _reset_state()
    calls: list[list[str]] = []
    with mock.patch.object(limits, "_release_classid", side_effect=lambda ip: calls.append(["release", ip])):
        limits._ip_class["10.0.0.8"] = 123
        limits._shaped["10.0.0.8"] = (123, 1000, 1000)
        limits._shape("10.0.0.8", up_kbps=0, dn_kbps=0)
    assert calls == [["release", "10.0.0.8"]]


def test_no_classid_collisions_across_many_ips():
    """Bug 2: N concurrent IPs must all receive distinct classids."""
    _reset_state()
    ips = [f"10.{a}.{b}.{c}" for a in range(1, 6) for b in range(1, 11) for c in range(1, 11)]
    cids = [limits._allocate_classid(ip) for ip in ips]
    assert 0 not in cids, "pool should not be exhausted at ~500 IPs"
    assert len(set(cids)) == len(cids), "classid collision detected"
    assert limits.OUR_CATCHALL not in cids, "must never hand out the catch-all classid"


def test_classid_reclaimed_after_ip_ages_out():
    """Bug 2: releasing an IP returns its classid to the pool for reuse."""
    _reset_state()
    with mock.patch.object(limits, "_sh", return_value=0), \
         mock.patch.object(limits.shutil, "which", return_value="/usr/sbin/tc"), \
         mock.patch.object(limits, "_wan_dev", return_value="eth0"):
        cid_a = limits._allocate_classid("10.1.1.1")
        cid_b = limits._allocate_classid("10.1.1.2")
        assert cid_a != cid_b
        limits._release_classid("10.1.1.1")
        assert "10.1.1.1" not in limits._ip_class
        assert cid_a not in limits._used_cids
        # The next fresh IP should be able to reuse cid_a from the free list.
        cid_c = limits._allocate_classid("10.1.1.3")
        assert cid_c == cid_a, "released classid should be reused before growing the pool"


def test_shape_bails_on_foreign_qdisc():
    """Bug 3: _shape must not install classes if a foreign htb root exists."""
    _reset_state()
    legacy = "qdisc htb 1: root refcnt 2 r2q 10 default 999 direct_packets_stat 0"
    run, calls = _fake_shell(qdisc_show_out=legacy, ifb_show_out=legacy)
    with mock.patch.object(limits.subprocess, "run", side_effect=run), \
         mock.patch.object(limits.shutil, "which", return_value="/usr/sbin/tc"):
        limits._shape("10.0.0.9", up_kbps=1000, dn_kbps=2000)
    assert limits._foreign_qdisc[0] is True
    replaces = [c for c in calls if c[:2] == ["tc", "class"] and "replace" in c]
    assert not replaces, "must not install per-IP classes over a foreign htb root"


def test_mark_shape_is_periodically_reapplied(monkeypatch):
    """A stale userspace cache must not outlive kernel tc state."""
    _reset_state()
    now = [100.0]
    calls: list[list[str]] = []
    monkeypatch.setattr(limits.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(limits.shutil, "which", lambda _: "/usr/sbin/tc")
    monkeypatch.setattr(limits, "_wan_dev", lambda: "eth0")
    monkeypatch.setattr(limits, "_tc_root", lambda dev, need_ingress=False: True)
    monkeypatch.setattr(limits.marks, "slot_for", lambda _: 1)
    monkeypatch.setattr(limits.marks, "mark_for", lambda name, plane=0: 0x20000 + plane)
    monkeypatch.setattr(limits, "_sh", lambda cmd: calls.append(cmd) or 0)
    monkeypatch.setattr(limits, "_leaf", lambda *args: None)
    assert limits._shape_marked("alice", 1000, 2000)
    first = len(calls)
    assert limits._shape_marked("alice", 1000, 2000)
    assert len(calls) == first
    now[0] += limits.MARK_REFRESH_SEC + 1
    assert limits._shape_marked("alice", 1000, 2000)
    assert len(calls) > first


def test_ingress_redirect_filter_self_heals_when_qdisc_survives():
    """A surviving ingress qdisc must not hide a missing connmark filter."""
    _reset_state()
    run, calls = _fake_shell(ingress=True)
    with mock.patch.object(limits.subprocess, "run", side_effect=run), \
         mock.patch.object(limits.shutil, "which", return_value="/usr/sbin/tc"):
        assert limits._tc_root("eth0", need_ingress=True)
    assert any(c[:3] == ["tc", "filter", "add"] and "connmark" in c for c in calls)


def test_ipv4_mapped_peer_is_shaped_as_real_ipv4(monkeypatch):
    """Dual-stack logs may spell a direct peer as ::ffff:a.b.c.d."""
    _reset_state()
    limits._limits.clear()
    limits._seen.clear()
    limits._limits["alice"] = {"up": 10_000, "dn": 10_000, "ipLimit": 0}
    limits._seen["alice"] = {"::ffff:203.0.113.7": 100.0}
    shaped: list[str] = []
    monkeypatch.setattr(limits.time, "time", lambda: 100.0)
    monkeypatch.setattr(limits, "_tail_access", lambda state: [])
    monkeypatch.setattr(limits, "_ssh_sessions", lambda: [])
    monkeypatch.setattr(limits, "_wan_peers", lambda: {"203.0.113.7"})
    monkeypatch.setattr(limits, "_shape", lambda ip, up, dn: shaped.append(ip) or True)
    monkeypatch.setattr(limits, "_cleanup_shaping_if_idle", lambda table: None)
    limits._tick({})
    assert shaped == ["203.0.113.7"]


def test_install_scripts_guard_against_coexistence():
    """Bug 3: both installers must explicitly refuse to enable the other path."""
    repo = pathlib.Path(__file__).resolve().parents[2]
    node_sh = (repo / "node" / "install.sh").read_text()
    backend_sh = (repo / "backend" / "install.sh").read_text()
    assert "autoscript-ip-limit" in node_sh and "refusing to enable" in node_sh, \
        "node/install.sh must detect+refuse the legacy shaper"
    assert "autoscript-node.service" in backend_sh, \
        "backend/install.sh must detect the new node agent"


def test_fifty_megabit_account_uses_valid_hex_classes_in_both_directions():
    _reset_state()
    calls = []

    def tc(cmd):
        calls.append(cmd)
        for arg in ("flowid", "classid", "parent"):
            if arg in cmd:
                value = cmd[cmd.index(arg) + 1].partition(":")[2]
                if value and not 0 < int(value, 16) <= 0xffff:
                    return 1
        return 0

    with (
        mock.patch.object(limits.shutil, "which", return_value="/sbin/tc"),
        mock.patch.object(limits, "_wan_dev", return_value="eth0"),
        mock.patch.object(limits, "_tc_root", return_value=True),
        mock.patch.object(limits, "_sh", side_effect=tc),
        mock.patch.object(limits.marks, "slot_for", return_value=30000),
        mock.patch.object(limits.marks, "mark_for", side_effect=lambda name, plane: (60000 + plane) << 16),
    ):
        assert limits._shape_marked("account", 50000, 50000)
        classes = [cmd for cmd in calls if cmd[:3] == ["tc", "class", "replace"]]
        assert len(classes) == 4
        assert all(cmd[cmd.index("rate") + 1] == cmd[cmd.index("ceil") + 1] == "50000kbit"
                   for cmd in classes)
        assert len({cmd[cmd.index("classid") + 1] for cmd in classes}) == 2
        calls.clear()
        assert limits._shape_marked("account", 0, 50000)
        assert any(cmd[:3] == ["tc", "filter", "del"] and "eth0" in cmd for cmd in calls)
        assert any(cmd[:3] == ["tc", "filter", "del"] and limits.IFB in cmd for cmd in calls)


def test_previous_managed_root_is_migrated():
    _reset_state()
    run, calls = _fake_shell(qdisc_show_out="qdisc htb 1: root ... default 0x9999 r2q 1000")
    with mock.patch.object(limits.subprocess, "run", side_effect=run):
        assert limits._ensure_htb("eth0")
    assert ["tc", "qdisc", "del", "dev", "eth0", "root"] in calls
    assert any(cmd[:3] == ["tc", "qdisc", "replace"] and limits.OUR_DEFAULT in cmd for cmd in calls)


def test_ssh_marks_distinguish_the_customer_socket_from_its_outbound_connections():
    from agent.services import marks, sshsess
    rules = []
    users = [{"username": "demo", "protocol": "ssh", "accountId": "account"}]
    with (
        mock.patch.object(marks, "_ensure_chains", return_value=True),
        mock.patch.object(marks, "_flush"),
        mock.patch.object(marks, "_bins", return_value=["iptables"]),
        mock.patch.object(marks, "slot_for", return_value=1),
        mock.patch.object(marks, "_uid_of", return_value=1001),
        mock.patch.object(sshsess, "login_for", return_value="grvpn-demo"),
        mock.patch.object(marks, "_add_rule", side_effect=lambda binary, rule: rules.append(rule)),
    ):
        entry = marks.sync(users)["account"]
    owner_rules = {rule[rule.index("--ctdir") + 1]: rule[-1] for rule in rules if "--uid-owner" in rule}
    assert owner_rules == {
        "REPLY": f"{hex(entry['ssh'])}/{hex(marks.MASK)}",
        "ORIGINAL": f"{hex(entry['xray'])}/{hex(marks.MASK)}",
    }
