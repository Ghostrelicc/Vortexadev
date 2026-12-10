"""Tests for reset-safe delta computation and its integration with xray_stats."""
from __future__ import annotations

import os
import sys
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.counter_delta import delta_since
from agent import xray_stats


# ---------------------------------------------------------------------------
# delta_since primitive
# ---------------------------------------------------------------------------

def test_forward_progress_returns_diff():
    assert delta_since(1000, 400) == 600
    assert delta_since(400, 400) == 0


def test_first_sample_returns_zero_and_is_not_a_reset():
    events: list[dict] = []
    def cb(**kw): events.append(kw)
    assert delta_since(500, None, on_reset=cb, source="x") == 0
    assert events == [], "first sample must not fire a reset event"


def test_reset_credits_new_value():
    # old=10_000, new=200 -> counter restarted; credit the 200 bytes so far.
    assert delta_since(200, 10_000) == 200
    assert delta_since(0, 10_000) == 0  # reset with nothing yet -> 0


def test_reset_invokes_callback_with_source_and_values():
    seen: list[dict] = []
    def cb(**kw): seen.append(kw)
    delta_since(300, 9_000, on_reset=cb, source="xray.up")
    assert seen == [{"source": "xray.up", "old": 9_000, "new": 300}]


def test_non_int_inputs_dont_explode():
    assert delta_since("bad", 100) == 0  # falls through safely


# ---------------------------------------------------------------------------
# xray_stats reset consistency (aggregate + per-user)
# ---------------------------------------------------------------------------

def _reset_module_state():
    xray_stats._prev.clear()
    xray_stats._prev_up.clear()
    xray_stats._prev_down.clear()
    xray_stats._dir["up"] = None
    xray_stats._dir["down"] = None


def _patch_query(monkey_values):
    """Feed the sampler a scripted sequence of (_query) return values."""
    it = iter(monkey_values)
    def fake():
        return next(it)
    xray_stats._query = fake  # type: ignore[assignment]


def test_multi_user_restart_stays_consistent(monkeypatch):
    _reset_module_state()
    events: list[dict] = []
    xray_stats.on_reset = lambda **kw: events.append(kw)

    # Sample 1: baseline for two users. No deltas reported (first sample).
    # Sample 2: normal forward motion — both users online.
    # Sample 3: Xray restarted, counters dropped near zero. Aggregate reset
    #           must be detected, per-user baselines wiped, no bogus deltas.
    # Sample 4: forward motion again from the new baseline.
    per_dir_1 = {"alice": {"up": 1_000, "down": 2_000},
                 "bob":   {"up":   500, "down": 1_500}}
    per_dir_2 = {"alice": {"up": 1_500, "down": 4_000},
                 "bob":   {"up":   600, "down": 3_000}}
    per_dir_3 = {"alice": {"up":    10, "down":    20},   # post-restart
                 "bob":   {"up":     5, "down":    15}}
    per_dir_4 = {"alice": {"up":  2_000, "down": 3_020},
                 "bob":   {"up":    805, "down": 1_015}}

    def totals(pd):
        return sum(s["up"] for s in pd.values()), sum(s["down"] for s in pd.values())

    seq = []
    for pd in (per_dir_1, per_dir_2, per_dir_3, per_dir_4):
        up, down = totals(pd)
        seq.append((pd, up, down))
    _patch_query(seq)

    # Sample 1 — first ever, everyone offline, no reset event.
    r1 = xray_stats.sample()
    assert r1["available"] is True
    assert r1["online"] == []
    assert r1["upDelta"] == 0 and r1["downDelta"] == 0
    assert events == []

    # Sample 2 — normal forward motion.
    r2 = xray_stats.sample()
    assert set(r2["online"]) == {"alice", "bob"}
    assert r2["delta"]["alice"] == (1_500 - 1_000) + (4_000 - 2_000)
    assert r2["delta"]["bob"]   == (600 -   500) + (3_000 - 1_500)
    # Aggregate up/down must equal sum of per-user directional deltas.
    assert r2["upDelta"]   == sum(r2["deltaUp"].values())
    assert r2["downDelta"] == sum(r2["deltaDown"].values())
    assert events == []

    # Sample 3 — Xray restart. Aggregate must fire exactly one reset event and
    # per-user reset-safe math credits only the new post-restart counters.
    r3 = xray_stats.sample()
    reset_events = [e for e in events if e["source"] == "xray.aggregate"]
    assert len(reset_events) == 1, f"expected 1 aggregate reset event, got {events}"
    assert r3["online"] == []  # below the 1 KiB presence threshold
    assert r3["delta"]["alice"] == 30
    assert r3["delta"]["bob"] == 20
    # Aggregate deltas after reset credit the NEW cumulative values (small).
    up3, down3 = totals(per_dir_3)
    assert r3["upDelta"] == up3
    assert r3["downDelta"] == down3
    assert r3["upDelta"] == sum(r3["deltaUp"].values())
    assert r3["downDelta"] == sum(r3["deltaDown"].values())

    # Sample 4 — forward from post-reset baseline. Both users should be
    # correctly online and aggregate == sum(per-user).
    r4 = xray_stats.sample()
    assert set(r4["online"]) == {"alice", "bob"}
    assert r4["delta"]["alice"] == (2_000 -   10) + (3_020 -    20)
    assert r4["delta"]["bob"]   == (  805 -    5) + (1_015 -    15)
    assert r4["upDelta"]   == sum(r4["deltaUp"].values())
    assert r4["downDelta"] == sum(r4["deltaDown"].values())

    # Cleanup module-global monkey patch side effects for other tests.
    xray_stats.on_reset = None
