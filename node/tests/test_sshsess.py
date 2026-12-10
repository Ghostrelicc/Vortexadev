"""SSH usage accounting: sockets -> panel usernames, IPs and byte deltas."""
import pathlib
import sys
import builtins

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.services import sshsess  # noqa: E402

_REAL_OWNER = sshsess._sshd_pid_owner
_REAL_LISTEN_PORTS = sshsess._listen_ports
_REAL_LOGIN_MAP = sshsess._login_to_panel

SS_OUT = """ESTAB 0 0 10.0.0.5:22 1.2.3.4:51820 users:(("sshd",pid=101,fd=5))
\t cubic wscale:7,7 bytes_acked:5000 bytes_received:1200 segs_out:10
ESTAB 0 0 10.0.0.5:22 5.6.7.8:44001 users:(("sshd",pid=102,fd=5))
\t cubic wscale:7,7 bytes_acked:70 bytes_received:30 segs_out:2
ESTAB 0 0 10.0.0.5:9999 9.9.9.9:1234 users:(("other",pid=999,fd=5))
\t cubic bytes_acked:1 bytes_received:1
"""


def _patch(monkey_owner, monkey_ss, monkey_map):
    sshsess._sshd_pid_owner = monkey_owner
    sshsess._listen_ports = monkey_ss
    sshsess._login_to_panel = monkey_map
    # sample() memoizes its scan for SAMPLE_TTL seconds; without dropping it a
    # later test reads the previous test's rows instead of its own fixture.
    sshsess._sample_cache.clear()



def test_sample_maps_logins_to_panel_users_with_bytes_and_ips():
    class R:
        stdout = SS_OUT

    _patch(
        lambda: {"101": "grvpn-alice", "102": "grvpn-bob", "999": "root"},
        lambda: {"22"},
        lambda: {"grvpn-alice": "alice", "grvpn-bob": "bob"},
    )
    import subprocess

    orig = subprocess.run
    subprocess.run = lambda *a, **k: R()
    try:
        rows = sshsess.sample()
    finally:
        subprocess.run = orig
        _patch(_REAL_OWNER, _REAL_LISTEN_PORTS, _REAL_LOGIN_MAP)

    assert sorted(r["user"] for r in rows) == ["alice", "bob"]
    assert sshsess.totals_by_user(rows) == {"alice": (5000, 1200), "bob": (70, 30)}
    assert sshsess.ips_by_user(rows) == {"alice": ["1.2.3.4"], "bob": ["5.6.7.8"]}
    # The non-sshd socket must never be attributed to a customer.
    assert all(r["ip"] != "9.9.9.9" for r in rows)


def test_sample_falls_back_to_socket_uid_when_sshd_pid_tree_is_unmapped(monkeypatch):
    class R:
        stdout = """ESTAB 0 0 10.0.0.5:22 1.2.3.4:51820 users:((\"sshd\",pid=101,fd=5)) uid:1201 ino:99
\t cubic bytes_acked:104857600 bytes_received:4096
"""

    monkeypatch.setattr(sshsess, "_sshd_pid_owner", lambda: {})
    monkeypatch.setattr(sshsess, "_listen_ports", lambda: {"22"})
    monkeypatch.setattr(sshsess, "_login_to_panel", lambda: {"grvpn-alice": "alice"})
    monkeypatch.setattr(
        sshsess.pwd,
        "getpwnam",
        lambda name: type("P", (), {"pw_uid": 1201})() if name == "grvpn-alice" else (_ for _ in ()).throw(KeyError(name)),
    )
    monkeypatch.setattr(sshsess.subprocess, "run", lambda *args, **kwargs: R())

    rows = sshsess.sample()

    assert rows == [{
        "user": "alice", "login": "grvpn-alice", "peer": "1.2.3.4:51820",
        "local": "10.0.0.5:22", "ip": "1.2.3.4", "port": "22",
        "down": 104857600, "up": 4096, "pids": ["101"],
    }]


def test_registry_round_trip(tmp_path):
    sshsess.STATE_DIR = tmp_path
    sshsess.REGISTRY = tmp_path / "ssh-logins.json"
    sshsess._map.clear()
    sshsess._loaded[0] = True
    sshsess.register({"alice": "grvpn-alice"})
    assert sshsess.login_for("alice") == "grvpn-alice"
    sshsess.forget(["alice"])
    assert "alice" not in sshsess._map


def test_root_privilege_pid_resolves_user_from_process_title(monkeypatch):
    files = {
        "/proc/101/comm": "sshd\n",
        "/proc/101/status": "Name:\tsshd\nUid:\t0\t0\t0\t0\n",
        "/proc/101/stat": "101 (sshd) S 1 0 0 0 0\n",
        "/proc/101/cmdline": b"sshd: grvpn-alice [priv]\0",
    }
    real_open = builtins.open

    def fake_open(path, mode="r", *args, **kwargs):
        value = files.get(str(path))
        if value is None:
            return real_open(path, mode, *args, **kwargs)
        import io
        return io.BytesIO(value) if "b" in mode else io.StringIO(value)

    monkeypatch.setattr(sshsess.os, "listdir", lambda path: ["101"] if path == "/proc" else [])
    monkeypatch.setattr(builtins, "open", fake_open)
    monkeypatch.setattr(sshsess.pwd, "getpwuid", lambda uid: type("P", (), {"pw_name": "root"})())
    monkeypatch.setattr(sshsess.pwd, "getpwnam", lambda name: type("P", (), {"pw_name": name})())

    assert sshsess._sshd_pid_owner() == {"101": "grvpn-alice"}


def test_ws_peer_resolves_real_client_ip(monkeypatch, tmp_path):
    peers = tmp_path / "ssh-ws-peers.json"
    peers.write_text('{"43122":"203.0.113.9"}')
    monkeypatch.setattr(sshsess, "WS_PEERS", peers)
    assert sshsess._ws_peer_ip("127.0.0.1:43122") == "203.0.113.9"
    assert sshsess._ws_peer_ip("198.51.100.4:50000") == "198.51.100.4"


if __name__ == "__main__":
    test_sample_maps_logins_to_panel_users_with_bytes_and_ips()
    print("ok")


def _fresh_usage(tmp):
    sshsess.STATE_DIR = tmp
    sshsess.USAGE = tmp / "ssh-usage.json"
    sshsess._conns.clear()
    sshsess._pending.clear()
    sshsess._usage_loaded[0] = False


def _conn(down, up, peer="1.2.3.4:5000"):
    return [{"user": "alice", "login": "grvpn-alice", "local": "10.0.0.5:22",
             "peer": peer, "ip": peer.split(":")[0], "down": down, "up": up}]


def test_usage_is_exact_across_beats_and_restarts(tmp_path):
    _fresh_usage(tmp_path)
    sshsess.accumulate(_conn(1000, 400))
    assert sshsess.drain() == {"alice": (1000, 400)}
    # same connection keeps growing -> only the increment is billed
    sshsess.accumulate(_conn(2500, 900))
    assert sshsess.drain() == {"alice": (1500, 500)}

    # agent restart: baselines reload from disk, so the live tunnel's lifetime
    # total must NOT be billed again.
    sshsess._conns.clear()
    sshsess._pending.clear()
    sshsess._usage_loaded[0] = False
    sshsess.accumulate(_conn(2500, 900))
    assert sshsess.drain() == {}
    sshsess.accumulate(_conn(3000, 1000))
    assert sshsess.drain() == {"alice": (500, 100)}


def test_closed_session_bytes_survive_and_reused_tuple_starts_fresh(tmp_path):
    _fresh_usage(tmp_path)
    sshsess.accumulate(_conn(800, 200))
    sshsess.accumulate([])          # session closed before the beat
    assert sshsess.drain() == {"alice": (800, 200)}
    # a new connection reusing the same 4-tuple counts its own total, not a diff
    sshsess.accumulate(_conn(50, 20))
    assert sshsess.drain() == {"alice": (50, 20)}


def test_download_counted_when_only_bytes_sent_is_reported():
    """Some iproute2 builds print `bytes_sent` but no `bytes_acked`. Missing it
    dropped the whole download side, so SSH traffic showed up as upload."""
    class R:
        stdout = (
            'ESTAB 0 0 10.0.0.5:22 1.2.3.4:51820 users:(("sshd",pid=101,fd=5))\n'
            "\t cubic bytes_sent:52428800 bytes_received:1048576\n"
        )

    _patch(
        lambda: {"101": "grvpn-alice"},
        lambda: {"22"},
        lambda: {"grvpn-alice": "alice"},
    )
    import subprocess

    orig = subprocess.run
    subprocess.run = lambda *a, **k: R()
    try:
        rows = sshsess.sample()
    finally:
        subprocess.run = orig
        _patch(_REAL_OWNER, _REAL_LISTEN_PORTS, _REAL_LOGIN_MAP)

    assert sshsess.totals_by_user(rows) == {"alice": (52428800, 1048576)}


def test_retransmitted_bytes_are_not_billed_twice():
    """bytes_sent includes retransmits; bytes_acked is the unique payload."""
    class R:
        stdout = (
            'ESTAB 0 0 10.0.0.5:22 1.2.3.4:51820 users:(("sshd",pid=101,fd=5))\n'
            "\t cubic bytes_acked:45088768 bytes_sent:78643200 bytes_received:2097152\n"
        )

    _patch(
        lambda: {"101": "grvpn-alice"},
        lambda: {"22"},
        lambda: {"grvpn-alice": "alice"},
    )
    import subprocess

    orig = subprocess.run
    subprocess.run = lambda *a, **k: R()
    try:
        rows = sshsess.sample()
    finally:
        subprocess.run = orig
        _patch(_REAL_OWNER, _REAL_LISTEN_PORTS, _REAL_LOGIN_MAP)

    assert sshsess.totals_by_user(rows) == {"alice": (45088768, 2097152)}
