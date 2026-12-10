import importlib.util
import json
from pathlib import Path
import pytest

path = Path(__file__).resolve().parents[1] / 'agent/node_mtls.py'
spec = importlib.util.spec_from_file_location('node_mtls_test', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_existing_identity_permissions_repaired_and_corruption_rejected(tmp_path, monkeypatch):
    monkeypatch.setenv('PANEL_STATE_DIR', str(tmp_path))
    directory = tmp_path / 'node-mtls'
    directory.mkdir(mode=0o755)
    name = module.hashlib.sha256(b'node-a').hexdigest()
    stored = directory / f'{name}.json'
    identity = {'cert':'BEGIN CERTIFICATE', 'key':'BEGIN PRIVATE KEY'}
    stored.write_text(json.dumps(identity))
    stored.chmod(0o644)
    assert module.panel_client_identity('node-a') == identity
    assert stored.stat().st_mode & 0o777 == 0o600
    assert directory.stat().st_mode & 0o777 == 0o700
    stored.write_text('corrupt')
    with pytest.raises(ValueError):
        module.panel_client_identity('node-a')
    assert stored.read_text() == 'corrupt'