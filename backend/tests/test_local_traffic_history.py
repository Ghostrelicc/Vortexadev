"""local-01 traffic history: real in agent mode, never double-counted.

The panel's own sampler books local bytes into BOTH traffic_samples and
node_traffic(local-01); a node agent on the panel box books only node_traffic.
The dashboard's period cards and graph must show local traffic in both modes
and must never add the two copies together.
"""
import sqlite3
import types
from datetime import datetime, timezone
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "agent" / "main.py").read_text(encoding="utf-8")
MB = 1024 * 1024
HOUR = "2026-11-15T10:00:00+00:00"


def _helper():
    start = SRC.index("def _local_hourly_merged(")
    end = SRC.index('@app.get("/system/traffic")', start)
    mod = types.ModuleType("local_hourly")
    mod.__dict__.update(datetime=datetime, LOCAL_NODE_ID="local-01")
    exec(compile(SRC[start:end], "main.py", "exec"), mod.__dict__)
    return mod._local_hourly_merged


def _db():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    c.execute("CREATE TABLE traffic_samples(ts TEXT, rx_bytes INT, tx_bytes INT, xray_rx INT, xray_tx INT, ssh_rx INT, ssh_tx INT)")
    c.execute("CREATE TABLE node_traffic(node_id TEXT, hour TEXT, rx_bytes INT, tx_bytes INT, xray_rx INT, xray_tx INT, ssh_rx INT, ssh_tx INT, zivpn_rx INT, zivpn_tx INT)")
    return c


def _hour_epoch():
    return int(datetime.fromisoformat(HOUR).timestamp())


def test_agent_mode_local_traffic_is_not_zero():
    # Node agent on the panel box: only node_traffic carries local bytes.
    c = _db()
    c.execute("INSERT INTO node_traffic VALUES ('local-01', ?, ?, ?, ?, ?, 0, 0, 0, 0)",
              (HOUR, 82 * MB, 119 * MB, 82 * MB, 119 * MB))
    out = _helper()(c, "0000")
    assert out[_hour_epoch()][0] == 82 * MB   # upload
    assert out[_hour_epoch()][1] == 119 * MB  # download


def test_sampler_mode_is_not_double_counted():
    # Panel sampler: the same bytes are in both tables — count them once.
    c = _db()
    for minute in range(0, 60, 10):
        ts = f"2026-11-15T10:{minute:02d}:00+00:00"
        c.execute("INSERT INTO traffic_samples VALUES (?, ?, ?, ?, ?, 0, 0)",
                  (ts, 10 * MB, 20 * MB, 10 * MB, 20 * MB))
    c.execute("INSERT INTO node_traffic VALUES ('local-01', ?, ?, ?, ?, ?, 0, 0, 0, 0)",
              (HOUR, 60 * MB, 120 * MB, 60 * MB, 120 * MB))
    out = _helper()(c, "0000")
    assert out[_hour_epoch()][0] == 60 * MB
    assert out[_hour_epoch()][1] == 120 * MB


def test_download_split_never_books_whole_gain_as_download():
    # With no directional movement on a beat, the gain used to be booked
    # entirely as download (download inflated by the upload volume).
    assert "down, up = gained, 0.0" not in SRC


def test_handlers_with_a_range_parameter_never_call_range():
    # /system/traffic takes `range` as a query parameter, which shadows the
    # builtin. Calling range() inside it raised "'str' object is not callable"
    # on every request: the dashboard graph read 0 and the Usage cards never
    # finished loading.
    import ast
    bad = []
    for fn in ast.walk(ast.parse(SRC)):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if "range" not in [a.arg for a in fn.args.args + fn.args.kwonlyargs]:
            continue
        for n in ast.walk(fn):
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "range":
                bad.append(f"{fn.name}:{n.lineno}")
    assert bad == []
