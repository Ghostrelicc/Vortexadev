import unittest
from unittest.mock import Mock, patch

from agent.services import ssh


class SSHProvisioningTests(unittest.TestCase):
    def test_expiry_date_keeps_account_active_through_panel_expiry_day(self):
        self.assertEqual(ssh._expiry_date("2026-08-29T20:30:00Z"), "2026-08-30")

    def test_service_unit_falls_back_to_sshd_on_rhel(self):
        ssh._ssh_unit[0] = ""

        def run(args, **_kwargs):
            result = Mock(returncode=0, stdout="not-found\n", stderr="")
            if "sshd.service" in args:
                result.stdout = "loaded\n"
            return result

        with patch.object(ssh.subprocess, "run", side_effect=run):
            self.assertEqual(ssh._service_unit(), "sshd")

    def test_password_failure_is_returned_to_users_apply(self):
        user = {"username": "alice", "password": "secret", "expiresAt": None}
        with (
            patch.object(ssh, "install_gate"),
            patch.object(ssh, "install_login_shell", return_value="/bin/false"),
            patch.object(ssh, "_ensure_sshd_proxy_config"),
            patch.object(ssh, "_ensure_account", return_value=False),
            patch.object(ssh.pwd, "getpwall", return_value=[]),
        ):
            self.assertEqual(ssh.apply_users([user]), ["alice"])


if __name__ == "__main__":
    unittest.main()