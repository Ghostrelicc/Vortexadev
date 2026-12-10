import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent/main.py"


def initialize(values):
    tree = ast.parse(MAIN.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_initialize_ssh_messages")
    ns = {"kv_get": lambda k, default=None: values.get(k, default),
          "kv_set": lambda k, v: values.__setitem__(k, v),
          "SSH_BANNER_VERSION": "new-banner", "SSH_SERVER_MESSAGE_VERSION": "new-message",
          "DEFAULT_SSH_BANNER": "default banner", "DEFAULT_SSH_SERVER_MESSAGE": "default message"}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(MAIN), "exec"), ns)
    ns["_initialize_ssh_messages"]()


def test_saved_banner_survives_restart_and_version_change():
    values = {"ssh.banner": "custom banner", "ssh.banner.version": "old"}
    initialize(values)
    initialize(values)
    assert values["ssh.banner"] == "custom banner"
    assert values["ssh.banner.version"] == "new-banner"


def test_saved_server_message_survives_reload_without_version_marker():
    values = {"ssh.serverMessage": "custom message"}
    initialize(values)
    assert values["ssh.serverMessage"] == "custom message"
    assert values["ssh.serverMessage.version"] == "new-message"


def test_explicit_empty_messages_are_preserved():
    values = {"ssh.banner": "", "ssh.serverMessage": ""}
    initialize(values)
    assert values["ssh.banner"] == ""
    assert values["ssh.serverMessage"] == ""


def test_fresh_install_initializes_both_defaults():
    values = {}
    initialize(values)
    assert values["ssh.banner"] == "default banner"
    assert values["ssh.serverMessage"] == "default message"

def _load(names, ns):
    tree = ast.parse(MAIN.read_text())
    nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def _save_ns(values):
    return _load({"_save_ssh_messages", "_ssh_banner_enabled", "_ssh_message_enabled"}, {
        "Optional": __import__("typing").Optional,
        "kv_get": lambda k, default="": values.get(k, default),
        "kv_set": lambda k, v: values.__setitem__(k, v),
        "_with_attribution": lambda t: t + " [seal]",
        "write_pre_auth_banner": lambda: None,
        "write_user_banner_files": lambda: None,
        "SSH_BANNER_VERSION": "b", "SSH_SERVER_MESSAGE_VERSION": "m",
    })


def test_banner_save_persists_text_and_switches():
    values = {}
    ns = _save_ns(values)
    ns["_save_ssh_messages"]("my banner", None, False, None)
    assert values["ssh.banner"] == "my banner [seal]"
    assert ns["_ssh_banner_enabled"]() is False
    assert ns["_ssh_message_enabled"]() is True


def test_server_message_save_persists_and_can_be_emptied():
    values = {}
    ns = _save_ns(values)
    ns["_save_ssh_messages"](None, "hello", None, False)
    assert values["ssh.serverMessage"] == "hello [seal]"
    assert ns["_ssh_message_enabled"]() is False
    ns["_save_ssh_messages"](None, "   ", None, None)
    assert values["ssh.serverMessage"] == ""
