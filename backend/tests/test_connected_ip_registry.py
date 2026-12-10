"""Execute deployed-panel IP helpers without starting services or touching data."""
import ast
from pathlib import Path
from types import SimpleNamespace

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def helpers():
    wanted = {"_refresh_fleet_ips", "_prune_fleet_ips", "_fleet_ips_view"}
    funcs = [n for n in ast.parse(MAIN.read_text()).body
             if isinstance(n, ast.FunctionDef) and n.name in wanted]
    assert {n.name for n in funcs} == wanted
    clock = SimpleNamespace(now=100_000)
    ns = {"_FLEET_IPS": {}, "_FLEET_IPS_VIEW_REV": 0, "_FLEET_IPS_VIEW_CACHE": {},
          "ONLINE_WINDOW_SEC": 11, "_num": lambda value, default=0: float(value) if value is not None else default,
          "time": SimpleNamespace(time=lambda: clock.now / 1000)}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns, clock


def test_ssh_snapshot_does_not_remove_xray_clients():
    ns, _ = helpers()
    report = ns["_refresh_fleet_ips"]
    report("n1", {"xray-id": ["203.0.113.10"]}, [], 100_000)
    report("n1", {"ssh-id": ["203.0.113.11"]}, [], 100_000, plane="ssh")
    assert set(ns["_fleet_ips_view"]()) == {"ssh-id", "xray-id"}
    report("n1", {}, [], 100_000, plane="ssh")
    assert set(ns["_fleet_ips_view"]()) == {"xray-id"}


def test_old_session_start_is_not_ip_freshness_and_uuid_is_authoritative():
    ns, _ = helpers()
    ns["_refresh_fleet_ips"]("n1", {}, [{"accountId": "account-id", "user": "alice",
        "ip": "203.0.113.10", "since": 1}], 100_000)
    view = ns["_fleet_ips_view"]()
    assert set(view) == {"account-id"}
    assert view["account-id"]["devices"][0]["at"] == 100_000


def test_empty_snapshot_and_silent_node_invalidate_cached_view():
    ns, clock = helpers()
    ns["_refresh_fleet_ips"]("n1", {"id": ["203.0.113.10"]}, [], clock.now)
    assert ns["_fleet_ips_view"]()["id"]["ips"] == ["203.0.113.10"]
    ns["_refresh_fleet_ips"]("n1", {}, [], clock.now)
    assert ns["_fleet_ips_view"]() == {}
    ns["_refresh_fleet_ips"]("n1", {"id": ["203.0.113.10"]}, [], clock.now)
    assert ns["_fleet_ips_view"]()
    clock.now += 12_000
    assert ns["_fleet_ips_view"]() == {}


def test_two_nodes_keep_independent_bytes_and_connections():
    ns, clock = helpers()
    for node, up, down, count in [("n1", 0, 1024, 2), ("n2", 512, 2048, 3)]:
        ns["_refresh_fleet_ips"](node, {"id": ["203.0.113.10"]}, [], clock.now,
            {"id": {"203.0.113.10": {"up": up, "down": down}}},
            user_conns={"id": {"203.0.113.10": count}})
    device = ns["_fleet_ips_view"]()["id"]["devices"][0]
    assert (device["up"], device["down"], device["conns"]) == (512, 3072, 5)
    assert device["measurementsByNode"] == {
        "n1": {"conns": 2, "up": 0, "down": 1024},
        "n2": {"conns": 3, "up": 512, "down": 2048},
    }
    ns["_refresh_fleet_ips"]("n1", {}, [], clock.now)
    device = ns["_fleet_ips_view"]()["id"]["devices"][0]
    assert (device["up"], device["down"], device["conns"]) == (512, 2048, 3)