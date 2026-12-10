"""A disconnected customer behind a CDN must go offline.

The CDN edge keeps the origin connection open after the device leaves, so Xray
keeps counting download bytes. Presence must require recent client upload.
"""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent import xray_stats  # noqa: E402


def _reset() -> None:
    for d in (xray_stats._prev, xray_stats._prev_up, xray_stats._prev_down,
              xray_stats._pending, xray_stats._pending_seen, xray_stats._last_uplink_at):
        d.clear()
    xray_stats._dir["up"] = None
    xray_stats._dir["down"] = None


class PresenceNeedsUplink(unittest.TestCase):
    def setUp(self) -> None:
        _reset()
        self.clock = [1000.0]
        self.up = 0
        self.down = 0
        patches = [
            mock.patch.object(xray_stats.time, "monotonic", side_effect=lambda: self.clock[0]),
            mock.patch.object(xray_stats, "_save_state", lambda: None),
            mock.patch.object(xray_stats, "_query", side_effect=lambda: (
                {"alice": {"up": self.up, "down": self.down}}, self.up, self.down)),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def beat(self, up: int, down: int) -> list[str]:
        self.clock[0] += 15
        self.up += up
        self.down += down
        return xray_stats.sample()["online"]

    def test_connected_client_is_online(self) -> None:
        self.beat(0, 0)
        self.assertEqual(self.beat(2_000, 50_000), ["alice"])

    def test_download_only_ghost_goes_offline_after_window(self) -> None:
        self.beat(0, 0)
        self.assertEqual(self.beat(2_000, 50_000), ["alice"])
        # Customer disconnected; CDN keeps draining download into the dead stream.
        self.assertEqual(self.beat(0, 80_000), ["alice"])   # 15 s
        self.assertEqual(self.beat(0, 80_000), ["alice"])   # 30 s
        self.assertEqual(self.beat(0, 80_000), ["alice"])   # 45 s
        self.assertEqual(self.beat(0, 80_000), [])          # 60 s -> offline
        self.assertEqual(self.beat(0, 80_000), [])

    def test_download_only_from_start_is_never_online(self) -> None:
        self.beat(0, 0)
        self.assertEqual(self.beat(0, 500_000), [])

    def test_download_bytes_still_billed_while_offline(self) -> None:
        self.beat(0, 0)
        self.clock[0] += 15
        self.down += 90_000
        out = xray_stats.sample()
        self.assertEqual(out["online"], [])
        self.assertEqual(out["deltaDown"].get("alice"), 90_000)


    def test_long_direct_download_stays_online(self) -> None:
        """No upload, but the device's own socket to the node is open."""
        self.beat(0, 0)
        self.assertEqual(self.beat(2_000, 50_000), ["alice"])
        with mock.patch.object(xray_stats, "_direct_alive", return_value=True):
            for _ in range(10):  # 150 s of pure download
                self.assertEqual(self.beat(0, 900_000), ["alice"])

    def test_cdn_ghost_without_socket_goes_offline(self) -> None:
        self.beat(0, 0)
        self.beat(2_000, 50_000)
        with mock.patch.object(xray_stats, "_direct_alive", return_value=False):
            for _ in range(3):
                self.beat(0, 80_000)
            self.assertEqual(self.beat(0, 80_000), [])


class DirectAliveTests(unittest.TestCase):
    def setUp(self) -> None:
        from agent.services import limits
        self.limits = limits
        limits._seen.clear()
        self.addCleanup(limits._seen.clear)
        self.addCleanup(lambda: limits._live_peers.__setitem__(slice(None), [0.0, set()]))

    def test_open_socket_from_customer_ip_is_alive(self) -> None:
        import time
        now = time.time()
        self.limits._seen["alice"] = {"5.6.7.8": now}
        self.limits._live_peers[:] = [now, {"5.6.7.8"}]
        self.assertTrue(self.limits.direct_alive("alice"))

    def test_cdn_edge_socket_does_not_count(self) -> None:
        import time
        now = time.time()
        self.limits._seen["alice"] = {"5.6.7.8": now}       # customer IP from CDN header
        self.limits._live_peers[:] = [now, {"163.181.83.10"}]  # socket is the CDN edge
        self.assertFalse(self.limits.direct_alive("alice"))

    def test_stale_socket_scan_does_not_count(self) -> None:
        import time
        now = time.time()
        self.limits._seen["alice"] = {"5.6.7.8": now}
        self.limits._live_peers[:] = [now - 120, {"5.6.7.8"}]
        self.assertFalse(self.limits.direct_alive("alice"))


if __name__ == "__main__":
    unittest.main()
