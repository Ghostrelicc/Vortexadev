"""Local Xray usage must be read under either client label.

The node agent on the panel box labels Xray clients with the account ID, the
panel's own scripts with the username. Reading only the username left every
local Xray account at 0 B and with no live speed."""
import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def _fn():
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_xray_sample_for"]
    ns: dict = {}
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns["_xray_sample_for"]


def test_counter_labelled_by_account_id_is_read():
    f = _fn()
    stats = {"acc-123": {"up": 1000, "down": 5000}}
    assert f(stats, "acc-123", "ali", set()) == (1000, 5000)


def test_counter_labelled_by_username_is_still_read():
    f = _fn()
    stats = {"ali": {"up": 10, "down": 20}}
    assert f(stats, "acc-123", "ali", set()) == (10, 20)


def test_username_counter_goes_to_first_sibling_only():
    f = _fn()
    stats = {"ali": {"up": 10, "down": 20}}
    seen: set = set()
    assert f(stats, "vless-1", "ali", seen) == (10, 20)
    assert f(stats, "vmess-2", "ali", seen) == (0, 0)


def test_traffic_tick_uses_the_helper():
    assert "rx, tx = _xray_sample_for(xstats, aid, uname, xray_credited)" in MAIN.read_text()
