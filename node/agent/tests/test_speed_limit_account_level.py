"""Regression: an admin speed limit is an ACCOUNT ceiling.

Bug: a 5 Mbps account measured ~5 Mbps PER simultaneous connection. The
identity (mark) class was sized `limit x devices` and every on-path IP also got
its own u32 class at the FULL limit, at a priority that beat the mark class.
Both are fixed: the mark class is sized at exactly the limit, and mark-shaped
accounts get no per-IP class at all.
"""
import unittest
from unittest import mock

from node.agent.services import limits, marks

FIVE_MBPS = 5000  # kbps


def rates(calls):
    """Every `rate` value handed to `tc class ...`, in kbit."""
    out = []
    for cmd in calls:
        if cmd[:3] == ["tc", "class", "replace"] and "rate" in cmd:
            out.append(int(cmd[cmd.index("rate") + 1].removesuffix("kbit")))
    return out


class SpeedLimitAccountLevel(unittest.TestCase):
    def setUp(self):
        self.calls = []
        limits._shaped.clear()
        limits._mark_shaped.clear()
        limits._mark_refreshed.clear()
        patches = [
            mock.patch.object(limits.shutil, "which", lambda _n: "/sbin/tc"),
            mock.patch.object(limits, "_sh", lambda cmd: self.calls.append(list(cmd)) or 0),
            mock.patch.object(limits, "_wan_dev", lambda: "eth0"),
            mock.patch.object(limits, "_tc_root", lambda *a, **k: True),
            mock.patch.object(marks, "slot_for", lambda _n: 1),
            mock.patch.object(marks, "mark_for", lambda n, plane: 0x1000 + plane),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def test_mark_class_is_the_limit_not_limit_times_devices(self):
        self.assertTrue(limits._shape_marked("acct", FIVE_MBPS, FIVE_MBPS))
        one_device = rates(self.calls)
        self.assertTrue(one_device)
        self.assertEqual(set(one_device), {FIVE_MBPS})

        # Four simultaneous connections must not widen the account's class.
        self.calls.clear()
        limits._mark_shaped.clear()
        limits._mark_refreshed.clear()
        limits._seen["acct"] = {"1.1.1.1": 0, "2.2.2.2": 0, "3.3.3.3": 0, "4.4.4.4": 0}
        self.addCleanup(limits._seen.pop, "acct", None)
        self.assertTrue(limits._shape_marked("acct", FIVE_MBPS, FIVE_MBPS))
        self.assertEqual(set(rates(self.calls)), {FIVE_MBPS})

    def test_per_ip_fallback_shares_the_account_ceiling(self):
        # No mark support: each of the two on-path IPs gets half the ceiling,
        # so the account total is still 5 Mbps.
        for ip, want in (("1.1.1.1", FIVE_MBPS // 2), ("2.2.2.2", FIVE_MBPS // 2)):
            self.calls.clear()
            limits._shape(ip, want, want)
            self.assertEqual(set(rates(self.calls)), {want})


if __name__ == "__main__":
    unittest.main()
