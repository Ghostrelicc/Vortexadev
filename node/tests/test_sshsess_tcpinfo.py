"""Regression tests for SSH download accounting (`_apply_tcp_info`).

The bug: a real 43 MB SSH download was billed as ~75 MB. `bytes_sent` counts
retransmissions, `bytes_acked` counts unique acknowledged payload, and the old
`max(down, acked_value or sent_value)` fell back to `bytes_sent` whenever the
PARSED acked value was 0 — including when the field was present and merely read
0 at that instant. Because the row keeps a running max (and accumulate() then
ratchets on it), one such sample permanently locked in the inflated number.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent.services import sshsess  # noqa: E402


def _row() -> dict:
    return {"down": 0, "up": 0, "saw_acked": False}


def _feed(lines: list[str]) -> dict:
    """Replay detail lines through one connection row, like sample() does."""
    cur = _row()
    for line in lines:
        sshsess._apply_tcp_info(cur, line)
    return cur


def test_acked_always_present_reports_acked_not_sent():
    cur = _feed([
        "\t cubic wscale:7,7 bytes_sent:12000 bytes_acked:10000 bytes_received:500",
        "\t cubic wscale:7,7 bytes_sent:60000 bytes_acked:43000 bytes_received:900",
    ])
    assert cur["down"] == 43000
    assert cur["up"] == 900


def test_transient_zero_acked_does_not_fall_back_to_sent():
    cur = _feed([
        "\t bytes_sent:30000 bytes_acked:20000 bytes_received:100",
        # Same connection, one glitched sample: acked present but reads 0
        # while bytes_sent is already inflated by retransmits.
        "\t bytes_sent:75000 bytes_acked:0 bytes_received:100",
        "\t bytes_sent:80000 bytes_acked:43000 bytes_received:120",
    ])
    assert cur["down"] == 43000  # not 75000/80000


def test_kernel_without_acked_still_falls_back_to_sent():
    cur = _feed([
        "\t cubic wscale:7,7 bytes_sent:12000 bytes_received:300",
        "\t cubic wscale:7,7 bytes_sent:43000 bytes_received:400",
    ])
    assert cur["down"] == 43000
    assert cur["up"] == 400


def test_acked_seen_once_disables_sent_for_later_ackless_lines():
    cur = _feed([
        "\t bytes_sent:30000 bytes_acked:20000",
        "\t bytes_sent:99000",  # acked field missing on this line only
    ])
    assert cur["down"] == 20000


def test_upload_uses_received_and_transient_zero_is_harmless():
    cur = _feed([
        "\t bytes_acked:10 bytes_received:5000",
        "\t bytes_acked:20 bytes_received:0",
        "\t bytes_acked:30 bytes_received:6000",
    ])
    assert cur["up"] == 6000
