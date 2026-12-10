"""WireGuard / AmneziaWG data plane: peers, per-account usage and presence."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import pathlib
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import wg  # noqa: E402

PUB_A = "A" * 43 + "="
PUB_B = "B" * 43 + "="


def _dump(rows: list[tuple]) -> str:
    head = "privkey\tpubkey\t51820\toff"
    lines = [head]
    for pub, endpoint, handshake, rx, tx in rows:
        lines.append("\t".join([pub, "(none)", endpoint, "10.66.0.2/32",
                                str(handshake), str(rx), str(tx), "off"]))
    return "\n".join(lines) + "\n"


class _FakeTool:
    """Stands in for `wg`/`awg`: answers `show <if> dump` from a script."""

    def __init__(self) -> None:
        self.dump = {"grvpn-wg": _dump([])}
        self.calls: list[list[str]] = []

    def __call__(self, cmd, data=None, timeout=5.0):
        self.calls.append(list(cmd))
        out = ""
        if len(cmd) >= 4 and cmd[1] == "show" and cmd[3] == "dump":
            out = self.dump.get(cmd[2], "")
        elif len(cmd) >= 4 and cmd[1] == "show" and cmd[3] == "peers":
            out = "\n".join(r.split("\t")[0] for r in self.dump.get(cmd[2], "").splitlines()[1:])
        return subprocess.CompletedProcess(cmd, 0, out, "")


class WireGuardTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        wg.STATE = pathlib.Path(self.tmp.name) / "wg-counters.json"
        wg._prev.clear()
        wg._prev_loaded[0] = True
        wg._desired.clear()
        wg._since.clear()
        wg._shape_sig.clear()
        self.tool = _FakeTool()
        self.patches = [
            mock.patch.object(wg, "_run", self.tool),
            mock.patch.object(wg, "installed_kinds", lambda: ["wg"]),
            mock.patch.object(wg, "_ensure_up", lambda kind: True),
            mock.patch.object(wg.shutil, "which", lambda name: None),  # no tc
        ]
        for p in self.patches:
            p.start()

    def tearDown(self) -> None:
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def _users(self):
        return [
            {"username": "alice", "accountId": "acc-alice", "publicKey": PUB_A, "wgIndex": 1},
            {"username": "bob", "accountId": "acc-bob", "publicKey": PUB_B, "wgIndex": 2},
        ]

    def test_client_ip_slots(self) -> None:
        self.assertEqual(wg.client_ip("10.66", 1), "10.66.0.2")
        self.assertEqual(wg.client_ip("10.67", 300), "10.67.1.45")
        self.assertEqual(wg.client_ip("10.66", 0), "")
        self.assertEqual(wg.client_ip("10.66", wg.MAX_INDEX + 1), "")

    def test_accounts_without_valid_key_or_slot_are_not_peers(self) -> None:
        got = wg.desired_from([
            {"username": "x", "publicKey": "short", "wgIndex": 1},
            {"username": "y", "publicKey": PUB_A, "wgIndex": 0},
            {"username": "z", "accountId": "acc-z", "publicKey": PUB_B, "wgIndex": 5},
        ])
        self.assertEqual(list(got), [PUB_B])
        self.assertEqual(got[PUB_B]["accountId"], "acc-z")

    def test_apply_adds_peer_with_its_own_tunnel_address(self) -> None:
        wg.apply_users(self._users())
        adds = [c for c in self.tool.calls if c[1:3] == ["set", "grvpn-wg"]]
        self.assertIn(["wg", "set", "grvpn-wg", "peer", PUB_A, "allowed-ips", "10.66.0.2/32"], adds)
        self.assertIn(["wg", "set", "grvpn-wg", "peer", PUB_B, "allowed-ips", "10.66.0.3/32"], adds)

    def test_blocked_account_peer_is_removed(self) -> None:
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "1.2.3.4:5000", 0, 0, 0), (PUB_B, "", 0, 0, 0)])
        wg.apply_users(self._users()[:1])  # bob expired / over quota -> absent
        self.assertIn(["wg", "set", "grvpn-wg", "peer", PUB_B, "remove"], self.tool.calls)

    def test_usage_is_per_account_and_direction(self) -> None:
        wg.apply_users(self._users())
        now = 1_000_000.0
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "1.2.3.4:5000", int(now) - 10, 1000, 5000),
                                           (PUB_B, "", 0, 0, 0)])
        first = wg.sample(now)
        # Peer counters start at zero when the peer is added: all of it is new.
        self.assertEqual(first["up"]["acc-alice"], 1000)    # customer sent
        self.assertEqual(first["down"]["acc-alice"], 5000)  # customer received
        self.assertNotIn("acc-bob", first["delta"])
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "1.2.3.4:5000", int(now), 1500, 9000),
                                           (PUB_B, "", 0, 0, 0)])
        second = wg.sample(now + 3)
        self.assertEqual(second["delta"]["acc-alice"], 500 + 4000)
        self.assertEqual(second["upTotal"], 500)
        self.assertEqual(second["downTotal"], 4000)

    def test_online_needs_recent_handshake_and_reports_device_ip(self) -> None:
        wg.apply_users(self._users())
        now = 2_000_000.0
        self.tool.dump["grvpn-wg"] = _dump([
            (PUB_A, "203.0.113.9:41000", int(now) - 30, 0, 0),
            (PUB_B, "198.51.100.7:41000", int(now) - wg.ONLINE_WINDOW_SEC - 5, 0, 0),
        ])
        got = wg.sample(now)
        self.assertEqual(got["online"], ["acc-alice"])
        self.assertEqual(got["ips"], {"acc-alice": ["203.0.113.9"]})
        self.assertEqual(got["sessions"][0]["protocol"], "wireguard")

    def test_peer_without_received_bytes_goes_offline_within_receive_window(self) -> None:
        wg.apply_users(self._users())
        now = 3_000_000.0
        hs = int(now) - 60  # handshake 60 s ago, still inside the 3-minute window
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "203.0.113.9:41000", hs, 7000, 0), (PUB_B, "", 0, 0, 0)])
        wg.sample(now - 50)  # last bytes from the client 50 s ago
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "203.0.113.9:41000", hs, 7000, 0), (PUB_B, "", 0, 0, 0)])
        got = wg.sample(now)
        self.assertNotIn("acc-alice", got["online"])

    def test_ipv6_endpoint(self) -> None:
        rows = wg.parse_dump(_dump([(PUB_A, "[2001:db8::5]:51820", 1, 2, 3)]))
        self.assertEqual(rows[0]["endpointIp"], "2001:db8::5")

    def test_counters_survive_agent_restart_without_rebilling(self) -> None:
        wg.apply_users(self._users())
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "", 0, 4000, 4000), (PUB_B, "", 0, 0, 0)])
        wg.sample(1.0)
        # Agent restarts: memory is gone, the state file remains.
        wg._prev.clear()
        wg._prev_loaded[0] = False
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "", 0, 4100, 4000), (PUB_B, "", 0, 0, 0)])
        got = wg.sample(2.0)
        self.assertEqual(got["delta"], {"acc-alice": 100})

    def test_interface_restart_resets_counters_without_losing_new_bytes(self) -> None:
        wg.apply_users(self._users())
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "", 0, 9000, 9000), (PUB_B, "", 0, 0, 0)])
        wg.sample(1.0)
        self.tool.dump["grvpn-wg"] = _dump([(PUB_A, "", 0, 300, 200), (PUB_B, "", 0, 0, 0)])
        got = wg.sample(2.0)
        self.assertEqual(got["delta"], {"acc-alice": 500})

    def test_awg_obfuscation_values_are_published_but_not_private_key(self) -> None:
        conf = ("[Interface]\nPrivateKey = secret\nListenPort = 51821\nMTU = 1420\n"
                "Jc = 5\nJmin = 40\nJmax = 70\nS1 = 20\nS2 = 30\n"
                "H1 = 11\nH2 = 22\nH3 = 33\nH4 = 44\n")
        path = pathlib.Path(self.tmp.name) / "grvpn-awg.conf"
        path.write_text(conf)
        kinds = dict(wg.KINDS)
        kinds["awg"] = dict(wg.KINDS["awg"], conf=str(path))
        with mock.patch.object(wg, "KINDS", kinds), \
             mock.patch.object(wg, "installed_kinds", lambda: ["awg"]), \
             mock.patch.object(wg, "_public_key", lambda kind, priv: PUB_A):
            wg._info_cache.clear()
            info = wg.public_info()
        self.assertEqual(info["awg"]["publicKey"], PUB_A)
        self.assertEqual(info["awg"]["port"], 51821)
        self.assertEqual(info["awg"]["jc"], 5)
        self.assertEqual(info["awg"]["h4"], 44)
        self.assertNotIn("secret", repr(info))


class FlavourAndSettingsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        wg.STATE = pathlib.Path(self.tmp.name) / "wg-counters.json"
        wg._prev.clear()
        wg._prev_loaded[0] = True
        wg._desired.clear()
        wg._shape_sig.clear()
        wg._applied_sig[0] = ""
        self.tool = _FakeTool()
        self.tool.dump["grvpn-awg"] = _dump([])

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_each_account_is_a_peer_on_its_own_flavour_only(self) -> None:
        users = [
            {"username": "w", "accountId": "acc-w", "publicKey": PUB_A, "wgIndex": 1, "kind": "wg"},
            {"username": "a", "accountId": "acc-a", "publicKey": PUB_B, "wgIndex": 2,
             "protocol": "amneziawg", "kind": "awg"},
        ]
        with mock.patch.object(wg, "_run", self.tool), \
             mock.patch.object(wg, "installed_kinds", lambda: ["wg", "awg"]), \
             mock.patch.object(wg, "_ensure_up", lambda kind: True), \
             mock.patch.object(wg.shutil, "which", lambda name: None):
            wg.apply_users(users)
        adds = [c for c in self.tool.calls if "allowed-ips" in c]
        self.assertIn(["wg", "set", "grvpn-wg", "peer", PUB_A, "allowed-ips", "10.66.0.2/32"], adds)
        self.assertIn(["awg", "set", "grvpn-awg", "peer", PUB_B, "allowed-ips", "10.67.0.3/32"], adds)
        self.assertEqual(len(adds), 2)

    def test_old_panel_entries_without_flavour_go_on_both(self) -> None:
        got = wg.desired_from([{"username": "x", "publicKey": PUB_A, "wgIndex": 1}])
        self.assertEqual(set(got[PUB_A]["kinds"]), {"wg", "awg"})

    def test_rewrite_conf_changes_only_interface_values(self) -> None:
        text = ("[Interface]\nPrivateKey = k\nAddress = 10.67.0.1/16\nListenPort = 51821\nMTU = 1420\n"
                "S1 = 20\nPostUp = echo\n\n[Peer]\nListenPort = 9\n")
        out = wg.rewrite_conf(text, {"ListenPort": "40001", "MTU": "1380", "S1": "33", "H1": "77"})
        conf = wg.parse_conf(out)
        self.assertEqual(conf["ListenPort"], "40001")
        self.assertEqual(conf["MTU"], "1380")
        self.assertEqual(conf["S1"], "33")
        self.assertEqual(conf["H1"], "77")
        self.assertEqual(conf["PostUp"], "echo")
        self.assertIn("[Peer]\nListenPort = 9", out)  # other sections untouched

    def test_settings_rewrite_port_open_firewall_and_restart_once(self) -> None:
        path = pathlib.Path(self.tmp.name) / "grvpn-wg.conf"
        path.write_text("[Interface]\nPrivateKey = k\nListenPort = 51820\nMTU = 1420\n")
        kinds = dict(wg.KINDS)
        kinds["wg"] = dict(wg.KINDS["wg"], conf=str(path))
        opened = []
        with mock.patch.object(wg, "KINDS", kinds), \
             mock.patch.object(wg, "_run", self.tool), \
             mock.patch.object(wg, "installed_kinds", lambda: ["wg"]), \
             mock.patch.object(wg, "_ensure_up", lambda kind: True), \
             mock.patch.object(wg, "_port_busy", lambda port: False), \
             mock.patch.object(wg, "_fw_open", lambda new, old: opened.append((new, old))), \
             mock.patch.object(wg, "_persist_env", lambda k, v: None), \
             mock.patch.object(wg.shutil, "which", lambda name: None):
            changed = wg.apply_settings({"wg": {"port": 40000, "mtu": 1380}})
            again = wg.apply_settings({"wg": {"port": 40000, "mtu": 1380}})
        self.assertEqual(changed, ["wg"])
        self.assertEqual(again, [])
        conf = wg.parse_conf(path.read_text())
        self.assertEqual((conf["ListenPort"], conf["MTU"]), ("40000", "1380"))
        self.assertEqual(opened, [(40000, 51820)])
        restarts = [c for c in self.tool.calls if c[:2] == ["systemctl", "restart"]]
        self.assertEqual(restarts, [["systemctl", "restart", "wg-quick@grvpn-wg"]])

    def test_busy_port_is_not_taken(self) -> None:
        path = pathlib.Path(self.tmp.name) / "grvpn-wg.conf"
        path.write_text("[Interface]\nPrivateKey = k\nListenPort = 51820\nMTU = 1420\n")
        kinds = dict(wg.KINDS)
        kinds["wg"] = dict(wg.KINDS["wg"], conf=str(path))
        with mock.patch.object(wg, "KINDS", kinds), \
             mock.patch.object(wg, "_run", self.tool), \
             mock.patch.object(wg, "installed_kinds", lambda: ["wg"]), \
             mock.patch.object(wg, "_port_busy", lambda port: True):
            changed = wg.apply_settings({"wg": {"port": 5667, "mtu": 1420}})
        self.assertEqual(changed, [])
        self.assertEqual(wg.parse_conf(path.read_text())["ListenPort"], "51820")


if __name__ == "__main__":
    unittest.main()
