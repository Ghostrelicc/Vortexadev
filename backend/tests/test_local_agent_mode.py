"""Single-server installs: the node agent on the panel box reports as local-01.

Its heartbeats used to be ignored, so every user on that server read 0 B used,
never went online and filled no usage buckets. While the local agent reports,
it owns local metering; the panel's own sampler steps aside (no double count).
"""
import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
FUNCS = {"_note_local_agent_beat", "_local_agent_active", "_heartbeat_books_usage", "_baseline_local_agent"}
CONSTS = {"_LOCAL_AGENT_FRESH_MS", "_LOCAL_AGENT_BOOT_GRACE_MS", "_LOCAL_AGENT_KV",
          "_LOCAL_AGENT_SEEN_MS", "_LOCAL_AGENT_SAVED_MS", "_LOCAL_AGENT_BOOTED"}
MB = 1024 ** 2


def _ns(kv=None, now=1_000_000_000):
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.Assign)
            and any(getattr(t, "id", "") in CONSTS for t in n.targets)]
    keep += [n for n in tree.body if isinstance(n, ast.AnnAssign)
             and getattr(n.target, "id", "") in CONSTS]
    keep += [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in FUNCS]
    store = dict(kv or {})
    clock = {"ms": now}

    class _T:
        @staticmethod
        def time():
            return clock["ms"] / 1000

    ns = {
        "LOCAL_NODE_ID": "local-01",
        "_PROTOS": ("xray", "ssh", "zivpn"),
        "Optional": __import__("typing").Optional,
        "time": _T,
        "kv_get": lambda k, d="": store.get(k, d),
        "kv_set": lambda k, v: store.__setitem__(k, v),
        "_num": lambda v, d=0.0: float(v) if v is not None else d,
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns, clock, store


def test_local_agent_beat_turns_on_booking_for_local_node():
    ns, clock, _ = _ns()
    assert ns["_heartbeat_books_usage"]("local-01") is False
    ns["_note_local_agent_beat"]("local-01", clock["ms"])
    assert ns["_heartbeat_books_usage"]("local-01") is True


def test_remote_beat_does_not_mark_local_agent():
    ns, clock, _ = _ns()
    ns["_note_local_agent_beat"]("sg-01", clock["ms"])
    assert ns["_local_agent_active"]() is False
    assert ns["_heartbeat_books_usage"]("sg-01") is True


def test_agent_mode_ends_45s_after_last_local_beat():
    ns, clock, _ = _ns()
    ns["_note_local_agent_beat"]("local-01", clock["ms"])
    clock["ms"] += 44_000
    assert ns["_local_agent_active"]() is True
    clock["ms"] += 2_000
    assert ns["_local_agent_active"]() is False


def test_agent_mode_survives_panel_restart_when_agent_was_recent():
    now = 2_000_000_000
    ns, _, _ = _ns({"local_agent.seen_ms": str(now - 5 * 60 * 1000)}, now=now)
    assert ns["_local_agent_active"]() is True


def test_no_agent_mode_after_restart_when_agent_long_gone():
    now = 2_000_000_000
    ns, _, _ = _ns({"local_agent.seen_ms": str(now - 60 * 60 * 1000)}, now=now)
    assert ns["_local_agent_active"]() is False


def test_first_agent_beat_continues_from_ledger_without_a_jump():
    ns, _, _ = _ns()
    base_map = {"acc-1": {"xray": 0.0, "ssh": 0.0, "zivpn": 0.0}}
    proto_ledger = {"acc-1": {"xray": 300 * MB, "ssh": 0.0, "zivpn": 0.0}}
    cumulative = {"acc-1": {"xray": 2_000 * MB, "ssh": 0, "zivpn": 0}}
    ns["_baseline_local_agent"]({"acc-1"}, cumulative, {"acc-1": {"down": 1_600 * MB, "up": 400 * MB}},
                                base_map, proto_ledger)
    base = base_map["acc-1"]
    # raw - floor == ledger -> zero gain on this beat; 2 GB of old counter is not re-charged.
    assert 2_000 * MB - base["xray"] == 300 * MB
    assert base["down"] == 1_600 * MB and base["up"] == 400 * MB
    assert base["agent"] == 1


def test_baseline_is_taken_once():
    ns, _, _ = _ns()
    base_map = {"acc-1": {"xray": 5.0, "ssh": 0.0, "zivpn": 0.0, "agent": 1}}
    ns["_baseline_local_agent"]({"acc-1"}, {"acc-1": {"xray": 999.0}}, {}, base_map, {})
    assert base_map["acc-1"]["xray"] == 5.0


def test_local_usage_reaches_account_tables():
    src = MAIN.read_text()
    assert "        if series_delta:\n            _persist_remote_usage(node_id, now_ms, series_delta," in src
    assert "if _heartbeat_books_usage(node_id):\n            _persist_remote_usage(" in src
    # Panel sampler steps aside while the local agent reports.
    assert "    if _local_agent_active(now_ms):\n        # The local node agent reports this box" in src
