"""Network capability benchmarking + reachability probing for a node.

Two jobs, both panel-triggered over signed RPC:

  1. `speedtest()` — measures what the box can actually push. Downstream and
     upstream are measured against Cloudflare's keyless speed endpoints
     (`speed.cloudflare.com/__down|__up`), which every VPS can reach and which
     require no API key or account. The NIC's advertised link speed is read
     from sysfs as an upper bound. From the measured throughput we derive the
     node's serving capacity: how much traffic it can carry per month at a
     sustainable duty cycle, and roughly how many concurrent VPN users that is.

  2. `probe()` — ICMP latency / jitter / packet-loss from THIS node to a set of
     targets (the panel, popular anycast resolvers, or any host the operator
     types in). This is the number that tells an operator whether a node is a
     good node: 12 ms with 0% loss is healthy, 180 ms with 4% loss is not.

Everything degrades gracefully: no `ping` binary, no egress, or a blocked
endpoint returns `ok: false` with a reason instead of raising.
"""
from __future__ import annotations

import concurrent.futures
import os
import threading
import re
import socket
import subprocess
import time
import urllib.request

from typing import Any

DOWN_URL = "https://speed.cloudflare.com/__down?bytes={n}"
UP_URL = "https://speed.cloudflare.com/__up"
UA = {"User-Agent": "autoscript-node/netbench"}

# Duty cycle used to turn peak throughput into a sane monthly capacity figure.
# A link never runs flat out for 30 days; 25% sustained is the industry rule of
# thumb for transit planning and is what we quote to the operator.
DUTY_CYCLE = 0.25
# Bandwidth a single active VPN user realistically consumes while streaming.
PER_USER_MBPS = 4.0


def _nic_link_mbps() -> tuple[str, int]:
    """Advertised link speed of the default-route interface, from sysfs."""
    iface = ""
    try:
        with open("/proc/net/route", "r", encoding="utf-8") as fh:
            for line in fh.readlines()[1:]:
                parts = line.split()
                if len(parts) > 2 and parts[1] == "00000000":
                    iface = parts[0]
                    break
    except Exception:  # noqa: BLE001
        pass
    if not iface:
        return "", 0
    try:
        with open(f"/sys/class/net/{iface}/speed", "r", encoding="utf-8") as fh:
            return iface, max(0, int(fh.read().strip()))
    except Exception:  # noqa: BLE001
        return iface, 0


def _download(bytes_n: int, timeout: int) -> tuple[int, float]:
    """Download `bytes_n` from Cloudflare and time ONLY the transfer.

    The clock starts at the first received byte, not before `urlopen`: DNS +
    TCP + TLS + TTFB to an anycast POP is easily 150-300 ms, and counting it as
    transfer time made every short sample read far below the node's real line
    rate. That is what made benchmarks look "fake" — 8 s of honest transfer
    plus a handshake is fine, a 0.3 s sample plus a handshake is nonsense.
    """
    req = urllib.request.Request(DOWN_URL.format(n=bytes_n), headers=UA)
    got = 0
    t0 = 0.0
    with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310
        start = time.perf_counter()
        while True:
            chunk = res.read(262144)
            if not chunk:
                break
            if not got:
                t0 = time.perf_counter()      # first byte in hand
            got += len(chunk)
            if time.perf_counter() - start > timeout:
                break
    if not got:
        return 0, 0.0
    return got, max(1e-6, time.perf_counter() - t0)


def _upload(bytes_n: int, timeout: int, deadline: float | None = None) -> tuple[int, float]:
    """Stream up to `bytes_n` and STOP at the deadline.

    The old implementation handed a single fat bytes payload to urlopen. Its
    `timeout` is per socket operation, not a total, so a 20 MB upload on a slow
    uplink kept the request open for minutes: the node blew right past its
    30 s wall clock and the panel reported "benchmark failed — timeout after
    46000ms" for a perfectly healthy box. We now send in chunks, watch the
    clock ourselves, and report exactly how many bytes actually went out.
    """
    import http.client
    from urllib.parse import urlsplit

    if deadline is None:
        deadline = time.perf_counter() + timeout
    parts = urlsplit(UP_URL)
    chunk = b"\0" * 262144
    conn = http.client.HTTPSConnection(parts.hostname, parts.port or 443, timeout=min(10, max(3, timeout)))
    sent = 0
    t0 = time.perf_counter()
    try:
        conn.putrequest("POST", parts.path + (f"?{parts.query}" if parts.query else ""))
        conn.putheader("Host", parts.hostname or "")
        conn.putheader("User-Agent", UA["User-Agent"])
        conn.putheader("Content-Type", "application/octet-stream")
        conn.putheader("Transfer-Encoding", "chunked")
        conn.endheaders()
        sock = conn.sock
        if sock is not None:
            sock.settimeout(min(10, max(3, timeout)))
        t0 = time.perf_counter()
        while sent < bytes_n:
            if time.perf_counter() >= deadline:
                break
            piece = chunk[: min(len(chunk), bytes_n - sent)]
            conn.send(b"%x\r\n" % len(piece) + piece + b"\r\n")
            sent += len(piece)
        elapsed = max(1e-6, time.perf_counter() - t0)
        conn.send(b"0\r\n\r\n")
        try:
            conn.getresponse().read(1024)
        except Exception:  # noqa: BLE001 — the transfer is what we measured
            pass
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass
    if sent <= 0:
        raise OSError("upload produced no bytes")
    return sent, elapsed



# Real HTTPS files that answer without an API key. Cloudflare is tried first
# (see `_download`); when a provider blocks or null-routes it we walk this list
# instead of reporting "benchmark failed" for a perfectly healthy node.
# 100 MB files, capped at read time by the caller's budget: a 10 MB file on a
# gigabit node finishes in ~0.1 s, which is far too short a sample to measure
# anything and reads back as an absurdly low or wildly noisy number.
FALLBACK_URLS = (
    "https://proof.ovh.net/files/100Mb.dat",
    "https://ash-speed.hetzner.com/100MB.bin",
    "https://fsn1-speed.hetzner.com/100MB.bin",
    "https://nbg1-speed.hetzner.com/100MB.bin",
    "https://hel1-speed.hetzner.com/100MB.bin",
)
# A sample smaller than this cannot produce a trustworthy Mbps figure.
MIN_SAMPLE_BYTES = 4_000_000
MIN_SAMPLE_SEC = 0.75


def _download_one(url: str, cap_bytes: int, timeout: int) -> tuple[int, float]:
    """Same first-byte timing rule as `_download` (see the note there)."""
    req = urllib.request.Request(url, headers=UA)
    got = 0
    t0 = 0.0
    with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310
        start = time.perf_counter()
        while got < cap_bytes:
            chunk = res.read(min(262144, cap_bytes - got))
            if not chunk:
                break
            if not got:
                t0 = time.perf_counter()
            got += len(chunk)
            if time.perf_counter() - start > timeout:
                break
    if not got:
        return 0, 0.0
    return got, max(1e-6, time.perf_counter() - t0)


def _download_fallback(timeout: int, deadline: float) -> tuple[int, float, str]:
    """Try each mirror in turn, never spending more than the caller's budget.

    Returns (bytes, seconds, errors). A node that can reach *any* of these is
    benchmarkable, which is what stops "everything except ping fails" on
    providers that block Cloudflare's speed endpoints.
    """
    errors: list[str] = []
    for url in FALLBACK_URLS:
        left = deadline - time.perf_counter()
        if left <= 2:
            break
        try:
            got, secs = _download_one(url, 100_000_000, int(min(timeout, left)))
            if got > 0:
                return got, secs, ""
            errors.append(f"{url}: empty")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{url.split('/')[2]}: {e}")
    return 0, 0.0, "; ".join(errors) or "no mirror reachable"



def _mbps(byte_count: int, seconds: float) -> float:
    return round((byte_count * 8) / seconds / 1_000_000, 2)



# The panel proxies this RPC through an edge that gives up long before the
# node does (a request that stays open ~100 s is killed upstream, and the
# operator just sees "benchmark failed"). So the node owns a hard wall clock
# and always answers *something* well inside that window: a partial result
# with a reason beats a dead connection.
# 30 s (was 55 s): a 55 s node budget meant the panel held one HTTP request
# open for ~60-95 s. Any proxy in front of the panel (nginx default
# proxy_read_timeout 60 s, Cloudflare ~100 s) cut that connection first, so the
# browser got NO response at all instead of a result. 30 s keeps the whole
# round-trip under every common proxy cap.
TOTAL_BUDGET_SEC = float(os.environ.get("NETBENCH_BUDGET_SEC", "30"))
_NETBENCH_LOCK = threading.Lock()
_LAST_SPEEDTEST_AT = 0.0


def _throttle_settings() -> tuple[bool, int, int]:
    """Read the opt-in transfer/rate throttle without changing default behavior."""
    enabled = os.environ.get("NETBENCH_THROTTLE", "0").strip().lower() in {"1", "true", "yes", "on"}
    cap = max(1_000_000, int(os.environ.get("NETBENCH_MAX_BYTES", "5000000")))
    interval = max(0, int(os.environ.get("NETBENCH_MIN_INTERVAL_SEC", "900")))
    return enabled, cap, interval


def speedtest(bytes_n: int = 50_000_000, timeout: int = 30) -> dict[str, Any]:
    """Measure real throughput and translate it into serving capacity."""
    global _LAST_SPEEDTEST_AT
    throttled, cap, interval = _throttle_settings()
    now = time.monotonic()
    if throttled:
        with _NETBENCH_LOCK:
            elapsed = now - _LAST_SPEEDTEST_AT
            if _LAST_SPEEDTEST_AT and elapsed < interval:
                return {"ok": False, "downMbps": 0.0, "upMbps": 0.0, "measuredAt": int(time.time() * 1000), "error": f"netbench throttled; retry in {int(interval - elapsed)}s"}
            _LAST_SPEEDTEST_AT = now
        bytes_n = min(bytes_n, cap)
    bytes_n = max(1_000_000, min(200_000_000, int(bytes_n)))
    iface, link_mbps = _nic_link_mbps()
    out: dict[str, Any] = {
        "ok": False,
        "iface": iface,
        "linkMbps": link_mbps,
        "downMbps": 0.0,
        "upMbps": 0.0,
        "measuredAt": int(time.time() * 1000),
        "error": "",
    }
    started = time.perf_counter()
    deadline = started + TOTAL_BUDGET_SEC
    # Split the wall clock: download gets the bigger half (it is the number
    # operators care about), upload whatever is left.
    down_budget = int(max(5, min(timeout, TOTAL_BUDGET_SEC * 0.45)))
    try:
        got, secs = _download(bytes_n, down_budget)
        if got <= 0:
            raise OSError("empty response")
        out["downMbps"] = _mbps(got, secs)
        out["downBytes"] = got
        out["downSeconds"] = round(secs, 3)
    except Exception as e:  # noqa: BLE001
        first = f"cloudflare: {e}"
        got, secs, ferr = _download_fallback(
            int(max(5, min(timeout, deadline - time.perf_counter() - 8))), deadline - 8)
        if got > 0:
            out["downMbps"] = _mbps(got, secs)
            out["downBytes"] = got
            out["downSeconds"] = round(secs, 3)
        else:
            out["error"] = f"download: {first}; {ferr}"
    up_budget = int(deadline - time.perf_counter())
    if up_budget >= 5:
        try:
            # Upload is smaller — most VPS uplinks are slower and we do not want
            # to burn the node's egress allowance on a benchmark.
            sent, secs = _upload(
                min(bytes_n, 20_000_000),
                min(timeout, up_budget),
                deadline=deadline - 1,
            )

            out["upMbps"] = _mbps(sent, secs)
            out["upBytes"] = sent
            out["upSeconds"] = round(secs, 3)
        except Exception as e:  # noqa: BLE001
            out["error"] = (out["error"] + "; " if out["error"] else "") + f"upload: {e}"
    else:
        out["error"] = (out["error"] + "; " if out["error"] else "") + "upload: skipped (time budget)"
    out["elapsedSec"] = round(time.perf_counter() - started, 2)


    # Sample quality: a Mbps figure derived from a tiny/short transfer is not
    # a measurement, it is noise. Flag it so the panel can say "low confidence"
    # instead of quoting a made-up capacity.
    dbytes = int(out.get("downBytes") or 0)
    dsecs = float(out.get("downSeconds") or 0.0)
    out["sampleOk"] = dbytes >= MIN_SAMPLE_BYTES and dsecs >= MIN_SAMPLE_SEC
    if dbytes and not out["sampleOk"]:
        out["error"] = (out["error"] + "; " if out["error"] else "") + (
            f"low-confidence sample ({dbytes / 1e6:.1f} MB in {dsecs:.2f}s)"
        )

    usable = min(out["downMbps"], out["upMbps"]) if out["upMbps"] else out["downMbps"]
    if link_mbps:
        usable = min(usable, float(link_mbps))
    if usable > 0:
        # Sustained bytes/month at DUTY_CYCLE of the measured throughput.
        month_bytes = usable * 1_000_000 / 8 * 86400 * 30 * DUTY_CYCLE
        out["capacity"] = {
            "usableMbps": round(usable, 2),
            "dutyCycle": DUTY_CYCLE,
            "monthlyBytes": int(month_bytes),
            "monthlyTiB": round(month_bytes / (1024 ** 4), 2),
            "concurrentUsers": int(usable // PER_USER_MBPS),
            "perUserMbps": PER_USER_MBPS,
        }
        out["ok"] = True
    return out


_LOSS_RE = re.compile(r"(\d+(?:\.\d+)?)% packet loss")
_RTT_RE = re.compile(r"=\s*([\d.]+)/([\d.]+)/([\d.]+)/([\d.]+)\s*ms")


def _ping(host: str, count: int, timeout_s: int) -> dict[str, Any]:
    res: dict[str, Any] = {
        "target": host, "ok": False, "lossPct": 100.0,
        "minMs": 0.0, "avgMs": 0.0, "maxMs": 0.0, "jitterMs": 0.0, "error": "",
    }
    # `-w` gives ping its own deadline, so it can never outlive the RPC budget
    # and leave the panel staring at a dead socket.
    base = ["ping", "-n", "-c", str(count), "-W", "2", "-w", str(max(2, int(timeout_s) - 1))]
    text = ""
    # Sub-second intervals need CAP_NET_RAW; unprivileged containers reject
    # them with "cannot flood", which used to be reported as a failed probe.
    for interval in ("0.25", "1"):
        try:
            proc = subprocess.run(
                base + ["-i", interval, host],
                capture_output=True, text=True, timeout=timeout_s + 3,
            )
            text = (proc.stdout or "") + (proc.stderr or "")
        except FileNotFoundError:
            res["error"] = "ping binary not installed"
            return res
        except Exception as e:  # noqa: BLE001
            res["error"] = str(e)
            return res
        if "cannot flood" not in text and "Operation not permitted" not in text:
            break


    loss = _LOSS_RE.search(text)
    if loss:
        res["lossPct"] = float(loss.group(1))
    rtt = _RTT_RE.search(text)
    if rtt:
        res["minMs"] = float(rtt.group(1))
        res["avgMs"] = float(rtt.group(2))
        res["maxMs"] = float(rtt.group(3))
        res["jitterMs"] = float(rtt.group(4))
        res["ok"] = res["lossPct"] < 100.0
    elif not res["error"]:
        res["error"] = "no reply"
    return res


def _tcp_rtt(host: str, port: int, attempts: int = 3, timeout_s: float = 3.0) -> dict[str, Any]:
    """Fallback for hosts/containers where ICMP is filtered."""
    samples: list[float] = []
    fails = 0
    for _ in range(attempts):
        t0 = time.perf_counter()
        try:
            with socket.create_connection((host, port), timeout=timeout_s):
                samples.append((time.perf_counter() - t0) * 1000)
        except Exception:  # noqa: BLE001
            fails += 1
    if not samples:
        return {"target": f"{host}:{port}", "ok": False, "lossPct": 100.0,
                "minMs": 0.0, "avgMs": 0.0, "maxMs": 0.0, "jitterMs": 0.0,
                "error": "tcp connect failed", "mode": "tcp"}
    avg = sum(samples) / len(samples)
    return {
        "target": f"{host}:{port}", "ok": True,
        "lossPct": round(fails / attempts * 100, 1),
        "minMs": round(min(samples), 2), "avgMs": round(avg, 2), "maxMs": round(max(samples), 2),
        "jitterMs": round(max(samples) - min(samples), 2),
        "error": "", "mode": "tcp",
    }


DEFAULT_TARGETS = ["1.1.1.1", "8.8.8.8", "google.com"]


def probe(targets: list[str] | None = None, count: int = 8) -> dict[str, Any]:
    """Latency / jitter / packet-loss from this node to each target.

    Targets are measured in parallel: eight sequential pings took longer than
    the panel's proxy would wait, so a perfectly reachable node reported a
    failed probe. Every target now shares one short wall clock.
    """
    hosts = [str(t).strip() for t in (targets or DEFAULT_TARGETS) if str(t).strip()][:8]
    count = max(3, min(30, int(count)))
    budget = int(min(25, max(8, count * 1.2 + 6)))

    def one(h: str) -> dict[str, Any]:
        host, _, port = h.partition(":")
        try:
            r = _ping(host, count, timeout_s=budget)
            if not r["ok"]:
                r = _tcp_rtt(host, int(port) if port.isdigit() else 443)
            return r
        except Exception as e:  # noqa: BLE001 — one bad target must not fail the probe
            return {"target": h, "ok": False, "lossPct": 100.0, "minMs": 0.0,
                    "avgMs": 0.0, "maxMs": 0.0, "jitterMs": 0.0, "error": str(e)}

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(hosts))) as pool:
        results = list(pool.map(one, hosts)) if hosts else []


    live = [r for r in results if r["ok"]]
    avg = round(sum(r["avgMs"] for r in live) / len(live), 2) if live else 0.0
    loss = round(sum(r["lossPct"] for r in results) / len(results), 2) if results else 100.0
    jitter = round(sum(r["jitterMs"] for r in live) / len(live), 2) if live else 0.0
    return {
        "ok": bool(live),
        "results": results,
        "avgMs": avg,
        "lossPct": loss,
        "jitterMs": jitter,
        "measuredAt": int(time.time() * 1000),
    }


# ─── self-benchmark reported in the heartbeat ──────────────────────────────
# The panel never runs the benchmark on the node. The NODE measures itself
# and ships the result in its heartbeat:
#
#   * never during install — only once the install is complete and the
#     services have had SELF_SETTLE_SEC to settle;
#   * downloads from several public servers, SELF_PER_SERVER_SEC each, then a
#     short upload, all inside a SELF_TOTAL_SEC (~2 min) wall clock;
#   * the panel's "Run benchmark" button only sets `benchRequest` in the
#     heartbeat reply; the node sees a new request id and runs the same test.
#
# While waiting/running the heartbeat carries state "pending"/"running" so the
# panel can show "Benchmark pending" until real numbers arrive.
SELF_SERVERS = (
    ("cloudflare", "https://speed.cloudflare.com/__down?bytes=500000000"),
    ("ovh", "https://proof.ovh.net/files/1Gb.dat"),
    ("hetzner-fsn1", "https://fsn1-speed.hetzner.com/1GB.bin"),
    ("hetzner-nbg1", "https://nbg1-speed.hetzner.com/1GB.bin"),
    ("hetzner-hel1", "https://hel1-speed.hetzner.com/1GB.bin"),
    ("hetzner-ash", "https://ash-speed.hetzner.com/1GB.bin"),
)
SELF_PER_SERVER_SEC = 20
SELF_TOTAL_SEC = 120
SELF_UPLOAD_SEC = 15
SELF_SETTLE_SEC = int(os.environ.get("NETBENCH_SETTLE_SEC", "60"))
SELF_RETRY_SEC = 300
SELF_REFRESH_SEC = 86_400

_SELF: dict[str, Any] = {
    "res": None, "running": False, "at": 0.0, "tries": 0,
    "installedAt": 0.0, "reqId": "", "doneReqId": "", "startedAt": 0,
}
_SELF_LOCK = threading.Lock()


def self_speedtest() -> dict[str, Any]:
    """Download from each server for up to 20 s, then upload; ~2 min total."""
    iface, link_mbps = _nic_link_mbps()
    started = time.perf_counter()
    deadline = started + SELF_TOTAL_SEC
    servers: list[dict[str, Any]] = []
    errors: list[str] = []
    for name, url in SELF_SERVERS:
        left = deadline - time.perf_counter() - SELF_UPLOAD_SEC
        if left < 5:
            break
        budget = int(min(SELF_PER_SERVER_SEC, left))
        try:
            got, secs = _download_one(url, 2_000_000_000, budget)
            if got <= 0:
                raise OSError("empty response")
            mbps = _mbps(got, secs)
            servers.append({"name": name, "ok": True, "downMbps": mbps,
                            "bytes": got, "seconds": round(secs, 2)})
        except Exception as e:  # noqa: BLE001
            msg = str(e)[:120]
            servers.append({"name": name, "ok": False, "downMbps": 0.0, "error": msg})
            errors.append(f"{name}: {msg}")
    good = [s for s in servers if s["ok"] and s.get("bytes", 0) >= MIN_SAMPLE_BYTES]
    if not good:
        good = [s for s in servers if s["ok"]]
    down = max((s["downMbps"] for s in good), default=0.0)
    up = 0.0
    up_left = int(deadline - time.perf_counter())
    if up_left >= 5:
        try:
            sent, secs = _upload(200_000_000, min(SELF_UPLOAD_SEC, up_left),
                                 deadline=time.perf_counter() + min(SELF_UPLOAD_SEC, up_left))
            up = _mbps(sent, secs)
        except Exception as e:  # noqa: BLE001
            errors.append(f"upload: {str(e)[:120]}")
    out: dict[str, Any] = {
        "ok": down > 0 or up > 0,
        "iface": iface,
        "linkMbps": link_mbps,
        "downMbps": down,
        "upMbps": up,
        "measuredAt": int(time.time() * 1000),
        "elapsedSec": round(time.perf_counter() - started, 1),
        "servers": servers,
        "error": "" if down > 0 else ("; ".join(errors) or "no server reachable"),
    }
    usable = min(down, up) if up else down
    if link_mbps:
        usable = min(usable, float(link_mbps))
    if usable > 0:
        month_bytes = usable * 1_000_000 / 8 * 86400 * 30 * DUTY_CYCLE
        out["capacity"] = {
            "usableMbps": round(usable, 2),
            "dutyCycle": DUTY_CYCLE,
            "monthlyBytes": int(month_bytes),
            "monthlyTiB": round(month_bytes / (1024 ** 4), 2),
            "concurrentUsers": int(usable // PER_USER_MBPS),
            "perUserMbps": PER_USER_MBPS,
        }
    return out


def _self_run(req_id: str) -> None:
    try:
        res = self_speedtest()
    except Exception as e:  # noqa: BLE001
        res = {"ok": False, "downMbps": 0.0, "upMbps": 0.0,
               "measuredAt": int(time.time() * 1000), "error": str(e)[:200]}
    res["reqId"] = req_id
    with _SELF_LOCK:
        _SELF["res"] = res
        _SELF["running"] = False
        _SELF["at"] = time.monotonic()
        if req_id:
            _SELF["doneReqId"] = req_id


def request(req_id: str) -> None:
    """Panel asked for a fresh run (via the heartbeat reply)."""
    rid = str(req_id or "")[:64]
    if not rid:
        return
    with _SELF_LOCK:
        if rid != _SELF["doneReqId"]:
            _SELF["reqId"] = rid


def self_report(installed: bool) -> dict[str, Any] | None:
    """Self-benchmark for the heartbeat; starts a run when due."""
    now = time.monotonic()
    with _SELF_LOCK:
        if not installed:
            # Never benchmark while the installer is still running.
            _SELF["installedAt"] = 0.0
            return {"state": "pending", "ok": False, "downMbps": 0.0, "upMbps": 0.0,
                    "measuredAt": 0, "error": ""}
        if not _SELF["installedAt"]:
            _SELF["installedAt"] = now
        res = _SELF["res"]
        req = _SELF["reqId"]
        due = False
        if not _SELF["running"]:
            if req and req != _SELF["doneReqId"]:
                due = True                      # operator pressed "Run benchmark"
            elif now - _SELF["installedAt"] < SELF_SETTLE_SEC:
                due = False                     # let fresh services settle first
            elif res is None:
                due = _SELF["tries"] == 0
            elif not res.get("ok") and _SELF["tries"] < 6 and now - _SELF["at"] > SELF_RETRY_SEC:
                due = True
            elif res.get("ok") and now - _SELF["at"] > SELF_REFRESH_SEC:
                due = True
        if due:
            _SELF["running"] = True
            _SELF["tries"] = int(_SELF["tries"]) + 1
            _SELF["startedAt"] = int(time.time() * 1000)
            threading.Thread(target=_self_run, args=(req if req != _SELF["doneReqId"] else "",),
                             name="netbench-self", daemon=True).start()
        keys = ("ok", "iface", "linkMbps", "downMbps", "upMbps", "measuredAt",
                "error", "capacity", "servers", "reqId", "elapsedSec")
        out: dict[str, Any] = {k: res.get(k) for k in keys if k in res} if res else {
            "ok": False, "downMbps": 0.0, "upMbps": 0.0, "measuredAt": 0, "error": ""}
        if _SELF["running"]:
            out["state"] = "running"
            out["startedAt"] = _SELF["startedAt"]
            out["pendingReqId"] = _SELF["reqId"]
        elif res is None:
            out["state"] = "pending"
        else:
            out["state"] = "done"
        return out
