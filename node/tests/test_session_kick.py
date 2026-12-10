import pathlib
import sys
import time
from types import SimpleNamespace

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent import sessions
from agent.services import xray_config


def test_kick_xray_matches_owner_transport_and_established_socket(monkeypatch):
    now = 1_800_000_000
    stamp = time.strftime("%Y/%m/%d %H:%M:%S", time.localtime(now - 1))
    monkeypatch.setattr(sessions.time, "time", lambda: now)
    monkeypatch.setattr(sessions, "_tail", lambda _: [
        f"{stamp} from 198.51.100.7:52341 accepted tcp:example.com:443 [reality-tcp -> direct] email: alice",
        f"{stamp} from 198.51.100.7:52342 accepted tcp:example.com:443 [reality-tcp >> direct] email: bob",
        f"{stamp} from 198.51.100.7:52343 accepted tcp:example.com:443 [vless-gr >> direct] email: alice",
    ])
    monkeypatch.setattr(xray_config, "front_ports", lambda: {
        "tls": [443], "plain": [], "vmessTls": 0, "vmessPlain": 0,
    })
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        if args[1] == "-tnpH":
            return SimpleNamespace(stdout="\n".join(
                f'0 0 192.0.2.10:443 198.51.100.7:{port} users:(("xray",pid=41,fd=3))'
                for port in (52341, 52342, 52343)
            ))
        return SimpleNamespace(returncode=0, stdout="socket closed")

    monkeypatch.setattr(sessions.subprocess, "run", run)
    assert sessions.kick_xray("alice", "198.51.100.7") == 1
    assert len(calls) == 2
    assert calls[1][-3:] == ["dport", "=", "52341"]
