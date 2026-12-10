"""Local (panel-box) node usage must be real: no inflation, no loss, no freeze.

The local node bills Xray's per-user stream counters, which include loopback
proxy hops and TLS/WS framing. Reconciling them against HALF the physical NIC
delta (a proxied byte crosses the NIC twice) is what keeps a 32 MB download from
being invoiced as ~90 MB, while banking the excess keeps long sessions from
reading low and releases everything when the wire goes silent (IP-limit strike).
"""

import importlib.util
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _load_clamp():
    """Import only the reconciliation helper, without booting the FastAPI app."""
    src = (ROOT / "backend" / "agent" / "main.py").read_text()
    start = src.index("# Per-account bytes measured but not yet justified")
    end = src.index("_XRAY_BASELINE_KEY", start)
    mod = types.ModuleType("local_usage_reconcile")
    mod.__dict__["time"] = __import__("time")
    from typing import Any
    mod.__dict__["Any"] = Any
    exec(compile(src[start:end], "main.py", "exec"), mod.__dict__)
    return mod


@pytest.fixture()
def mod():
    m = _load_clamp()
    m._PENDING_LOCAL.clear()
    m._PENDING_LOCAL_AT.clear()
    return m


def test_no_inflation_client_leg_budget(mod):
    # Client really downloaded 32 MiB; Xray metered ~90 MiB. The NIC saw the
    # byte twice (client leg + origin leg) => 64 MiB tx.
    mib = 1024 * 1024
    samples = [{"aid": "a1", "rx": 0, "tx": 90 * mib}]
    mod._clamp_counter_spikes(samples, (2 * mib, 64 * mib))
    billed = samples[0]["tx"]
    assert billed <= int(32 * mib * 1.10), billed
    assert billed >= int(32 * mib * 0.90), billed


def test_excess_is_banked_not_discarded(mod):
    mib = 1024 * 1024
    samples = [{"aid": "a1", "rx": 0, "tx": 90 * mib}]
    mod._clamp_counter_spikes(samples, (0, 64 * mib))
    assert mod._PENDING_LOCAL["a1"]["tx"] > 0

    # Next tick: nothing new metered, but the wire kept moving -> banked bytes
    # are credited instead of lost.
    samples2 = [{"aid": "a1", "rx": 0, "tx": 0}]
    # a zero-demand sample clears the bank only when there is nothing pending,
    # so feed the pending bytes through a normal tick instead.
    samples2 = [{"aid": "a1", "rx": 0, "tx": 1}]
    mod._clamp_counter_spikes(samples2, (0, 200 * mib))
    assert samples2[0]["tx"] > mib


def test_ip_strike_does_not_freeze_usage(mod):
    # Wire completely silent (DROP rule in front of the counters) but Xray still
    # reports bytes: they must be credited this tick, never held forever.
    samples = [{"aid": "a1", "rx": 1000, "tx": 5000}]
    mod._clamp_counter_spikes(samples, (0, 0))
    assert samples[0]["tx"] == 5000
    assert samples[0]["rx"] == 1000
    assert "a1" not in mod._PENDING_LOCAL


def test_idle_account_books_nothing(mod):
    samples = [{"aid": "a1", "rx": 0, "tx": 0}]
    mod._clamp_counter_spikes(samples, (10_000_000, 10_000_000))
    assert samples[0] == {"aid": "a1", "rx": 0, "tx": 0}
