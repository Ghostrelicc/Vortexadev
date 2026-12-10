"""Authenticated enrollment of the panel's PUBLIC client certificate only."""
import hashlib
import hmac
import os
import pathlib
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import rsa


def accept_panel_certificate(cfg, response):
    cert = str(response.get('panelClientCert') or '')
    signature = str(response.get('panelClientCertSig512') or '')
    if not cert or not cfg.shared_secret:
        return False
    message = f'mtls:{cfg.node_id}:{cert}'.encode()
    expected = hmac.new(cfg.shared_secret.encode(), message, hashlib.sha512).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise ValueError('panel client certificate signature rejected')
    parsed = x509.load_pem_x509_certificate(cert.encode())
    key = parsed.public_key()
    if not isinstance(key, rsa.RSAPublicKey) or key.key_size < 4096 or parsed.signature_hash_algorithm.name != 'sha512':
        raise ValueError('panel client certificate must use RSA-4096 and SHA-512')
    destination = pathlib.Path(cfg.server_cert).parent / 'panel-client.crt'
    if destination.exists() and destination.read_text() == cert:
        return True
    # Never silently replace an enrolled client identity.
    if destination.exists():
        raise ValueError('panel client certificate changed; explicit re-enrollment required')
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as handle:
        handle.write(cert)
    return True


def client_trust(cfg):
    path = pathlib.Path(cfg.server_cert).parent / 'panel-client.crt'
    return path if path.exists() else None