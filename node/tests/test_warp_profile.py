"""Regression checks for cold starts and changed WARP identities."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from agent.services import warp


class WarpProfileTests(TestCase):
    profile = """[Interface]
PrivateKey = first
Address = 172.16.0.2/32
DNS = 1.1.1.1
PostUp = ignored
[Peer]
PublicKey = peer
AllowedIPs = 0.0.0.0/0
Endpoint = engage.cloudflareclient.com:2408
"""

    def test_wg_quick_settings_are_in_the_correct_sections(self):
        interface, peer = warp._kernel_profile(self.profile).split("[Peer]")
        self.assertIn("Table = off", interface)
        self.assertNotIn("Table", peer)
        self.assertIn("PersistentKeepalive = 25", peer)
        self.assertNotIn("DNS", interface)
        self.assertNotIn("PostUp", interface)

    def test_live_interface_is_replaced_only_when_its_profile_changes(self):
        policy = {"outbounds": [{"kind": "warp", "config": {"wg_profile": self.profile}}]}
        with TemporaryDirectory() as directory:
            target = Path(directory) / "grvpn-warp.conf"
            target.write_text(warp._kernel_profile(self.profile), encoding="utf-8")
            with patch.object(warp, "PROFILE", target), patch.object(warp, "_run", return_value=(0, "")) as run:
                self.assertTrue(warp._configure_interface(policy))
                run.assert_called_once_with(["ip", "link", "show", warp.IFACE])
                run.reset_mock()

                policy["outbounds"][0]["config"]["wg_profile"] = self.profile.replace("first", "rotated")
                self.assertTrue(warp._configure_interface(policy))
                self.assertIn("PrivateKey = rotated", target.read_text(encoding="utf-8"))
                run.assert_any_call(["ip", "link", "delete", warp.IFACE])
                run.assert_any_call(["wg-quick", "up", warp.IFACE], timeout=30)

    def test_unavailable_selection_cannot_use_another_warp_identity(self):
        users = [{"username": "alice", "outboundId": "removed"}]
        policy = {"outbounds": [{"id": "other", "kind": "warp"}]}
        with patch.object(warp, "apply") as apply:
            self.assertEqual(warp.pending_ssh_routes(users, policy, []), ["alice"])
            apply.assert_called_once_with([], policy)

    def test_pending_routes_are_reported_for_active_accounts_only(self):
        users = [
            {"username": "alice", "outboundId": "warp-a"},
            {"username": "bob", "outboundId": "warp-a"},
            {"username": "cara"},
        ]
        profile = {"id": "warp-a", "kind": "warp"}
        policy = {"outbounds": [{"id": "old", "kind": "warp"}, profile]}
        with patch.object(warp, "apply", return_value={"up": False, "failed": ["alice"]}) as apply:
            self.assertEqual(warp.pending_ssh_routes(users, policy, ["bob"]), ["alice"])
            apply.assert_called_once_with(
                [{"username": "alice", "outboundId": "warp-a", "protocol": "ssh"}],
                {"outbounds": [profile]},
            )
