"""Usage must survive a server reinstall and a panel restart.

Runs the real panel app against a throwaway database and drives it with
signed node heartbeats, for a remote node and for the panel's own node."""
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

AGENT = Path(__file__).resolve().parents[1] / "agent"
pytest.importorskip("fastapi")
pytest.importorskip("httpx")

SCRIPT = textwrap.dedent('''
    import os, sys, json, time, hmac, hashlib
    sys.path.insert(0, os.environ["AGENT_DIR"])
    import main
    from fastapi.testclient import TestClient
    main.init_db()
    c = TestClient(main.app)
    H = {"x-internal-token": "itok-1234567890abcdef"}
    MB = 1024 ** 2
    node, phase = sys.argv[1], sys.argv[2]
    def post(path, body):
        raw = json.dumps(body); ts = str(int(time.time()))
        sig = hmac.new(b"fleetsecret-abc", f"{ts}.{raw}".encode(), hashlib.sha256).hexdigest()
        r = c.post(path, content=raw, headers={"x-timestamp": ts, "x-signature": sig,
                                                "content-type": "application/json"})
        assert r.status_code == 200, r.text
    state = os.environ["PANEL_STATE_DIR"]
    if phase == "1":
        aid = c.post("/accounts", headers=H, json={"protocol": "vless", "username": "hiba",
                                                   "durationDays": 30}).json()["id"]
        open(f"{state}/aid", "w").write(aid)
    aid = open(f"{state}/aid").read()
    def beat(cum_mb):
        cum = cum_mb * MB
        post("/public/node-heartbeat", {
            "nodeId": node, "version": "2.40.1", "installed": False, "vpnSessions": 1,
            "onlineUsers": [aid], "userDelta": {aid: 1},
            "userTotalsByProto": {aid: {"xray": cum, "ssh": 0, "zivpn": 0}},
            "userTotalsDirectional": {aid: {"down": cum * 0.8, "up": cum * 0.2}},
            "sessions": [{"user": "hiba", "accountId": aid, "ip": "1.2.3.4", "service": "xray"}],
            "userIps": {aid: ["1.2.3.4"]}})
        main._traffic_tick(3.0)
    for v in json.loads(sys.argv[3]):
        beat(v)
    a = c.get("/accounts", headers=H).json()[0]
    feed = c.get("/public/node-heartbeat", headers=H).json()
    print(json.dumps({"used": a["usedBytes"] // MB, "online": a["online"],
                      "ledger": int(feed["userTotals"][node][aid]) // MB,
                      "installed": feed["beats"][node].get("installed"),
                      "series": aid in feed["userSeries"]}))
''')


def _run(tmp_path, node, phase, beats):
    env = dict(os.environ, AGENT_DIR=str(AGENT), DB_PATH=str(tmp_path / "db.sqlite"),
               PANEL_STATE_DIR=str(tmp_path), UPLOAD_DIR=str(tmp_path / "up"),
               INSTALL_ROOT=str(tmp_path), BOT_INTERNAL_TOKEN="itok-1234567890abcdef",
               NODE_SHARED_SECRET="fleetsecret-abc", JWT_SECRET="j" * 32)
    (tmp_path / "up").mkdir(exist_ok=True)
    script = tmp_path / "drive.py"
    script.write_text(SCRIPT)
    out = subprocess.run([sys.executable, str(script), node, phase, json.dumps(beats)],
                         env=env, cwd=str(tmp_path), capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize("node", ["sg-01", "local-01"])
def test_node_reinstall_keeps_old_usage_and_counts_new(tmp_path, node):
    # 100 MB baseline beat, then 300 MB used; the reinstall wipes the node's
    # counters to 0, then 150 MB more is used.
    r = _run(tmp_path, node, "1", [100, 200, 300, 400, 0, 50, 150])
    assert r["used"] == 450
    assert r["ledger"] == 450
    assert r["online"] == 1
    assert r["series"] is True


@pytest.mark.parametrize("node", ["sg-01", "local-01"])
def test_panel_restart_keeps_usage(tmp_path, node):
    assert _run(tmp_path, node, "1", [100, 200, 300])["used"] == 200
    # Traffic moved while the panel was down is counted on the first beat back.
    assert _run(tmp_path, node, "2", [500, 600])["used"] == 500


def test_panel_own_node_reports_installed(tmp_path):
    # The panel box's agent has no node-installer marker; it must not read
    # as "installing" / offline on the dashboard.
    assert _run(tmp_path, "local-01", "1", [100])["installed"] is True
