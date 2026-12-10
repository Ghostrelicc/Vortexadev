"""The panel box's own node must be metered once.

_master_beat_tick replaces local-01's ledger from the database every tick.
When the node agent on the same box also booked its cumulative gain from
heartbeats, the same gap was re-credited into the history on every beat:
"Used" read 1.58 GB while the Traffic tab showed 31 TB."""
import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
FUNCS = {"_heartbeat_books_usage", "_series_total", "_drop_inflated_series"}
CONSTS = {"_SERIES_SLACK_RATIO", "_SERIES_SLACK_BYTES"}
GIB = 1024 ** 3


def _ns(totals, series):
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in FUNCS]
    keep += [n for n in tree.body if isinstance(n, ast.Assign)
             and any(getattr(t, "id", "") in CONSTS for t in n.targets)]
    ns = {
        "LOCAL_NODE_ID": "local-01",
        "_NODE_USER_TOTALS": totals,
        "_NODE_USER_SERIES": series,
        "_num": lambda v, d=0.0: float(v) if v is not None else d,
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_local_node_heartbeats_do_not_book_usage_without_local_agent():
    ns = _ns({}, {})
    ns["_local_agent_active"] = lambda now_ms=None: False
    assert ns["_heartbeat_books_usage"]("local-01") is False
    assert ns["_heartbeat_books_usage"]("sg-sin-01") is True


def test_history_larger_than_lifetime_is_dropped():
    series = {"acc-1": {"m": {}, "h": {"0": [30_000 * GIB, 1_400 * GIB]}}}
    ns = _ns({"local-01": {"acc-1": 1.58 * GIB}}, series)
    assert ns["_drop_inflated_series"]() == ["acc-1"]
    assert "acc-1" not in series


def test_history_within_lifetime_is_kept():
    series = {"acc-1": {"m": {}, "h": {"0": [1.2 * GIB, 0.3 * GIB]}}}
    ns = _ns({"local-01": {"acc-1": 1.58 * GIB}}, series)
    assert ns["_drop_inflated_series"]() == []
    assert "acc-1" in series


def test_lifetime_is_summed_across_nodes():
    series = {"acc-1": {"m": {}, "h": {"0": [90 * GIB, 10 * GIB]}}}
    ns = _ns({"sg-sin-01": {"acc-1": 60 * GIB}, "de-fra-01": {"acc-1": 40 * GIB}}, series)
    assert ns["_drop_inflated_series"]() == []


def test_heartbeat_and_ssh_paths_check_ownership():
    src = MAIN.read_text()
    assert "if (reports_online or cumulative_by_user) and _heartbeat_books_usage(node_id):" in src
    assert "if total <= 0 or not _heartbeat_books_usage(node_id):" in src
