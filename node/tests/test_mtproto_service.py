"""Telegram MTProto proxy plane: config, per-account usage and presence."""
from __future__ import annotations

import ast
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import mtproto  # noqa: E402

S1 = "a" * 32
S2 = "b" * 32


def _metrics(rows: dict[str, tuple[int, int, int]]) -> str:
    out = ["# HELP mtprotoproxy_user_octets_from octets proxied from user"]
    for user, (frm, to, curr) in rows.items():
        out.append('mtprotoproxy_user_octets{user="%s"} %d' % (user, frm + to))
        out.append('mtprotoproxy_user_octets_from{user="%s"} %d' % (user, frm))
        out.append('mtprotoproxy_user_octets_to{user="%s"} %d' % (user, to))
        out.append('mtprotoproxy_user_connects_curr{user="%s"} %d' % (user, curr))
    return "\n".join(out) + "\n"


class MtprotoTest(unittest.TestCase):
    def setUp(self):
        d = pathlib.Path(tempfile.mkdtemp())
        self.patches = [
            mock.patch.object(mtproto, "STATE", d / "state.json"),
            mock.patch.object(mtproto, "CONF_DIR", d / "conf"),
            mock.patch.object(mtproto, "CONF", d / "conf" / "config.py"),
            mock.patch.object(mtproto, "ENV_FILE", d / "env"),
            mock.patch.object(mtproto, "is_installed", lambda: True),
            mock.patch.object(mtproto, "is_running", lambda max_age=10.0: True),
            mock.patch.object(mtproto, "_client_ips", lambda port: ["198.51.100.7"]),
        ]
        for p in self.patches:
            p.start()
        self.calls: list[list[str]] = []
        self.patches.append(mock.patch.object(mtproto, "_run", self._fake_run))
        self.patches[-1].start()
        mtproto._state.clear()
        mtproto._loaded[0] = False
        for m in (mtproto._desired, mtproto._prev, mtproto._pending, mtproto._since, mtproto._last_live):
            m.clear()

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def _fake_run(self, cmd, timeout=10.0):
        self.calls.append(cmd)
        return mock.Mock(returncode=0, stdout="", stderr="")

    def _users(self, *rows):
        return [{"accountId": a, "username": a, "secret": s, "ipLimit": n} for a, s, n in rows]

    def test_config_lists_only_servable_accounts_with_connection_caps(self):
        mtproto.apply_users(self._users(("mtproto-1", S1, 2), ("mtproto-2", "bad", 1)))
        text = mtproto.CONF.read_text()
        conf = {}
        exec(compile(text, "config.py", "exec"), {}, conf)
        self.assertEqual(conf["USERS"], {"mtproto-1": S1})
        self.assertEqual(conf["USER_MAX_TCP_CONNS"], {"mtproto-1": 2 * mtproto.DEFAULT_CONNS})
        self.assertEqual(conf["METRICS_LISTEN_ADDR_IPV4"], "127.0.0.1")
        self.assertNotIn("AD_TAG", conf)

    def test_account_ip_limit_becomes_a_distinct_ip_cap(self):
        # The IP limit chosen at account creation caps distinct client IPs.
        mtproto.apply_users(self._users(("mtproto-1", S1, 3), ("mtproto-2", S2, 0)))
        conf = {}
        exec(compile(mtproto.CONF.read_text(), "config.py", "exec"), {}, conf)
        self.assertEqual(conf["USER_MAX_UNIQUE_IPS"], {"mtproto-1": 3})

    def test_stopped_proxy_is_started_even_without_accounts(self):
        mtproto._last_ensure[0] = 0.0
        with mock.patch.object(mtproto, "is_running", lambda max_age=10.0: False):
            self.assertTrue(mtproto.ensure_running(now=1_000.0))
        self.assertTrue(mtproto.CONF.exists())
        self.assertIn(["systemctl", "start", mtproto.UNIT], self.calls)

    def test_running_proxy_is_left_alone(self):
        mtproto._last_ensure[0] = 0.0
        self.assertFalse(mtproto.ensure_running(now=2_000.0))
        self.assertNotIn(["systemctl", "start", mtproto.UNIT], self.calls)

    def test_no_accounts_never_falls_back_to_a_public_default_secret(self):
        mtproto.apply_users([])
        conf = {}
        exec(compile(mtproto.CONF.read_text(), "config.py", "exec"), {}, conf)
        (user, secret), = conf["USERS"].items()
        self.assertEqual(user, mtproto.PLACEHOLDER)
        self.assertNotEqual(secret, "0" * 32)
        self.assertRegex(secret, r"^[0-9a-f]{32}$")

    def test_removing_an_account_restarts_adding_one_only_reloads(self):
        mtproto.apply_users(self._users(("mtproto-1", S1, 1)))
        self.calls.clear()
        mtproto.apply_users(self._users(("mtproto-1", S1, 1), ("mtproto-2", S2, 1)))
        self.assertIn(["systemctl", "reload", mtproto.UNIT], self.calls)
        self.calls.clear()
        mtproto.apply_users(self._users(("mtproto-2", S2, 1)))
        self.assertIn(["systemctl", "restart", mtproto.UNIT], self.calls)

    def test_usage_is_counted_once_per_account_and_survives_proxy_restart(self):
        mtproto.apply_users(self._users(("mtproto-1", S1, 1), ("mtproto-2", S2, 1)))
        s = mtproto.sample(now=100, metrics_text=_metrics({"mtproto-1": (100, 900, 1), "mtproto-2": (0, 0, 0)}),
                           invocation="inv-1")
        self.assertEqual(s["up"], {"mtproto-1": 100})
        self.assertEqual(s["down"], {"mtproto-1": 900})
        self.assertEqual(s["online"], ["mtproto-1"])
        self.assertEqual(s["ips"], {"mtproto-1": ["198.51.100.7"]})
        # Same process: only the growth is new.
        s = mtproto.sample(now=110, metrics_text=_metrics({"mtproto-1": (150, 1000, 1)}), invocation="inv-1")
        self.assertEqual(s["delta"], {"mtproto-1": 150})
        # Proxy restarted: counters start again from zero and are all new.
        s = mtproto.sample(now=120, metrics_text=_metrics({"mtproto-1": (10, 20, 0)}), invocation="inv-2")
        self.assertEqual(s["delta"], {"mtproto-1": 30})
        self.assertEqual(s["online"], [])

    def test_agent_restart_does_not_bill_the_same_bytes_again(self):
        mtproto.apply_users(self._users(("mtproto-1", S1, 1)))
        mtproto.sample(now=100, metrics_text=_metrics({"mtproto-1": (100, 100, 1)}), invocation="inv-1")
        # Simulate the agent process restarting: in-memory state is gone.
        mtproto._loaded[0] = False
        mtproto._state.clear()
        mtproto._prev.clear()
        mtproto._desired.clear()
        mtproto.apply_users(self._users(("mtproto-1", S1, 1)))
        s = mtproto.sample(now=200, metrics_text=_metrics({"mtproto-1": (120, 100, 1)}), invocation="inv-1")
        self.assertEqual(s["delta"], {"mtproto-1": 20})

    def test_settings_follow_the_panel_and_refuse_taken_ports(self):
        with mock.patch("agent.services.wg._fw_open") as fw:
            changed = mtproto.apply_settings({"port": 2443, "tlsDomain": "www.cloudflare.com", "adTag": "c" * 32})
        self.assertEqual(set(changed), {"port", "tlsDomain", "adTag"})
        fw.assert_called_once_with(2443, mtproto.DEFAULT_PORT, proto="tcp", label="mtproto")
        self.assertIn('MTPROTO_PORT="2443"', mtproto.ENV_FILE.read_text())
        conf = {}
        exec(compile(mtproto.CONF.read_text(), "config.py", "exec"), {}, conf)
        self.assertEqual(conf["AD_TAG"], "c" * 32)
        self.assertEqual(bytes.fromhex(conf["AD_TAG"]).__len__(), 16)
        # 443 belongs to Xray/nginx: the proxy keeps its port.
        mtproto.apply_settings({"port": 443})
        self.assertEqual(mtproto.public_info()["port"], 2443)

    def test_public_info_never_contains_a_secret(self):
        mtproto.apply_users(self._users(("mtproto-1", S1, 1)))
        info = mtproto.public_info()
        self.assertNotIn(S1, repr(info))
        self.assertEqual(info["users"], 1)

    def test_not_installed_reports_nothing(self):
        with mock.patch.object(mtproto, "is_installed", lambda: False):
            self.assertEqual(mtproto.public_info(), {})
            self.assertEqual(mtproto.sample(metrics_text=_metrics({"x": (1, 1, 1)}))["delta"], {})


class PermissionTest(unittest.TestCase):
    def test_unprivileged_proxy_can_reach_its_code_after_updates(self):
        root = pathlib.Path(__file__).resolve().parents[1]
        unit = (root / "systemd" / "autoscript-mtproto.service").read_text()
        self.assertIn("User=grvpn-mtproto", unit)
        self.assertIn("ExecStartPre=+/bin/sh -c 'chmod 0755 /opt/autoscript-node", unit)
        update = (root / "scripts" / "node-update.sh").read_text()
        self.assertLess(update.index('chmod 0755 "$ROOT"'), update.index("restart_unit autoscript-mtproto"))


class VersionTest(unittest.TestCase):
    def test_node_version_files_agree(self):
        root = pathlib.Path(__file__).resolve().parents[1]
        v = (root / "VERSION").read_text().strip()
        tree = ast.parse((root / "agent" / "version.py").read_text())
        fallback = next(n.value.value for n in ast.walk(tree)
                        if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "FALLBACK_VERSION")
        self.assertEqual(fallback, v)
        self.assertIn('__version__ = "%s"' % v, (root / "agent" / "__init__.py").read_text())


if __name__ == "__main__":
    unittest.main()
