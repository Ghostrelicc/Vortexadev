"""Minimal smoke test — importable without root or systemd."""
import importlib


def test_imports():
    for mod in [
        "agent",
        "agent.config",
        "agent.handshake",
        "agent.heartbeat",
        "agent.rpc",
        "agent.services.xray",
        "agent.services.nginx",
        "agent.services.ssh",
        "agent.services.zivpn",
    ]:
        importlib.import_module(mod)
