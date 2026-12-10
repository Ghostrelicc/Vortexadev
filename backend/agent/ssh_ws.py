"""
SSH-over-WebSocket / HTTP-Injector bridge on 127.0.0.1:10000.
Optimized for high-throughput and stability.
"""
from __future__ import annotations
import asyncio
import base64
import hashlib
import logging
import socket
import struct
from contextlib import suppress

logging.basicConfig(level=logging.INFO, format="ssh-ws %(levelname)s %(message)s")

SSH_HOST, SSH_PORT = "127.0.0.1", 22
LISTEN_HOST, LISTEN_PORT = "127.0.0.1", 10000
CHUNK_SIZE = 256 * 1024

# Bug 9: cap concurrent connections. The previous handler had no limits at
# all — a scanner or a misbehaving client could open unbounded sockets, each
# spawning a fresh sshd backend connection, until the box ran out of FDs or
# sshd's own MaxStartups shed real users. Generous headroom is left so
# legitimate customers never notice.
_MAX_TOTAL = 2000        # sshd's MaxStartups is 500 in the drop-in
_MAX_PER_IP = 40         # more than enough for a household of tunnel apps
_IDLE_TIMEOUT = 15 * 60  # cancel a relay where nothing crosses for 15 min

_active_total = 0
_active_per_ip: dict[str, int] = {}


def _header_value(head: bytes, name: bytes) -> bytes:
    wanted = name.lower() + b":"
    for line in head.splitlines():
        if line.lower().startswith(wanted):
            return line.split(b":", 1)[1].strip()
    return b""

def _response_101(head: bytes) -> bytes:
    headers = [
        b"HTTP/1.1 101 Switching Protocols",
        b"Upgrade: websocket",
        b"Connection: Upgrade",
        b"Server: GRVPN",
    ]
    key = _header_value(head, b"sec-websocket-key")
    if key:
        accept = base64.b64encode(hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
        headers.append(b"Sec-WebSocket-Accept: " + accept)
    return b"\r\n".join(headers) + b"\r\n\r\n"

def _response_200() -> bytes:
    return b"HTTP/1.1 200 OK\r\nServer: GRVPN\r\nConnection: keep-alive\r\n\r\n"

_HTTP_METHODS = (b"GET ", b"POST", b"HEAD", b"CONN", b"PUT ", b"OPTI", b"DELE", b"TRAC", b"PATC")

async def _read_http_head(reader: asyncio.StreamReader, timeout: float = 3.0) -> bytes:
    buf = bytearray()
    try:
        # Very short first-read: direct SSH clients wait for the server banner,
        # so an empty read here should open sshd immediately, not disconnect.
        chunk = await asyncio.wait_for(reader.read(4), timeout=1.0)
        if not chunk:
            return b""
        buf.extend(chunk)
        # A fragmented HTTP method is not an SSH identification string.
        while len(buf) < 4 and any(m.startswith(bytes(buf).upper()) for m in _HTTP_METHODS):
            chunk = await asyncio.wait_for(reader.read(4 - len(buf)), timeout=timeout)
            if not chunk:
                return bytes(buf)
            buf.extend(chunk)
        head8 = bytes(buf[:8]).upper()
        if not any(head8.startswith(m) for m in _HTTP_METHODS):
            return bytes(buf)
        while b"\r\n\r\n" not in buf and b"\n\n" not in buf:
            # Leave coalesced WebSocket frames for the framed relay.
            chunk = await asyncio.wait_for(reader.read(1), timeout=timeout)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > 32768:
                break
    except asyncio.TimeoutError:
        pass
    return bytes(buf)

def _tune_socket(writer: asyncio.StreamWriter) -> None:
    sock = writer.get_extra_info("socket")
    if not sock:
        return
    try:
        writer.transport.set_write_buffer_limits(high=1024 * 1024, low=256 * 1024)
    except Exception:
        pass
    opts = [
        (socket.IPPROTO_TCP, socket.TCP_NODELAY, 1),
        (socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1),
        (socket.SOL_SOCKET, socket.SO_SNDBUF, 4 * 1024 * 1024),
        (socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024),
    ]
    if hasattr(socket, "TCP_KEEPIDLE"):
        opts.append((socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 60))
    if hasattr(socket, "TCP_KEEPINTVL"):
        opts.append((socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 10))
    if hasattr(socket, "TCP_KEEPCNT"):
        opts.append((socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 5))
    for level, opt, value in opts:
        try:
            sock.setsockopt(level, opt, value)
        except OSError:
            pass

async def _pipe(src: asyncio.StreamReader, dst: asyncio.StreamWriter,
                activity: list | None = None) -> None:
    try:
        while True:
            data = await src.read(CHUNK_SIZE)
            if not data:
                break
            if activity is not None:
                activity[0] = asyncio.get_event_loop().time()
            dst.write(data)
            await dst.drain()
    except (ConnectionResetError, BrokenPipeError, OSError):
        pass
    finally:
        # Some Android injector apps and proxies half-close the request side
        # after the payload/handshake. Closing the opposite socket immediately
        # turns that harmless FIN into an SSH EOF. Propagate EOF when possible
        # and let the connection close only after both directions finish.
        with suppress(Exception):
            dst.write_eof()
            await dst.drain()

async def _read_ws_frame(reader: asyncio.StreamReader) -> tuple[int, bytes] | None:
    """Read one RFC6455 frame from a VPN client.

    Android tunnel apps that send Sec-WebSocket-Key are real WebSocket clients:
    client -> server bytes are masked frames, and server -> client bytes must be
    unmasked WebSocket binary frames. Passing raw SSH after 101 makes these apps
    fail with "Cannot read full block, EOF reached".
    """
    try:
        first = await reader.readexactly(2)
    except (asyncio.IncompleteReadError, ConnectionResetError, OSError):
        return None
    b1, b2 = first[0], first[1]
    opcode = b1 & 0x0F
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]
    mask = b""
    if b2 & 0x80:
        mask = await reader.readexactly(4)
    payload = await reader.readexactly(length) if length else b""
    if mask and payload:
        payload = _unmask_ws_payload(payload, mask)
    return opcode, payload

def _ws_frame(payload: bytes, opcode: int = 0x2) -> bytes:
    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length <= 0xFFFF:
        header.extend((126, *struct.pack("!H", length)))
    else:
        header.extend((127, *struct.pack("!Q", length)))
    return bytes(header) + payload


def _unmask_ws_payload(payload: bytes, mask: bytes) -> bytes:
    if not mask or not payload:
        return payload
    # Android tunnel apps upload masked WebSocket frames.  The previous
    # per-byte generator became CPU-bound on large uploads; mutate four strides
    # at a time to keep SSH upload from crawling or stalling.
    out = bytearray(payload)
    for offset, key in enumerate(mask):
        out[offset::4] = bytes(byte ^ key for byte in out[offset::4])
    return bytes(out)

async def _ws_to_tcp(src: asyncio.StreamReader, dst: asyncio.StreamWriter,
                     activity: list | None = None) -> None:
    try:
        while True:
            frame = await _read_ws_frame(src)
            if frame is None:
                break
            opcode, payload = frame
            if opcode == 0x8:  # close
                break
            if opcode == 0x9:  # ping: payload is handled by the reverse writer only when needed
                continue
            if opcode in (0x0, 0x1, 0x2) and payload:
                if activity is not None:
                    activity[0] = asyncio.get_event_loop().time()
                dst.write(payload)
                await dst.drain()
    except (asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError, OSError):
        pass
    finally:
        with suppress(Exception):
            dst.write_eof()
            await dst.drain()

async def _tcp_to_ws(src: asyncio.StreamReader, dst: asyncio.StreamWriter,
                     activity: list | None = None) -> None:
    try:
        while True:
            data = await src.read(CHUNK_SIZE)
            if not data:
                break
            if activity is not None:
                activity[0] = asyncio.get_event_loop().time()
            dst.write(_ws_frame(data, 0x2))
            await dst.drain()
    except (ConnectionResetError, BrokenPipeError, OSError):
        pass
    finally:
        with suppress(Exception):
            dst.write(_ws_frame(b"", 0x8))
            await dst.drain()

async def _close_writer(writer: asyncio.StreamWriter) -> None:
    with suppress(Exception):
        writer.close()
        await writer.wait_closed()

async def handle(client_reader: asyncio.StreamReader, client_writer: asyncio.StreamWriter) -> None:
    global _active_total
    _tune_socket(client_writer)
    peer = client_writer.get_extra_info("peername")
    ip = peer[0] if peer else None

    # Bug 9: refuse the connection before opening a backend sshd socket if
    # we're at the global or per-IP cap. Legitimate customers never hit
    # these numbers — this only sheds scanners/loops.
    if _active_total >= _MAX_TOTAL or (ip and _active_per_ip.get(ip, 0) >= _MAX_PER_IP):
        logging.warning("ssh-ws cap reject peer=%s total=%d per_ip=%d",
                        peer, _active_total, _active_per_ip.get(ip or "", 0))
        with suppress(Exception):
            client_writer.close()
        return

    _active_total += 1
    if ip:
        _active_per_ip[ip] = _active_per_ip.get(ip, 0) + 1
    ssh_writer = None
    try:
        head = await _read_http_head(client_reader)
        head_upper = head[:4096].upper()
        is_http_like = bool(head) and (b"HTTP/" in head_upper or head[:8].upper().startswith(_HTTP_METHODS))
        upgrade_header = _header_value(head, b"upgrade")
        websocket_key = _header_value(head, b"sec-websocket-key")
        wants_upgrade = bool(upgrade_header) or (bool(websocket_key) and b"UPGRADE" in _header_value(head, b"connection").upper())
        framed_websocket = bool(websocket_key)

        try:
            ssh_reader, ssh_writer = await asyncio.open_connection(SSH_HOST, SSH_PORT)
            _tune_socket(ssh_writer)
        except OSError as exc:
            logging.error("ssh connect failed from %s: %s", peer, exc)
            client_writer.close()
            return

        if is_http_like:
            if head[:7].upper().startswith(b"CONNECT"):
                client_writer.write(b"HTTP/1.1 200 Connection Established\r\nServer: GRVPN\r\n\r\n")
            elif wants_upgrade:
                # Nginx needs a 101 response to switch into a full-duplex TCP
                # tunnel. HTTP Custom style payloads often omit
                # Sec-WebSocket-Key; still accept them as raw SSH-over-HTTP.
                client_writer.write(_response_101(head))
            else:
                # Direct injector/proxy connections without Upgrade expect a
                # simple 200 response before the SSH banner.
                client_writer.write(_response_200())
            await client_writer.drain()
            for sep in (b"\r\n\r\n", b"\n\n"):
                idx = head.find(sep)
                if idx != -1:
                    trailing = head[idx + len(sep):]
                    if trailing:
                        ssh_writer.write(trailing)
                        await ssh_writer.drain()
                    break
        elif head:
            ssh_writer.write(head)
            await ssh_writer.drain()

        # Bug 9 (idle watchdog): the two pipe coroutines update `activity[0]`
        # every time real bytes cross either direction. A separate watcher
        # cancels the gather if nothing has moved for _IDLE_TIMEOUT — reaps
        # zombie connections that opened, handshook, and then never carried
        # payload. Real customers with an active tunnel keep updating the
        # timestamp on every keepalive/data packet.
        loop = asyncio.get_event_loop()
        activity = [loop.time()]

        if framed_websocket:
            relay = asyncio.gather(
                _ws_to_tcp(client_reader, ssh_writer, activity),
                _tcp_to_ws(ssh_reader, client_writer, activity),
            )
        else:
            relay = asyncio.gather(
                _pipe(client_reader, ssh_writer, activity),
                _pipe(ssh_reader, client_writer, activity),
            )

        async def _idle_watchdog() -> None:
            while True:
                await asyncio.sleep(60)
                if loop.time() - activity[0] > _IDLE_TIMEOUT:
                    return

        watchdog = asyncio.create_task(_idle_watchdog())
        try:
            done, pending = await asyncio.wait(
                {relay, watchdog}, return_when=asyncio.FIRST_COMPLETED
            )
            for t in pending:
                t.cancel()
                with suppress(BaseException):
                    await t
        finally:
            if not watchdog.done():
                watchdog.cancel()
    except Exception as exc:
        logging.warning("ssh-ws handler error from %s: %s", peer, exc)
    finally:
        if ssh_writer is not None:
            await _close_writer(ssh_writer)
        await _close_writer(client_writer)
        _active_total -= 1
        if ip:
            n = _active_per_ip.get(ip, 0) - 1
            if n <= 0:
                _active_per_ip.pop(ip, None)
            else:
                _active_per_ip[ip] = n

async def main() -> None:
    server = await asyncio.start_server(handle, LISTEN_HOST, LISTEN_PORT, reuse_address=True, backlog=8192, limit=4 * 1024 * 1024)
    sockets = ", ".join(str(s.getsockname()) for s in (server.sockets or []))
    logging.info("SSH-WS (optimized) listening on %s -> %s:%d", sockets, SSH_HOST, SSH_PORT)
    async with server:
        await server.serve_forever()

if __name__ == "__main__":
    asyncio.run(main())
