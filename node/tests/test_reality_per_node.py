import os
import pathlib
import stat
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.services import reality


def _fake_xray(dir_: pathlib.Path) -> str:
    p = dir_ / "xray"
    p.write_text(
        "#!/usr/bin/env python3\n"
        "import secrets\n"
        "print('PrivateKey: ' + secrets.token_urlsafe(32))\n"
        "print('Password (PublicKey): ' + secrets.token_urlsafe(32))\n"
    )
    p.chmod(0o755)
    return str(p)


def _setup():
    d = pathlib.Path(tempfile.mkdtemp())
    return d, d / "reality.env", _fake_xray(d)


def test_each_node_gets_distinct_keys_and_short_ids():
    d, a, xray = _setup()
    b = d / "other.env"
    assert reality.ensure_env("a.example.com", a, xray)
    assert reality.ensure_env("b.example.com", b, xray)
    va, vb = reality._read(a), reality._read(b)
    assert va["REALITY_TCP_PRIVATE_KEY"] != vb["REALITY_TCP_PRIVATE_KEY"]
    sids = va["REALITY_TCP_SHORT_IDS"].split(",")
    assert len(sids) == 3 and all(len(s) == 16 for s in sids)
    assert stat.S_IMODE(os.stat(a).st_mode) == 0o600


def test_regenerate_replaces_private_key():
    d, a, xray = _setup()
    reality.ensure_env("a.example.com", a, xray)
    before = reality._read(a)["REALITY_TCP_PRIVATE_KEY"]
    assert reality.regenerate(a, xray)
    assert reality._read(a)["REALITY_TCP_PRIVATE_KEY"] != before
    assert stat.S_IMODE(os.stat(a).st_mode) == 0o600


def test_short_ids_validation_and_never_empty():
    d, a, xray = _setup()
    reality.ensure_env("a.example.com", a, xray)
    cur = reality.set_short_ids(["abcd1234"], [], a)
    assert "abcd1234" in cur
    for bad in ["abc", "zzzzzzzz", "0123456789abcdef00"]:
        try:
            reality.set_short_ids([bad], [], a)
            raise AssertionError(bad)
        except ValueError:
            pass
    try:
        reality.set_short_ids([], cur, a)
        raise AssertionError("emptied")
    except ValueError:
        pass


def test_view_never_exposes_private_key():
    d, a, xray = _setup()
    reality.ensure_env("a.example.com", a, xray)
    priv = reality._read(a)["REALITY_TCP_PRIVATE_KEY"]
    assert priv not in repr(reality.settings_view(a))


def test_shared_panel_keys_rejected():
    d, a, xray = _setup()
    reality.ensure_env("a.example.com", a, xray)
    assert reality.apply_panel({"sealed": {}}, b"k", a) is False


def test_public_settings_preserve_both_node_private_keys(monkeypatch):
    from agent.nodecrypto import seal
    import json
    d, path, xray = _setup()
    reality.ensure_env("a.example.com", path, xray)
    before = reality._read(path)
    monkeypatch.setenv("NODE_ID", "node-a")
    settings = {"rev": "public-r2", "shortId": "0123456789abcdef", "serverName": "a.example.com", "fingerprint": "chrome", "dests": [{"port": 443, "dest": "dash.cloudflare.com:443", "serverNames": ["dash.cloudflare.com"]}]}
    env = seal(b"node-key", "reality-settings", "reality-settings:node-a", json.dumps(settings).encode())
    assert reality.apply_panel({"settingsSealed": env}, b"node-key", path)
    after = reality._read(path)
    for prefix in ("REALITY_TCP", "REALITY_XHTTP"):
        assert after[prefix + "_PRIVATE_KEY"] == before[prefix + "_PRIVATE_KEY"]
        assert after[prefix + "_PUBLIC_KEY"] == before[prefix + "_PUBLIC_KEY"]
    assert after["REALITY_PANEL_REV"] == "public-r2"
    assert "dash.cloudflare.com:443" in after["REALITY_DESTS"]
    assert not reality.apply_panel({"settingsSealed": env}, b"wrong-key", path)
