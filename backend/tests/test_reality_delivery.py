import importlib.util
import json
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "agent/reality_delivery.py"
spec = importlib.util.spec_from_file_location("reality_delivery", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_seals_public_settings_for_exact_node_and_scrubs_obsolete_keys():
    values = {module.KEY: json.dumps({"rev": "r2", "privateKey": "never-send", "publicKey": "obsolete", "serverName": "wrong.test"})}
    seen = []
    def seal(secret, purpose, aad, body):
        seen.append((secret, purpose, aad, json.loads(body)))
        return {"ct": "encrypted"}
    out = module.reality_fragment("node-a", "r1", "node-secret", values.get, values.__setitem__, seal)
    assert out == {"realityKeys": {"rev": "r2", "settingsSealed": {"ct": "encrypted"}}}
    assert seen[0][:3] == ("node-secret", "reality-settings", "reality-settings:node-a")
    assert "privateKey" not in seen[0][3]
    assert "publicKey" not in seen[0][3]
    assert seen[0][3]["serverName"] == "dash.cloudflare.com"
    saved = json.loads(values[module.KEY])
    assert "privateKey" not in saved
    assert saved["publicKey"] == ""
    assert module.reality_fragment("node-a", "r2", "node-secret", values.get, values.__setitem__, seal) == {}
    assert module.reality_fragment("node-a", "r1", "", values.get, values.__setitem__, seal) == {}

def test_node_restores_reality_revision_when_xray_cannot_apply():
    import ast
    import builtins
    from threading import RLock
    from types import SimpleNamespace

    heartbeat = Path(__file__).resolve().parents[2] / "node/agent/heartbeat.py"
    tree = ast.parse(heartbeat.read_text(encoding="utf-8"))
    apply = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_apply_reality_keys")
    revision = {"value": "old"}
    attempts = []

    def update(bundle, secret):
        revision["value"] = bundle["rev"]
        return True

    def reload(users, policy, *, keep_previous):
        assert keep_previous and users == [{"username": "buyer"}]
        attempts.append(revision["value"])
        if len(attempts) == 1:
            raise RuntimeError("restart failed")

    services = SimpleNamespace(
        enforce=SimpleNamespace(filter_active=lambda users: (users, {})),
        reality=SimpleNamespace(REALITY_ENV=Path("reality"), apply_panel=update,
            _read=lambda path: dict(revision), _write=lambda previous, path: revision.update(previous)),
        xray=SimpleNamespace(apply_users=reload),
    )
    namespace = {
        "__builtins__": {**vars(builtins), "__import__": lambda *args, **kwargs: services},
        "_enforce_lock": RLock(),
        "_last_user_set": [{"xray": [{"username": "buyer"}], "policy": {}}],
    }
    exec(compile(ast.Module(body=[apply], type_ignores=[]), str(heartbeat), "exec"), namespace)
    namespace["_apply_reality_keys"]({"rev": "new"}, b"test")
    assert revision["value"] == "old"
    namespace["_apply_reality_keys"]({"rev": "new"}, b"test")
    assert revision["value"] == "new"
    assert attempts == ["new", "new"]
