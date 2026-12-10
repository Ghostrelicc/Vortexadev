"""A disconnected customer must go offline even while another connection from
the same address (the admin's open panel tab, another device behind the same
NAT) stays open to the server."""
from __future__ import annotations

import os
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent import sessions  # noqa: E402
from agent.services import limits  # noqa: E402

ACCOUNT = "b76b9c4f-be3b-4049-a3c5-1badc1f5fda9"
ADMIN_IP = "203.0.113.7"


class SocketRefreshTest(unittest.TestCase):
    def setUp(self) -> None:
        self._seen = dict(limits._seen)
        self._safe = set(limits._safe_ips)
        limits._seen.clear()
        limits._safe_ips.clear()

    def tearDown(self) -> None:
        limits._seen.clear()
        limits._seen.update(self._seen)
        limits._safe_ips.clear()
        limits._safe_ips.update(self._safe)

    def test_admin_panel_socket_does_not_keep_an_account_alive(self):
        now = time.time()
        limits._seen[ACCOUNT] = {ADMIN_IP: now - 5}
        limits._safe_ips.add(ADMIN_IP)
        limits._refresh_from_sockets(now, {ADMIN_IP})
        self.assertEqual(limits._seen[ACCOUNT][ADMIN_IP], now - 5)

    def test_customer_socket_still_refreshes(self):
        now = time.time()
        limits._seen[ACCOUNT] = {"198.51.100.9": now - 5}
        limits._refresh_from_sockets(now, {"198.51.100.9"})
        self.assertEqual(limits._seen[ACCOUNT]["198.51.100.9"], now)


class CachedSessionTest(unittest.TestCase):
    def setUp(self) -> None:
        sessions._xray_known.clear()

    def tearDown(self) -> None:
        sessions._xray_known.clear()

    def test_socket_only_session_is_marked_cached(self):
        key = ("alice", ADMIN_IP, "vless", "ws")
        sessions._xray_known[key] = {"user": "alice", "ip": ADMIN_IP, "protocol": "vless",
                                     "transport": "ws", "service": "xray", "at": time.time() - 60}
        with mock.patch.object(sessions, "ACCESS_LOGS", []), \
             mock.patch.object(sessions, "_still_live", lambda u, ip: True):
            rows = sessions._xray_sessions(time.time())
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0].get("cached"))


class HeartbeatFilterTest(unittest.TestCase):
    def test_cached_session_without_traffic_is_dropped(self):
        from agent.heartbeat import drop_unmeasured_cached
        rows = [{"accountId": ACCOUNT, "service": "xray", "cached": True}]
        self.assertEqual(drop_unmeasured_cached(rows, []), [])

    def test_cached_session_with_measured_traffic_is_kept(self):
        from agent.heartbeat import drop_unmeasured_cached
        rows = [{"accountId": ACCOUNT, "service": "xray", "cached": True}]
        self.assertEqual(drop_unmeasured_cached(rows, [ACCOUNT]), rows)

    def test_fresh_session_is_always_kept(self):
        from agent.heartbeat import drop_unmeasured_cached
        rows = [{"accountId": ACCOUNT, "service": "xray"}]
        self.assertEqual(drop_unmeasured_cached(rows, []), rows)


if __name__ == "__main__":
    unittest.main()


class MultiDeviceTouchTest(unittest.TestCase):
    """One account, several devices: a device that left must drop off even
    while another device of the same account keeps moving traffic."""

    def setUp(self) -> None:
        self._seen = {k: dict(v) for k, v in limits._seen.items()}
        self._ev = {k: dict(v) for k, v in limits._evidence.items()}
        limits._seen.clear()
        limits._evidence.clear()

    def tearDown(self) -> None:
        limits._seen.clear()
        limits._seen.update(self._seen)
        limits._evidence.clear()
        limits._evidence.update(self._ev)

    def _prove(self, ip: str, at: float) -> None:
        with limits._lock:
            limits._note_evidence(ACCOUNT, ip, at)

    def test_disconnected_phone_drops_while_pc_stays_online(self):
        t0 = time.time()
        self._prove("198.51.100.10", t0)   # phone
        self._prove("198.51.100.20", t0)   # pc
        # The phone disconnects at t0; the PC keeps producing log lines and
        # traffic. Simulate 3 minutes of beats every 5 s.
        for step in range(1, 37):
            now = t0 + step * 5
            self._prove("198.51.100.20", now)
            limits.touch([ACCOUNT], now=now)
        now = t0 + 180
        with mock.patch.object(limits.time, "time", return_value=now):
            live = limits.active_ips().get(ACCOUNT, [])
        self.assertEqual(live, ["198.51.100.20"])

    def test_all_devices_gone_means_no_addresses(self):
        t0 = time.time()
        self._prove("198.51.100.10", t0)
        self._prove("198.51.100.20", t0)
        now = t0 + limits.ONLINE_WINDOW_SEC + 5
        with mock.patch.object(limits.time, "time", return_value=now):
            self.assertEqual(limits.active_ips().get(ACCOUNT), None)

    def test_every_connected_device_is_listed(self):
        t0 = time.time()
        ips = [f"198.51.100.{i}" for i in range(1, 101)]
        for ip in ips:
            self._prove(ip, t0)
        limits.touch([ACCOUNT], now=t0 + 1)
        with mock.patch.object(limits.time, "time", return_value=t0 + 2):
            self.assertEqual(sorted(limits.active_ips()[ACCOUNT]), sorted(ips))

    def test_single_quiet_device_with_traffic_stays_listed(self):
        t0 = time.time()
        self._prove("198.51.100.30", t0)
        for step in range(1, 30):
            limits.touch([ACCOUNT], now=t0 + step * 5)
        with mock.patch.object(limits.time, "time", return_value=t0 + 146):
            self.assertEqual(limits.active_ips().get(ACCOUNT), ["198.51.100.30"])
