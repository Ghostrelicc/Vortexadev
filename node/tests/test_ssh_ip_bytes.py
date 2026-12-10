"""Socket measurements stay account-specific, including shared NAT addresses."""
import ast
from pathlib import Path


def load_helper():
    path = Path(__file__).resolve().parents[1] / "agent" / "heartbeat.py"
    funcs = [node for node in ast.parse(path.read_text()).body
             if isinstance(node, ast.FunctionDef) and node.name == "_ssh_ip_bytes"]
    assert len(funcs) == 1
    ns = {}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(path), "exec"), ns)
    return ns["_ssh_ip_bytes"]


def test_shared_nat_does_not_mix_account_bytes():
    measure = load_helper()
    result = measure([
        {"user": "alice", "ip": "203.0.113.10", "up": 0, "down": 1024},
        {"user": "bob", "ip": "203.0.113.10", "up": 512, "down": 2048},
        {"user": "alice", "ip": "2001:db8::1", "up": 2, "down": 3},
    ], {"alice": "account-a", "bob": "account-b"})
    assert result["account-a"]["203.0.113.10"] == {"up": 0, "down": 1024}
    assert result["account-b"]["203.0.113.10"] == {"up": 512, "down": 2048}
    assert result["account-a"]["2001:db8::1"] == {"up": 2, "down": 3}


def test_multiple_client_sockets_sum_only_the_same_account_and_ip():
    result = load_helper()([
        {"accountId": "a", "user": "alice", "ip": "203.0.113.10", "up": 5, "down": 7},
        {"accountId": "a", "user": "alice", "ip": "203.0.113.10", "up": 2, "down": 3},
        {"accountId": "a", "ip": "203.0.113.11"},
    ], {})
    assert result == {"a": {"203.0.113.10": {"up": 7, "down": 10}}}