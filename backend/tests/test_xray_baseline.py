"""Xray counter baseline: restart-safe, no reset to zero, no freeze.

``backend/agent/main.py`` imports FastAPI and friends, which are not present in
every dev environment, so this test lifts the three baseline functions out of
the real source file with ``ast`` and executes them against an in-memory KV.
The code under test is byte-for-byte the code that ships.
"""
from __future__ import annotations

import ast
import json
import pathlib

MAIN = pathlib.Path(__file__).resolve().parents[1] / "agent" / "main.py"
WANTED = {"_xray_baseline_load", "_xray_baseline_save", "_xray_deltas"}


def load_module():
    tree = ast.parse(MAIN.read_text())
    funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in WANTED]
    assert {f.name for f in funcs} == WANTED, "baseline helpers moved or were renamed"

    kv: dict[str, str] = {}
    ns: dict = {
        "json": json,
        "kv_get": lambda k, d="": kv.get(k, d),
        "kv_set": lambda k, v: kv.__setitem__(k, v),
        "_XRAY_BASELINE_KEY": "xray_counter_baseline",
        "print": lambda *a, **k: None,
    }
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(MAIN), "exec"), ns)
    ns["_kv"] = kv
    return ns


def test_first_tick_starts_from_zero_delta_after_priming():
    m = load_module()
    m["_xray_baseline_save"]({"ibrahim": {"up": 1_000, "down": 5_000}})
    # Same counters on the next tick -> nothing new, and nothing lost.
    assert m["_xray_deltas"]({"ibrahim": {"up": 1_000, "down": 5_000}}) == {}


def test_up_and_down_are_diffed_independently():
    m = load_module()
    m["_xray_deltas"]({"ibrahim": {"up": 0, "down": 0}})
    out = m["_xray_deltas"]({"ibrahim": {"up": 10 * 1024**2, "down": 90 * 1024**2}})
    assert out == {"ibrahim": {"up": 10 * 1024**2, "down": 90 * 1024**2}}


def test_no_overcount_when_the_same_cumulative_value_is_read_twice():
    m = load_module()
    m["_xray_deltas"]({"ibrahim": {"up": 0, "down": 0}})
    m["_xray_deltas"]({"ibrahim": {"up": 30 * 1024**2, "down": 0}})
    # A 30 MB test must be counted once, not 78 MB across repeated polls.
    again = m["_xray_deltas"]({"ibrahim": {"up": 30 * 1024**2, "down": 0}})
    assert again == {}


def test_panel_restart_resumes_from_the_persisted_baseline():
    m = load_module()
    m["_xray_deltas"]({"ibrahim": {"up": 0, "down": 0}})
    m["_xray_deltas"]({"ibrahim": {"up": 600 * 1024**2, "down": 0}})
    saved = dict(m["_kv"])  # what survives on disk / in the KV table

    restarted = load_module()
    restarted["_kv"].update(saved)
    # Xray kept running, counter is still cumulative: only the new 400 MB counts.
    out = restarted["_xray_deltas"]({"ibrahim": {"up": 1000 * 1024**2, "down": 0}})
    assert out == {"ibrahim": {"up": 400 * 1024**2, "down": 0}}


def test_xray_restart_credits_the_new_value_instead_of_dropping_it():
    m = load_module()
    m["_xray_deltas"]({"ibrahim": {"up": 1000 * 1024**2, "down": 0}})
    # xray-core restarted: counter fell back to a small value.
    out = m["_xray_deltas"]({"ibrahim": {"up": 5 * 1024**2, "down": 0}})
    assert out == {"ibrahim": {"up": 5 * 1024**2, "down": 0}}


def test_counters_keep_flowing_after_a_restart_no_freeze():
    m = load_module()
    m["_xray_deltas"]({"ibrahim": {"up": 0, "down": 0}})
    total = 0
    for mb in (200, 600, 1000, 1400):
        d = m["_xray_deltas"]({"ibrahim": {"up": mb * 1024**2, "down": 0}})
        total += d.get("ibrahim", {}).get("up", 0)
    assert total == 1400 * 1024**2
