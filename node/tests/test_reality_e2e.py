"""REALITY keys, env generation and real-Xray end-to-end traffic.

The e2e part needs a real xray binary (XRAY_BIN or /usr/local/bin/xray) and
free ports 443/18443/18445/10042; it is skipped otherwise. Run as root.
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import socket
import stat
import subprocess
import sys
import time

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from agent.services import reality, xray_config  # noqa: E402

XRAY = os.environ.get("XRAY_BIN") or shutil.which("xray") or "/usr/local/bin/xray"
HAVE_XRAY = pathlib.Path(XRAY).is_file()
UUID = "11111111-1111-4111-8111-111111111111"
SNI = "vpn.test"

OLD = "Private key: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nPublic key: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n"
NEW = (
    "PrivateKey: MGvI-UAo4xHiOLAgDBITGf1k4SKehJth67zts37QM3w\n"
    "Password (PublicKey): OuIYnViuKQCHZ7w3PvE5GqjPEHj755ltmSpZ0NRH2EI\n"
    "Hash32: yg9XNU6S0CUeWZNmJHnk_rBdjA3Kqh4zyp3N5u_IaP4\n"
)


def test_parse_old_format():
    assert reality.parse_x25519(OLD) == ("a" * 43, "b" * 43)


def test_parse_new_format():
    assert reality.parse_x25519(NEW) == (
        "MGvI-UAo4xHiOLAgDBITGf1k4SKehJth67zts37QM3w",
        "OuIYnViuKQCHZ7w3PvE5GqjPEHj755ltmSpZ0NRH2EI",
    )


def test_parse_garbage():
    assert reality.parse_x25519("nope") is None


def _fake_xray(tmp: pathlib.Path) -> str:
    p = tmp / "fakexray"
    p.write_text("#!/bin/sh\ncat <<'EOF'\n" + NEW + "EOF\n")
    p.chmod(0o755)
    return str(p)


def test_env_generated_0600_and_not_overwritten(tmp_path):
    env = tmp_path / "reality.env"
    assert reality.ensure_env(SNI, env, _fake_xray(tmp_path))
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    before = env.read_text()
    assert "REALITY_TCP_PRIVATE_KEY=" in before and f"REALITY_XHTTP_SERVER_NAMES={SNI}" in before
    # A second run with a different generator must NOT rotate keys.
    other = tmp_path / "other"
    other.write_text("#!/bin/sh\necho 'PrivateKey: " + "z" * 43 + "'\necho 'Public key: " + "y" * 43 + "'\n")
    other.chmod(0o755)
    assert reality.ensure_env("other.test", env, str(other))
    assert env.read_text() == before


def test_public_params_never_contain_private_key(tmp_path):
    env = tmp_path / "reality.env"
    reality.ensure_env(SNI, env, _fake_xray(tmp_path))
    vals = reality._read(env)
    pub = reality.public_params(vals)
    blob = json.dumps(pub)
    assert set(pub) == {"tcp", "xhttp"}
    assert vals["REALITY_TCP_PRIVATE_KEY"] not in blob
    assert pub["tcp"]["serverName"] == SNI and pub["tcp"]["shortId"]


# ---------------------------------------------------------------- real xray

PIN = [""]


def _setup_env(tmp: pathlib.Path, monkeypatch, shared: bool = False, forward: bool = False) -> dict:
    env = tmp / "reality.env"
    assert reality.ensure_env(SNI, env, XRAY)
    if shared:
        values = reality._read(env)
        for suffix in ("PRIVATE_KEY", "PUBLIC_KEY", "SHORT_IDS"):
            values[f"REALITY_XHTTP_{suffix}"] = values[f"REALITY_TCP_{suffix}"]
        env.write_text("".join(f"{k}={v}\n" for k, v in values.items()))
    if forward:
        with env.open("a") as fh:
            fh.write(f"REALITY_FORWARD=1\nREALITY_DESTS=443|127.0.0.1:18443|{SNI}\n")
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
         "-subj", f"/CN={SNI}", "-addext", f"subjectAltName=DNS:{SNI}",
         "-keyout", str(tmp / "key.pem"), "-out", str(tmp / "cert.pem")],
        check=True, capture_output=True,
    )
    der = subprocess.run(["openssl", "x509", "-in", str(tmp / "cert.pem"), "-outform", "DER"],
                         capture_output=True, check=True).stdout
    import hashlib
    PIN[0] = hashlib.sha256(der).hexdigest()
    extra = tmp / "front.env"
    extra.write_text(
        f"FULLCHAIN={tmp/'cert.pem'}\nCERTKEY={tmp/'key.pem'}\n"
        "XRAY_FRONT_TLS_PORTS=443\nXRAY_FRONT_PLAIN_PORTS=\n"
        "XRAY_VMESS_TCP_TLS_PORT=0\nXRAY_VMESS_TCP_PLAIN_PORT=0\n"
    )
    monkeypatch.setattr(xray_config, "ENV_FILES", (str(env), str(extra)))
    return reality.public_params()


def _build(flow: str = "xtls-rprx-vision") -> dict:
    cfg = _build_raw(flow)
    cfg["log"] = {"loglevel": "warning"}  # sandbox has no /var/log/xray
    return cfg


def _build_raw(flow: str) -> dict:
    return xray_config.build([{
        "username": "alice", "uuid": UUID, "protocol": "vless", "flow": flow,
        "transports": ["tcp", "reality-tcp", "xhttp", "reality-xhttp", "grpc"],
        "xhttpMode": "auto,stream-one",
    }], {})


@pytest.mark.skipif(not HAVE_XRAY, reason="xray binary not available")
def test_build_all_transports_passes_xray_test(tmp_path, monkeypatch):
    _setup_env(tmp_path, monkeypatch)
    cfg = _build()
    tags = {i["tag"] for i in cfg["inbounds"]}
    assert {"reality-tcp", "reality-xhttp", "front-tls-443"} <= tags
    for i in cfg["inbounds"]:
        if i["tag"] == "reality-tcp":
            assert i["settings"]["clients"][0]["flow"] == "xtls-rprx-vision"
        if i["tag"] in ("reality-xhttp",) or i["tag"].startswith("vless-gr"):
            assert all("flow" not in c or not c["flow"] for c in i["settings"]["clients"])
    path = tmp_path / "server.json"
    path.write_text(json.dumps(cfg))
    r = subprocess.run([XRAY, "run", "-test", "-c", str(path)], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def _wait(port: int, t: float = 8) -> None:
    end = time.time() + t
    while time.time() < end:
        try:
            socket.create_connection(("127.0.0.1", port), 0.3).close()
            return
        except OSError:
            time.sleep(0.1)
    raise AssertionError(f"port {port} never opened")


def _client(outbound: dict, port: int) -> dict:
    return {
        "log": {"loglevel": "warning"},
        "inbounds": [{"listen": "127.0.0.1", "port": port, "protocol": "socks", "settings": {"udp": True}}],
        "outbounds": [outbound],
    }


def _vless(stream: dict, flow: str = "", port: int = 443) -> dict:
    user = {"id": UUID, "encryption": "none"}
    if flow:
        user["flow"] = flow
    return {"protocol": "vless", "settings": {"vnext": [{"address": "127.0.0.1", "port": port, "users": [user]}]},
            "streamSettings": stream}


def _curl(socks: int) -> str:
    r = subprocess.run(["curl", "-sS", "-m", "15", "--socks5-hostname", f"127.0.0.1:{socks}",
                        "-o", "/dev/null", "-w", "%{http_code}", "https://www.cloudflare.com/cdn-cgi/trace"],
                       capture_output=True, text=True)
    return r.stdout.strip() or r.stderr.strip()


@pytest.mark.skipif(not HAVE_XRAY or os.geteuid() != 0, reason="needs xray + root for :443")
@pytest.mark.parametrize("shared,forward", [(False, False), (True, False), (True, True)])
def test_end_to_end_traffic(tmp_path, monkeypatch, shared, forward):
    pub = _setup_env(tmp_path, monkeypatch, shared, forward)
    cfg = _build()
    (tmp_path / "server.json").write_text(json.dumps(cfg))
    srv = subprocess.Popen([XRAY, "run", "-c", str(tmp_path / "server.json")],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    procs = [srv]
    try:
        _wait(443)
        tcp, xh = pub["tcp"], pub["xhttp"]
        gr_port = xray_config.local_port("vless", "gr")
        cases = {
            "tls-tcp-vision": _vless({"network": "tcp", "security": "tls",
                                      "tlsSettings": {"serverName": SNI, "pinnedPeerCertSha256": PIN[0], "fingerprint": "chrome"}},
                                     "xtls-rprx-vision"),
            "tls-tcp-vision-udp443": _vless({"network": "tcp", "security": "tls",
                                             "tlsSettings": {"serverName": SNI, "pinnedPeerCertSha256": PIN[0], "fingerprint": "chrome"}},
                                            "xtls-rprx-vision-udp443"),
            "reality-tcp": _vless({"network": "tcp", "security": "reality",
                                   "realitySettings": {"serverName": tcp["serverName"], "publicKey": tcp["publicKey"],
                                                       "shortId": tcp["shortId"], "fingerprint": "chrome"}},
                                  "xtls-rprx-vision"),
            "reality-xhttp-stream-one": _vless({"network": "xhttp", "security": "reality",
                                                "xhttpSettings": {"mode": "stream-one", "path": xray_config.path_for("vless", "xh1"), "host": SNI},
                                                "realitySettings": {"serverName": xh["serverName"], "publicKey": xh["publicKey"],
                                                                    "shortId": xh["shortId"], "fingerprint": "chrome"}}),
            "grpc-xray-leg": _vless({"network": "grpc", "grpcSettings": {"serviceName": "rpc", "multiMode": False}},
                                    port=gr_port),
        }
        results = {}
        for i, (name, ob) in enumerate(cases.items()):
            sp = 21080 + i
            (tmp_path / f"{name}.json").write_text(json.dumps(_client(ob, sp)))
            c = subprocess.Popen([XRAY, "run", "-c", str(tmp_path / f"{name}.json")],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            procs.append(c)
            _wait(sp)
            results[name] = _curl(sp)
        print(json.dumps(results, indent=2))
        assert all(v == "200" for v in results.values()), results
    finally:
        for p in procs:
            p.terminate()
        out = srv.communicate(timeout=5)[0].decode(errors="replace")
        print(out[-3000:])



@pytest.mark.skipif(not HAVE_XRAY, reason="xray binary not available")
def test_split_raw_tcp_transfers_more_than_a_handshake(tmp_path, monkeypatch):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    def free_port():
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            return probe.getsockname()[1]

    body = b"split-transport-payload" * 8192

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    web_port, tls_port, reality_port = (free_port() for _ in range(3))
    _setup_env(tmp_path, monkeypatch, shared=True)
    front = tmp_path / "front.env"
    front.write_text(front.read_text().replace("XRAY_FRONT_TLS_PORTS=443", f"XRAY_FRONT_TLS_PORTS={web_port}")
                     + f"XRAY_DIRECT_TCP_TLS_PORT={tls_port}\nXRAY_DIRECT_REALITY_TCP_PORT={reality_port}\n")
    facts = reality.public_params()
    config = _build()
    for inbound in config["inbounds"]:
        inbound["listen"] = "127.0.0.1"

    def start(name, config):
        path = tmp_path / f"{name}.json"
        path.write_text(json.dumps(config))
        out = (tmp_path / f"{name}.log").open("w")
        output.append(out)
        proc = subprocess.Popen([XRAY, "run", "-c", str(path)], stdout=out, stderr=out)
        processes.append(proc)

    processes, output = [], []
    try:
        start("server", config)
        _wait(tls_port)
        _wait(reality_port)
        tcp = facts["tcp"]
        variants = {
            "tls": _vless({"network": "tcp", "security": "tls",
                           "tlsSettings": {"serverName": SNI, "pinnedPeerCertSha256": PIN[0], "fingerprint": "chrome"}},
                          "xtls-rprx-vision", tls_port),
            "reality": _vless({"network": "tcp", "security": "reality",
                               "realitySettings": {"serverName": tcp["serverName"], "publicKey": tcp["publicKey"],
                                                   "shortId": tcp["shortId"], "fingerprint": "chrome"}},
                              "xtls-rprx-vision", tcp["port"]),
        }
        for name, outbound in variants.items():
            socks = free_port()
            start(name, _client(outbound, socks))
            _wait(socks)
            result = subprocess.run(["curl", "-sS", "--fail", "--noproxy", "", "--max-time", "8",
                                     "--socks5-hostname", f"127.0.0.1:{socks}",
                                     f"http://127.0.0.1:{server.server_port}/"], capture_output=True)
            assert result.returncode == 0 and result.stdout == body, (name, result.stderr)
    finally:
        for proc in processes:
            proc.terminate()
            proc.wait(timeout=5)
        for out in output:
            out.close()
        server.shutdown()
        server.server_close()
