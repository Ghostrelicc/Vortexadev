import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from agent import nodecrypto


def test_sha512_latch_rejects_legacy_requests(tmp_path, monkeypatch):
    monkeypatch.setattr(nodecrypto, 'LATCH_FILE', tmp_path / 'panel-sig512')
    monkeypatch.setattr(nodecrypto, '_latched', [None])
    s256, s512 = nodecrypto.sign_pair('node-test-key', '123.body')
    assert len(s512) == 128
    assert nodecrypto.verify('node-test-key', '123.body', s256, None)
    assert nodecrypto.verify('node-test-key', '123.body', s256, s512)
    assert not nodecrypto.verify('node-test-key', '123.body', s256, None)
    monkeypatch.setattr(nodecrypto, '_latched', [None])
    assert nodecrypto.panel_latched()
    assert not nodecrypto.verify('node-test-key', 'changed', s256, s512)


def test_aes256_envelope_is_authenticated_and_node_specific():
    env = nodecrypto.seal('node-test-key', 'users', 'users:node-a', b'fictional-account-list')
    assert env['alg'] == 'A256GCM'
    assert env['kdf'] == 'HKDF-SHA512'
    assert nodecrypto.unseal('node-test-key', 'users', 'users:node-a', env) == b'fictional-account-list'
    assert nodecrypto.unseal('other-key', 'users', 'users:node-a', env) is None
    assert nodecrypto.unseal('node-test-key', 'users', 'users:node-b', env) is None
    assert nodecrypto.unseal('node-test-key', 'users', 'users:node-a', {**env, 'tag': 'A' * 22}) is None