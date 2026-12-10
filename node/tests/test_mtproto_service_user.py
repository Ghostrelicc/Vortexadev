"""The Telegram proxy's system user must survive the SSH sweep and be recreated."""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import mtproto, ssh  # noqa: E402


class SweepTest(unittest.TestCase):
    def test_proxy_service_user_is_never_swept(self):
        self.assertFalse(ssh._sweepable("grvpn-mtproto", 1500, set(), 1000))
        self.assertFalse(ssh._sweepable("grvpn-mtproto", 998, set(), 1000))

    def test_system_accounts_with_old_prefix_are_never_swept(self):
        self.assertFalse(ssh._sweepable("grvpn-something", 997, set(), 1000))

    def test_stale_panel_logins_are_still_swept(self):
        self.assertTrue(ssh._sweepable("grvpn-olduser", 1001, set(), 1000))
        self.assertTrue(ssh._sweepable("vortexa-gone", 1002, set(), 1000))

    def test_granted_and_unrelated_logins_are_kept(self):
        self.assertFalse(ssh._sweepable("vortexa-alice", 1003, {"vortexa-alice"}, 1000))
        self.assertFalse(ssh._sweepable("ubuntu", 1000, set(), 1000))


class ServiceUserTest(unittest.TestCase):
    def test_missing_user_and_group_are_recreated(self):
        calls: list[list[str]] = []
        with mock.patch.object(mtproto, "_run", lambda cmd, timeout=10.0: calls.append(cmd)), \
             mock.patch("grp.getgrnam", side_effect=KeyError), \
             mock.patch("pwd.getpwnam", side_effect=KeyError):
            self.assertTrue(mtproto.ensure_service_user())
        self.assertEqual(calls[0], ["groupadd", "--system", "grvpn-mtproto"])
        self.assertEqual(calls[1][0], "useradd")
        self.assertEqual(calls[1][-1], "grvpn-mtproto")
        self.assertIn(["systemctl", "reset-failed", mtproto.UNIT], calls)

    def test_existing_user_is_left_alone(self):
        calls: list[list[str]] = []
        with mock.patch.object(mtproto, "_run", lambda cmd, timeout=10.0: calls.append(cmd)), \
             mock.patch("grp.getgrnam", return_value=mock.Mock(gr_gid=990)), \
             mock.patch("pwd.getpwnam", return_value=mock.Mock()):
            self.assertFalse(mtproto.ensure_service_user())
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
