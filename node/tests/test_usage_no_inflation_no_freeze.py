"""Per-user usage must be neither inflated nor frozen.

Two regressions are locked down here:

  * A 32 MB download must never bill as ~90 MB. Xray meters every loopback proxy
    hop and all TLS/WS framing, so its raw per-user counters run 2-3x the real
    transfer. Reconciliation may only credit as fast as wire evidence allows.
  * A silent or missing wire counter must not turn Xray's internal proxy-hop
    counters into billable traffic. Banked bytes wait for customer-leg evidence.
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent import xray_stats  # noqa: E402


def _reset() -> None:
    xray_stats._pending.clear()
    xray_stats._pending_seen.clear()
    xray_stats._pending_since.clear()
    xray_stats._blind_since = 0.0


def _beat(down: int, up: int, wire_down: int, wire_up: int) -> tuple[int, int]:
    users = {
        "available": True,
        "online": ["alice"],
        "delta": {"alice": down + up},
        "deltaDown": {"alice": down},
        "deltaUp": {"alice": up},
        "downDelta": down,
        "upDelta": up,
    }
    out = xray_stats.reconcile(users, wire_down, wire_up)
    return int(out.get("downDelta") or 0), int(out.get("upDelta") or 0)


def test_inflated_stream_bytes_are_capped_by_wire_evidence() -> None:
    _reset()
    # Xray claims 90 MB of download; the wire only justifies 32 MB.
    credited_down, _ = _beat(90 * 1024 * 1024, 0, 32 * 1024 * 1024, 0)
    assert credited_down == 32 * 1024 * 1024


def test_moving_wire_never_drains_the_inflation() -> None:
    _reset()
    total = 0
    # Ten beats of steady traffic: Xray over-reports 3x every time, and the wire
    # keeps moving, so the ratio limit must stay in force for the whole run.
    for _ in range(10):
        credited, _ = _beat(3 * 1024 * 1024, 0, 1024 * 1024, 0)
        total += credited
    assert total == 10 * 1024 * 1024


def test_blind_wire_never_credits_unverified_stream_bytes() -> None:
    _reset()
    # The user is struck / dropped: the kernel counters report nothing at all,
    # but Xray still measured 4 MB before the block took hold.
    credited, _ = _beat(4 * 1024 * 1024, 0, 0, 0)
    assert credited == 0, "first blind beat only banks the bytes"

    # Even after further silent samples, only a real customer-leg counter may
    # release the banked bytes; raw Xray stream bytes can be several times too high.
    credited, _ = _beat(0, 0, 0, 0)
    assert credited == 0
