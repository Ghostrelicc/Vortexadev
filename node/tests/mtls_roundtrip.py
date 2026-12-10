"""Real TLS handshake regression driven by the panel certificate test."""
import datetime
import hashlib
import hmac
import json
import pathlib
import socket
import ssl
import sys
import threading
from types import SimpleNamespace
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from agent.mtls import accept_panel_certificate

directory = pathlib.Path(sys.argv[1])
identity = json.loads(sys.stdin.read())
client_cert = directory / 'client.crt'
client_key = directory / 'client.key'
client_cert.write_text(identity['cert'])
client_key.write_text(identity['key'])
key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')])
now = datetime.datetime.now(datetime.timezone.utc)
cert = x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=1)).sign(key, hashes.SHA512())
server_cert, server_key = directory / 'server.crt', directory / 'server.key'
server_cert.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
server_key.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
cfg = SimpleNamespace(node_id='node-a', shared_secret='test-secret', server_cert=server_cert)
sig = hmac.new(b'test-secret', f"mtls:node-a:{identity['cert']}".encode(), hashlib.sha512).hexdigest()
assert accept_panel_certificate(cfg, {'panelClientCert': identity['cert'], 'panelClientCertSig512': sig})
try:
    accept_panel_certificate(cfg, {'panelClientCert': identity['cert'], 'panelClientCertSig512': '0'*128})
    raise AssertionError('forged enrollment accepted')
except ValueError:
    pass
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(server_cert, server_key)
context.load_verify_locations(client_cert)
context.verify_mode = ssl.CERT_REQUIRED
listener = socket.socket()
listener.bind(('127.0.0.1', 0))
listener.listen()
port = listener.getsockname()[1]
outcomes = []
def serve():
    for _ in range(2):
        raw, _ = listener.accept()
        try:
            with context.wrap_socket(raw, server_side=True) as connection:
                connection.recv(1)
                connection.sendall(b'Y')
                outcomes.append(True)
        except (ssl.SSLError, ConnectionResetError):
            outcomes.append(False)
            raw.close()
thread = threading.Thread(target=serve)
thread.start()
for authorized in (True, False):
    client = ssl.create_default_context(cafile=str(server_cert))
    if authorized:
        client.load_cert_chain(client_cert, client_key)
    try:
        with client.wrap_socket(socket.create_connection(('127.0.0.1',port),timeout=5), server_hostname='localhost') as connection:
            connection.sendall(b'X')
            assert connection.recv(1) == b'Y'
            assert authorized
    except (ssl.SSLError, ConnectionResetError):
        assert not authorized
thread.join(timeout=5)
listener.close()
assert outcomes == [True, False], outcomes

# Exercise the actual agent RPC handler over real HTTP/2 TLS, not a toy reply.
import asyncio
import time
import grpc
from agent.rpc import build_app
from agent.grpc_server import build_handler, GRPC_METHOD
from agent import nodecrypto
nodecrypto._latched = [False]
nodecrypto.LATCH_FILE = directory / 'sig512-latch'
cfg = SimpleNamespace(node_id='node-a', node_uuid='test-uuid', shared_secret='test-secret', bearer='test-bearer', server_cert=server_cert, server_key=server_key, agent_port=4001, grpc_port=4002)
async def rpc_roundtrip():
    app = build_app(cfg)
    server = grpc.aio.server()
    server.add_generic_rpc_handlers((grpc.method_handlers_generic_handler("grvpn.NodeControl", {"Call": grpc.unary_unary_rpc_method_handler(build_handler(cfg, app), request_deserializer=None, response_serializer=None)}),))
    creds = grpc.ssl_server_credentials([(server_key.read_bytes(), server_cert.read_bytes())], root_certificates=client_cert.read_bytes(), require_client_auth=True)
    port = server.add_secure_port('127.0.0.1:0', creds)
    await server.start()
    try:
        credentials = grpc.ssl_channel_credentials(server_cert.read_bytes(), client_key.read_bytes(), client_cert.read_bytes())
        async with grpc.aio.secure_channel(f'127.0.0.1:{port}', credentials, options=[('grpc.ssl_target_name_override','localhost')]) as channel:
            rpc = channel.unary_unary(GRPC_METHOD, request_serializer=lambda b:b, response_deserializer=lambda b:b)
            ts = str(int(time.time()))
            sig256,sig512 = nodecrypto.sign_pair('test-secret', f'{ts}.{{}}')
            call = rpc(b'{}',metadata=[('authorization','Bearer test-bearer'),('x-rpc-method','agent.cert'),('x-timestamp',ts),('x-signature',sig256),('x-signature-512',sig512)],timeout=5)
            body = await call
            assert json.loads(body)['pem'] == server_cert.read_text()
            trailers = dict(await call.trailing_metadata())
            assert nodecrypto.verify('test-secret', trailers['x-node-timestamp'].encode()+b'.'+body, trailers['x-node-signature'], trailers['x-node-signature-512'], latch=False)
            try:
                await rpc(b'{}',metadata=[('x-rpc-method','agent.cert'),('x-timestamp',ts),('x-signature-512','0'*128)],timeout=5)
                raise AssertionError('forged RPC accepted')
            except grpc.aio.AioRpcError as error:
                assert error.code() == grpc.StatusCode.UNAUTHENTICATED
        async with grpc.aio.secure_channel(f'127.0.0.1:{port}', grpc.ssl_channel_credentials(server_cert.read_bytes()), options=[('grpc.ssl_target_name_override','localhost')]) as stranger:
            rpc = stranger.unary_unary(GRPC_METHOD)
            try:
                await rpc(b'{}',timeout=3)
                raise AssertionError('client without certificate reached RPC')
            except grpc.aio.AioRpcError:
                pass
    finally:
        await server.stop(0)
asyncio.run(rpc_roundtrip())