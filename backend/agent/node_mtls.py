"""Panel-owned per-node client certificates, shared with the TypeScript panel."""
import datetime
import hashlib
import json
import os
import secrets
import threading
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

_identity_files_lock = threading.Lock()


def panel_client_identity(node_id):
    directory = Path(os.environ.get('PANEL_STATE_DIR', '/etc/autoscript')) / 'node-mtls'
    identity_id = hashlib.sha256(node_id.encode()).hexdigest()
    destination = directory / f'{identity_id}.json'
    if destination.exists():
        identity = json.loads(destination.read_text())
        if 'BEGIN CERTIFICATE' not in str(identity.get('cert', '')) or 'BEGIN PRIVATE KEY' not in str(identity.get('key', '')):
            raise ValueError('invalid stored panel identity; restore backup before enrollment')
        directory.chmod(0o700)
        destination.chmod(0o600)
        return identity
    key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, f'grvpn-panel-{identity_id[:16]}')])
    now = datetime.datetime.now(datetime.timezone.utc)
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(True, False, False, False, False, True, False, False, False), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]), critical=False)
        .sign(key, hashes.SHA512()))
    identity = {'cert': certificate.public_bytes(serialization.Encoding.PEM).decode(),
                'key': key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()}
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory.chmod(0o700)
    temporary = directory / f'{identity_id}.{os.getpid()}.{secrets.token_hex(8)}.tmp'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as handle:
        json.dump(identity, handle)
    try:
        os.link(temporary, destination)
    except FileExistsError:
        identity = json.loads(destination.read_text())
    finally:
        temporary.unlink()
    return identity


def configure_client_identity(context, node_id):
    identity = panel_client_identity(node_id)
    # ssl requires paths; persist only the panel-owned client identity, 0600.
    directory = Path(os.environ.get('PANEL_STATE_DIR', '/etc/autoscript')) / 'node-mtls'
    identity_id = hashlib.sha256(node_id.encode()).hexdigest()
    cert_path, key_path = directory / f'{identity_id}.crt', directory / f'{identity_id}.key'
    with _identity_files_lock:
        for path, content in ((cert_path, identity['cert']), (key_path, identity['key'])):
            if path.exists() and path.read_text() == content:
                path.chmod(0o600)
                continue
            temporary = path.with_suffix(f'.{secrets.token_hex(8)}.tmp')
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w') as handle:
                handle.write(content)
            os.replace(temporary, path)
        context.load_cert_chain(cert_path, key_path)