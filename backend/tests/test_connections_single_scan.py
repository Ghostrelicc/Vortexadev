"""Regression coverage for the fixed-cost SSH scan used by /connections."""
from __future__ import annotations

import ast
import pathlib
import re
from datetime import datetime, timezone


MAIN = pathlib.Path(__file__).resolve().parents[1] / "agent" / "main.py"
WANTED = {"_ssh_active_ips_by_account"}


class _Pwd:
    @staticmethod
    def getpwnam(name):
        return type("Pw", (), {"pw_uid": {"grvpn-a": 1001, "grvpn-b": 1002}[name]})()


class _PwdModule:
    pwd = _Pwd


class _Sample:
    stdout = (
        '0 0 10.0.0.1:22 198.51.100.7:5000 users:(("sshd",pid=41,fd=3)) uid:0\n'
        '0 0 10.0.0.1:443 127.0.0.1:6000 users:(("sshd",pid=42,fd=3)) uid:0\n'
    )


class _Subprocess:
    calls = 0

    @classmethod
    def run(cls, *args, **kwargs):
        cls.calls += 1
        return _Sample()


def load_helper():
    tree = ast.parse(MAIN.read_text())
    funcs = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in WANTED]
    assert {func.name for func in funcs} == WANTED
    ns = {
        "Iterable": list,
        "datetime": datetime,
        "timezone": timezone,
        "re": re,
        "subprocess": _Subprocess,
        "ssh_login_names": lambda username, aid: [f"grvpn-{username}"],
        "_sshd_pid_logins": lambda: ({"41": "grvpn-a", "42": "grvpn-b"}, {}),
        "_sshd_listen_ports": lambda: {"22", "443"},
        "_ssh_client_software_map": lambda: {"198.51.100.7": "OpenSSH_9.0"},
        "_describe_ssh_device": lambda port, software: f"{software}:{port}",
        "_reverse_dns": lambda ip: "client.example",
    }
    source = compile(ast.Module(body=funcs, type_ignores=[]), str(MAIN), "exec")
    original_import = __import__

    def fake_import(name, *args, **kwargs):
        if name == "pwd":
            return _Pwd
        return original_import(name, *args, **kwargs)

    ns["__builtins__"] = dict(vars(__builtins__) if not isinstance(__builtins__, dict) else __builtins__)
    ns["__builtins__"]["__import__"] = fake_import
    exec(source, ns)
    return ns["_ssh_active_ips_by_account"]


def test_all_accounts_share_one_ss_process():
    _Subprocess.calls = 0
    scan = load_helper()
    result = scan([
        {"id": "a-id", "username": "a"},
        {"id": "b-id", "username": "b"},
    ])

    assert _Subprocess.calls == 1
    assert result["a-id"][0]["ip"] == "198.51.100.7"
    assert result["b-id"][0]["ip"] == "via CDN #1"