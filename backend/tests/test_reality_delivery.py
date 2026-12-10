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