import ast
import builtins
import json
import logging
import subprocess
from pathlib import Path, PurePosixPath
from threading import Lock
from types import SimpleNamespace


def test_failed_host_install_preserves_existing_vpn_routes(tmp_path):
    rpc_path = Path(__file__).resolve().parents[2] / "node/agent/rpc.py"
    tree = ast.parse(rpc_path.read_text(encoding="utf-8"))
    method = next(node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name == "issue_certificate")
    method.decorator_list = []
    paths = {
        "/etc/default/autoscript-node": b'SAN_DOMAINS="vpn.old.example"\n',
        "/etc/autoscript/tls/fullchain.pem": b"old chain",
        "/etc/autoscript/tls/privkey.pem": b"old key",
        "/etc/nginx/conf.d/grvpn-node.conf": b"old vpn routes",
        "/usr/local/etc/xray/config.json": b"old xray routes",
        "/opt/autoscript-node/render-config.sh": b"",
        "/root/.acme.sh/acme.sh": b"",
    }

    def mapped(raw):
        path = PurePosixPath(raw)
        return tmp_path.joinpath(*path.parts[1:]) if path.is_absolute() else Path(raw)

    for raw, content in paths.items():
        path = mapped(raw)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    calls = []

    def run(command, **_options):
        calls.append(command)
        if "--install-cert" in command:
            mapped(command[command.index("--fullchain-file") + 1]).write_bytes(b"new chain")
            mapped(command[command.index("--key-file") + 1]).write_bytes(b"new key")
        if command[0] == "bash":
            assert Path(command[1]) == mapped("/opt/autoscript-node/render-config.sh")
            mapped("/etc/nginx/conf.d/grvpn-node.conf").write_bytes(b"partly rendered routes")
            mapped("/usr/local/etc/xray/config.json").write_bytes(b"partly rendered xray")
            return subprocess.CompletedProcess(command, 1, "", "write error")
        return subprocess.CompletedProcess(command, 0, "", "")

    imports = {
        "pathlib": SimpleNamespace(Path=mapped),
        "ssl": SimpleNamespace(PROTOCOL_TLS_SERVER=0, SSLContext=lambda _: SimpleNamespace(load_cert_chain=lambda *_: None)),
        "services": SimpleNamespace(svcoff=SimpleNamespace(is_off=lambda _: False)),
    }

    def imports_for_test(name, *args, **kwargs):
        return imports[name] if name in imports else builtins.__import__(name, *args, **kwargs)

    scope = {
        "__builtins__": {**vars(builtins), "__import__": imports_for_test},
        "Depends": lambda dependency: None,
        "_verified_body": None,
        "_CERT_ISSUE_LOCK": Lock(),
        "cfg": SimpleNamespace(node_id="node-a"),
        "json": json,
        "log": logging.getLogger("cert-test"),
        "subprocess": SimpleNamespace(run=run, SubprocessError=subprocess.SubprocessError),
    }
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(rpc_path), "exec"), scope)

    result = scope["issue_certificate"](b'{"domains":["vpn.new.example"]}')
    assert not result["ok"]
    assert "write error" in result["log"]
    assert result["issued"] == []
    order = next(command for command in calls if "--issue" in command)
    assert "vpn.old.example" in order and "vpn.new.example" in order
    for raw, content in paths.items():
        assert mapped(raw).read_bytes() == content



def test_background_certificate_job_reports_request_identity_and_result():
    rpc_path = Path(__file__).resolve().parents[2] / "node/agent/rpc.py"
    tree = ast.parse(rpc_path.read_text(encoding="utf-8"))
    method = next(node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name == "cert_issue")
    method.decorator_list = []
    workers = []
    issued = []

    def issue(raw):
        domains = json.loads(raw)["domains"]
        issued.append(domains)
        return {"ok": True, "issued": domains}

    scope = {
        "Depends": lambda dependency: None,
        "_verified_body": None,
        "_CERT_JOB_LOCK": Lock(),
        "_CERT_JOBS": {},
        "json": json,
        "os": SimpleNamespace(urandom=lambda size: bytes([7]) * size),
        "Thread": lambda target, **options: SimpleNamespace(start=lambda: workers.append(target)),
        "issue_certificate": issue,
    }
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(rpc_path), "exec"), scope)
    request = scope["cert_issue"]
    first = request(b'{"domains":["vpn.example"],"background":true}')
    same = request(b'{"domains":["vpn.example"],"background":true}')
    different = request(b'{"domains":["other.example"],"background":true}')
    assert first["pending"] and len(workers) == 1
    assert same["jobId"] == first["jobId"] and not same["differentRequest"]
    assert different["jobId"] == first["jobId"] and different["differentRequest"]
    poll = json.dumps({"jobId": first["jobId"]}).encode()
    assert request(poll)["pending"]
    workers[0]()
    assert request(poll) == {"ok": True, "issued": ["vpn.example"]}
    assert issued == [["vpn.example"]]
