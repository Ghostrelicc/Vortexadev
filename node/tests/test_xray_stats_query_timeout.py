"""The stats query must not stall heartbeats when Xray's API is down or hung."""
from __future__ import annotations

import os
import subprocess
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent import xray_stats  # noqa: E402


class StatsQueryTimeoutTests(unittest.TestCase):
    def setUp(self) -> None:
        xray_stats._skip_until[0] = 0.0

    def test_closed_api_port_skips_the_cli(self) -> None:
        with mock.patch.object(xray_stats, "_api_listening", return_value=False), \
             mock.patch.object(xray_stats, "_repair_stats_config"), \
             mock.patch.object(xray_stats.subprocess, "run") as run:
            self.assertEqual(xray_stats._query(), ({}, 0, 0))
        run.assert_not_called()

    def test_cli_gets_its_own_deadline_inside_the_process_timeout(self) -> None:
        done = subprocess.CompletedProcess([], 0, stdout='{"stat":[]}', stderr="")
        with mock.patch.object(xray_stats, "_api_listening", return_value=True), \
             mock.patch.object(xray_stats, "_repair_stats_config"), \
             mock.patch.object(xray_stats.subprocess, "run", return_value=done) as run:
            xray_stats._query()
        args, kwargs = run.call_args
        cmd = args[0]
        self.assertEqual(cmd[cmd.index("-t") + 1], "5")
        self.assertGreater(kwargs["timeout"], 5)

    def test_timeout_backs_off_for_30_seconds(self) -> None:
        boom = subprocess.TimeoutExpired(["xray"], 8)
        with mock.patch.object(xray_stats, "_api_listening", return_value=True), \
             mock.patch.object(xray_stats.subprocess, "run", side_effect=boom) as run:
            xray_stats._query()
            xray_stats._query()
        self.assertEqual(run.call_count, 1)
        self.assertEqual(xray_stats.STATS_BACKOFF_S, 30.0)


if __name__ == "__main__":
    unittest.main()
