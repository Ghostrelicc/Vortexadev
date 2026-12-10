"""WireGuard/AmneziaWG must keep UDP in, forwarding and NAT after firewall resets."""
from __future__ import annotations

import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import wg  # noqa: E402

TARGETS = [("wg", "grvpn-wg", 51820, "10.66"), ("awg", "grvpn-awg", 51821, "10.67")]


class _Result:
    def __init__(self, rc: int, stdout: str = "") -> None:
        self.returncode, self.stdout, self.stderr = rc, stdout, ""


class _FakeIptables:
    """Remembers rules per (binary, table, chain) and answers -C/-A/-I/-D/-N/-F."""

    def __init__(self) -> None:
        self.rules: dict[tuple, list[list[str]]] = {}
        self.calls: list[list[str]] = []

    def __call__(self, cmd, data=None, timeout=5.0):
        self.calls.append(list(cmd))
        if cmd[0] not in ("iptables", "ip6tables"):
            return _Result(1)
        args = list(cmd[1:])
        table = "filter"
        if args[:1] == ["-t"]:
            table, args = args[1], args[2:]
        op, chain, rule = args[0], args[1], args[2:]
        if op == "-I" and rule and rule[0].isdigit():
            rule = rule[1:]
        key = (cmd[0], table, chain)
        cur = self.rules.setdefault(key, [])
        if op == "-C":
            return _Result(0 if rule in cur else 1)
        if op == "-S":
            lines = ["-P %s ACCEPT" % chain] + ["-A %s %s" % (chain, " ".join(r)) for r in cur]
            return _Result(0, "\n".join(lines) + "\n")
        if op in ("-A",):
            cur.append(rule)
        elif op == "-I":
            cur.insert(0, rule)
        elif op == "-D":
            if rule in cur:
                cur.remove(rule)
                return _Result(0)
            return _Result(1)
        elif op == "-F":
            cur.clear()
        return _Result(0)


class NetworkRulesTest(unittest.TestCase):
    def test_both_listen_ports_are_opened_for_udp(self):
        rules = wg.network_rules(TARGETS)["GRVPN_WG_IN"]
        self.assertIn(["-p", "udp", "--dport", "51820", "-j", "ACCEPT"], rules)
        self.assertIn(["-p", "udp", "--dport", "51821", "-j", "ACCEPT"], rules)

    def test_each_tunnel_network_is_shared_to_the_internet(self):
        nat = wg.network_rules(TARGETS)["GRVPN_WG_NAT"]
        self.assertIn(["-s", "10.66.0.0/16", "!", "-d", "10.66.0.0/16", "-j", "MASQUERADE"], nat)
        self.assertIn(["-s", "10.67.0.0/16", "!", "-d", "10.67.0.0/16", "-j", "MASQUERADE"], nat)

    def test_tunnel_traffic_is_forwarded_both_ways(self):
        fwd = wg.network_rules(TARGETS)["GRVPN_WG_FWD"]
        self.assertIn(["-i", "grvpn-awg", "-j", "ACCEPT"], fwd)
        self.assertIn(["-o", "grvpn-wg", "-m", "conntrack", "--ctstate",
                       "RELATED,ESTABLISHED", "-j", "ACCEPT"], fwd)


class EnsureNetworkTest(unittest.TestCase):
    def setUp(self) -> None:
        wg._net_state.update({"sig": None, "at": 0.0})
        self.fake = _FakeIptables()
        self.patches = [
            mock.patch.object(wg, "network_targets", lambda: list(TARGETS)),
            mock.patch.object(wg, "_run", self.fake),
            mock.patch.object(wg, "_forwarding_on", lambda: None),
            mock.patch.object(wg.shutil, "which", lambda name: "/usr/sbin/" + name
                              if name in ("iptables", "ip6tables") else None),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self) -> None:
        for p in self.patches:
            p.stop()

    def test_chains_hang_off_the_top_of_input_forward_and_postrouting(self):
        self.assertTrue(wg.ensure_network(now=1000))
        self.assertEqual(self.fake.rules[("iptables", "filter", "INPUT")][0], ["-j", "GRVPN_WG_IN"])
        self.assertEqual(self.fake.rules[("iptables", "filter", "FORWARD")][0], ["-j", "GRVPN_WG_FWD"])
        self.assertEqual(self.fake.rules[("iptables", "nat", "POSTROUTING")][0], ["-j", "GRVPN_WG_NAT"])
        self.assertIn(["-p", "udp", "--dport", "51821", "-j", "ACCEPT"],
                      self.fake.rules[("ip6tables", "filter", "GRVPN_WG_IN")])

    def test_a_firewall_reset_is_repaired_on_the_next_minute_check(self):
        wg.ensure_network(now=1000)
        # Something (ufw --force reset, a rule file restore) wipes INPUT.
        self.fake.rules[("iptables", "filter", "INPUT")] = [["-j", "REJECT"]]
        self.assertFalse(wg.ensure_network(now=1030))  # still within the minute
        self.assertTrue(wg.ensure_network(now=1061))
        self.assertEqual(self.fake.rules[("iptables", "filter", "INPUT")][0], ["-j", "GRVPN_WG_IN"])

    def test_intact_rules_are_left_alone(self):
        wg.ensure_network(now=1000)
        self.assertFalse(wg.ensure_network(now=1100))

    def test_a_reject_inserted_above_our_jump_is_moved_below_it(self):
        # Oracle Cloud images / restored rule files: the jump still exists,
        # but a REJECT ahead of it eats every handshake.
        wg.ensure_network(now=1000)
        self.fake.rules[("iptables", "filter", "INPUT")].insert(
            0, ["-j", "REJECT", "--reject-with", "icmp-host-prohibited"])
        self.assertTrue(wg.ensure_network(now=1061))
        self.assertEqual(self.fake.rules[("iptables", "filter", "INPUT")][0], ["-j", "GRVPN_WG_IN"])

    def test_a_lost_ipv6_opening_is_repaired(self):
        wg.ensure_network(now=1000)
        self.fake.rules[("ip6tables", "filter", "INPUT")] = []
        self.assertTrue(wg.ensure_network(now=1061))
        self.assertEqual(self.fake.rules[("ip6tables", "filter", "INPUT")][0], ["-j", "GRVPN_WG_IN"])

    def test_a_port_change_replaces_the_old_opening(self):
        wg.ensure_network(now=1000)
        moved = [("wg", "grvpn-wg", 40000, "10.66")]
        with mock.patch.object(wg, "network_targets", lambda: moved):
            self.assertTrue(wg.ensure_network(now=1001))
        rules = self.fake.rules[("iptables", "filter", "GRVPN_WG_IN")]
        self.assertEqual(rules, [["-p", "udp", "--dport", "40000", "-j", "ACCEPT"]])


class InterfaceRecoveryTest(unittest.TestCase):
    def setUp(self) -> None:
        wg._recover_at.clear()

    def test_a_stopped_interface_is_started_and_its_peers_restored(self):
        calls = {"up": 0, "sync": 0}

        def ensure_up(kind):
            calls["up"] += 1
            return True

        def sync(kind, peers):
            calls["sync"] += 1

        with mock.patch.object(wg, "installed_kinds", lambda: ["wg"]), \
             mock.patch.object(wg, "ensure_network", lambda *a, **k: False), \
             mock.patch.object(wg, "_run", lambda *a, **k: _Result(1)), \
             mock.patch.object(wg, "_ensure_up", ensure_up), \
             mock.patch.object(wg, "_sync_kind", sync):
            wg.sample(now=1000)
            wg.sample(now=1010)   # throttled: at most once a minute
            wg.sample(now=1061)
        self.assertEqual(calls, {"up": 2, "sync": 2})


class TargetsTest(unittest.TestCase):
    def test_listen_port_is_read_from_the_interface_config(self):
        with tempfile.TemporaryDirectory() as d:
            conf = pathlib.Path(d) / "grvpn-wg.conf"
            conf.write_text("[Interface]\nPrivateKey = x\nListenPort = 51999\n")
            kinds = {"wg": {**wg.KINDS["wg"], "conf": str(conf)}}
            with mock.patch.object(wg, "KINDS", kinds), \
                 mock.patch.object(wg, "installed_kinds", lambda: ["wg"]):
                self.assertEqual(wg.network_targets(), [("wg", "grvpn-wg", 51999, "10.66")])


if __name__ == "__main__":
    unittest.main()


def test_failed_fifty_megabit_peer_shaping_is_retried():
    calls = []
    failed = True

    def tc(cmd):
        calls.append(cmd)
        return _Result(1 if failed and "police" in cmd else 0)

    with (
        mock.patch.object(wg, "_shape_sig", {}),
        mock.patch.object(wg.shutil, "which", return_value="/sbin/tc"),
        mock.patch.object(wg, "_ifindex", return_value="4"),
        mock.patch.object(wg, "_run", side_effect=tc),
    ):
        users = {"pubkey": {"index": 1, "up": 50000, "dn": 50000}}
        wg._shape("wg", users)
        assert not wg._shape_sig
        failed = False
        calls.clear()
        wg._shape("wg", users)
        assert wg._shape_sig
        down = next(cmd for cmd in calls if cmd[:3] == ["tc", "class", "add"])
        up = next(cmd for cmd in calls if "police" in cmd)
        assert down[down.index("ceil") + 1] == "50000kbit"
        assert up[up.index("rate") + 1] == "50000kbit"
