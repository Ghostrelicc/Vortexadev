"""Socket-level payload regressions for both installed SSH bridges."""
import asyncio
import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("relative", ["node/agent/ssh_ws.py", "backend/agent/ssh_ws.py"])
@pytest.mark.parametrize("mode", ["fragmented", "websocket", "upgrade", "connect"])
def test_payload_tunnel_preserves_ssh_bytes(relative, mode, tmp_path):
    spec = importlib.util.spec_from_file_location("bridge_under_test", ROOT / relative)
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    if hasattr(bridge, "PEER_MAP"):
        bridge.PEER_MAP = tmp_path / "peers.json"

    async def run():
        received = []
        async def ssh(reader, writer):
            writer.write(b"SSH-2.0-regression\r\n")
            await writer.drain()
            data = await reader.read(4096)
            received.append(data)
            writer.write(data)
            await writer.drain()
            writer.close()
            await writer.wait_closed()
        ssh_server = await asyncio.start_server(ssh, "127.0.0.1", 0)
        bridge.SSH_PORT = ssh_server.sockets[0].getsockname()[1]
        server = await asyncio.start_server(bridge.handle, "127.0.0.1", 0)
        reader, writer = await asyncio.open_connection("127.0.0.1", server.sockets[0].getsockname()[1])
        payload = b"SSH-2.0-client\r\n"
        if mode == "fragmented":
            writer.write(b"G")
            await writer.drain()
            await asyncio.sleep(0.04)
            writer.write(b"ET / HTTP/1.1\r\nHost: test\r\n\r\n")
        elif mode == "websocket":
            mask = b"abcd"
            frame = bytes([0x82, 0x80 | len(payload)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            writer.write(b"GET / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n" + frame)
        elif mode == "upgrade":
            writer.write(b"GET / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
        else:
            writer.write(b"CONNECT test:22 HTTP/1.1\r\nHost: test\r\n\r\n")
        await writer.drain()
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 2)
            assert head.startswith(b"HTTP/1.1 101" if mode in ("websocket", "upgrade") else b"HTTP/1.1 200")
            if mode == "websocket":
                assert b"Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" in head
                _, banner = await asyncio.wait_for(bridge._read_ws_frame(reader), 2)
                assert banner == b"SSH-2.0-regression\r\n"
                _, echo = await asyncio.wait_for(bridge._read_ws_frame(reader), 2)
            else:
                assert await asyncio.wait_for(reader.readline(), 2) == b"SSH-2.0-regression\r\n"
                writer.write(payload)
                await writer.drain()
                echo = await asyncio.wait_for(reader.readline(), 2)
            assert echo == payload
            assert received == [payload]
        finally:
            writer.close()
            await writer.wait_closed()
            server.close()
            ssh_server.close()
            await server.wait_closed()
            await ssh_server.wait_closed()
    asyncio.run(run())