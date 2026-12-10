"""The node reports its own public IPv4 for WireGuard / Telegram proxy configs."""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.services import publicip  # noqa: E402


class PublicIpTests(unittest.TestCase):
    def test_public_route_source_is_used(self) -> None:
        with mock.patch.object(publicip, "_route_source", return_value="45.77.10.7"), \
             mock.patch.object(publicip, "_http_lookup", return_value="0.0.0.0") as http:
            self.assertEqual(publicip.detect(), "45.77.10.7")
            http.assert_not_called()

    def test_private_route_source_falls_back_to_lookup(self) -> None:
        # Oracle / AWS: the interface only has a private address.
        with mock.patch.object(publicip, "_route_source", return_value="10.0.0.5"), \
             mock.patch.object(publicip, "_http_lookup", return_value="45.77.10.8"):
            self.assertEqual(publicip.detect(), "45.77.10.8")

    def test_only_public_ipv4_counts(self) -> None:
        self.assertFalse(publicip.is_public_v4("10.0.0.5"))
        self.assertFalse(publicip.is_public_v4("127.0.0.1"))
        self.assertFalse(publicip.is_public_v4("not-an-ip"))
        self.assertTrue(publicip.is_public_v4("8.8.8.8"))


if __name__ == "__main__":
    unittest.main()
