"""Client-path audit.

The panel generates every client profile from a fixed path table
(src/lib/connection-profiles.ts) and this node is supposed to serve an nginx
location for each one. When the rendered config on the box drifts from the
template - stale after a domain/CDN change, an old rendering that predates an
xHTTP mode, an upstream inbound that never came up - the panel keeps handing
out profiles for a path that answers with an nginx/CDN HTML error page. The
client then fails with "unexpected response version. Expecting 0 but actually
111" and nothing on the panel side knows.

This module runs the same audit the shell script does (scripts/
verify-xhttp-paths.sh), in-process, so the panel can poll it per node.
"""
from __future__ import annotations

import re
import socket
import subprocess
import urllib.error
import urllib.request

# path -> (transport, xhttp mode, protocol). Keep in sync with
# src/lib/connection-profiles.ts and backend/nginx/panel.conf.tpl.
PATH_TABLE: list[tuple[str, str, str, str]] = [
    ("/assets", "ws", "", "vmess"),
    ("/stream", "ws", "", "vless"),
    ("/media", "ws", "", "trojan"),
    ("/live", "httpupgrade", "", "vmess"),
    ("/events", "httpupgrade", "", "vless"),
    ("/channel", "httpupgrade", "", "trojan"),
    ("/upload", "xhttp", "stream-up", "vmess"),
    ("/download", "xhttp", "stream-up", "vless"),
    ("/content", "xhttp", "stream-up", "trojan"),
    ("/video", "xhttp", "stream-one", "vmess"),
    ("/playback", "xhttp", "stream-one", "vless"),
    ("/manifest", "xhttp", "stream-one", "trojan"),
    ("/telemetry", "xhttp", "packet-up", "vmess"),
    ("/metrics", "xhttp", "packet-up", "vless"),
    ("/collect", "xhttp", "packet-up", "trojan"),
    ("/edge", "xhttp", "auto", "vmess"),
    ("/gateway", "xhttp", "auto", "vless"),
    ("/relay", "xhttp", "auto", "trojan"),
]

_HTML_ERROR = re.compile(rb"<html|nginx/|cloudflare|error code", re.I)


def _dump_config() -> str:
    try:
        r = subprocess.run(["nginx", "-T"], capture_output=True, text=True, timeout=20)
        return r.stdout or ""
    except Exception:
        return ""


def _server_names(conf: str) -> list[str]:
    names: list[str] = []
    for line in conf.splitlines():
        s = line.strip()
        if not s.startswith("server_name"):
            continue
        for tok in s.rstrip(";").split()[1:]:
            if tok and tok != "_" and not tok.startswith("*"):
                names.append(tok)
    seen: list[str] = []
    for n in names:
        if n not in seen:
            seen.append(n)
    return seen


def _upstream_ports(conf: str) -> dict[str, int]:
    """Map upstream name -> port.

    Upstream blocks are usually rendered on ONE line
    (``upstream xray_vmess_xh { server 127.0.0.1:10011; keepalive 128; }``),
    so the port must be read from the same line as the ``upstream`` keyword
    as well as from following lines.
    """
    ports: dict[str, int] = {}
    name = ""
    srv = re.compile(r"server\s+[^;]*?:(\d+)")
    for line in conf.splitlines():
        s = line.strip()
        m = re.match(r"upstream\s+(\S+)", s)
        if m:
            name = m.group(1)
            sm = srv.search(s)
            if sm:
                ports[name] = int(sm.group(1))
                name = ""
            continue
        if name:
            sm = srv.search(s)
            if sm:
                ports[name] = int(sm.group(1))
                name = ""
            elif s.startswith("}"):
                name = ""
    return ports



def _location_target(conf: str, path: str) -> str | None:
    """Return the proxy_pass target of the location for `path`, or None."""
    pattern = re.compile(r"location\s+(=|\^~)\s+" + re.escape(path) + r"(\s|\{)")
    lines = conf.splitlines()
    for i, line in enumerate(lines):
        if pattern.search(line):
            for j in range(i, min(i + 8, len(lines))):
                m = re.search(r"proxy_pass\s+http://([^;\s]+)", lines[j])
                if m:
                    return m.group(1)
            return ""
    return None


def _listening(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            return True
    except Exception:
        return False


def _probe(path: str, host: str) -> tuple[str, str]:
    req = urllib.request.Request(f"http://127.0.0.1{path}", headers={"Host": host})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            body = resp.read(400)
    except urllib.error.HTTPError as e:
        try:
            body = e.read(400)
        except Exception:
            body = b""
    except Exception as e:
        return "unreachable", f"no HTTP response on :80 for Host {host} ({e})"
    if _HTML_ERROR.search(body or b""):
        return "fallthrough", "served an HTML error page (falls through to the default location / CDN)"
    return "ok", ""


def audit(host: str = "") -> dict:
    """Check every defined client path against this box's live nginx."""
    conf = _dump_config()
    if not conf:
        return {"ok": True, "skipped": "nginx -T unavailable", "host": host, "paths": []}

    hosts = _server_names(conf)
    use_host = (host or (hosts[0] if hosts else "localhost")).strip()
    ports = _upstream_ports(conf)

    results = []
    failed = 0
    for path, transport, mode, proto in PATH_TABLE:
        status, detail = "ok", ""
        target = _location_target(conf, path)
        if target is None:
            status, detail = "missing", f"no nginx location for {path} (stale rendered config)"
        else:
            port = 0
            if target.startswith("127.0.0.1:"):
                port = int(target.rsplit(":", 1)[1])
            else:
                port = ports.get(target, 0)
            if not port:
                status, detail = "unmapped", "location exists but no resolvable upstream"
            elif not _listening(port):
                status, detail = "down", f"upstream 127.0.0.1:{port} is not listening (xray inbound missing?)"
            else:
                status, detail = _probe(path, use_host)
        if status != "ok":
            failed += 1
        results.append({
            "path": path, "transport": transport, "mode": mode,
            "protocol": proto, "status": status, "detail": detail,
        })

    return {
        "ok": failed == 0,
        "host": use_host,
        "hosts": hosts,
        "failed": failed,
        "total": len(PATH_TABLE),
        "paths": results,
    }
