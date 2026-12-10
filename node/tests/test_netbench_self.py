"""Node self-benchmark: never during install, waits for services to settle,
and runs again when the panel sends a request id."""
import sys, pathlib, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from agent.services import netbench  # noqa: E402


def _reset():
    netbench._SELF.update({"res": None, "running": False, "at": 0.0, "tries": 0,
                           "installedAt": 0.0, "reqId": "", "doneReqId": "", "startedAt": 0})


def test_never_runs_during_install(monkeypatch):
    _reset()
    started = []
    monkeypatch.setattr(netbench.threading, "Thread", lambda **kw: started.append(kw) or type("T", (), {"start": lambda s: None})())
    out = netbench.self_report(installed=False)
    assert out["state"] == "pending"
    assert started == []


def test_waits_for_settle_then_runs(monkeypatch):
    _reset()
    started = []
    monkeypatch.setattr(netbench.threading, "Thread", lambda **kw: started.append(kw) or type("T", (), {"start": lambda s: None})())
    assert netbench.self_report(installed=True)["state"] == "pending"
    assert started == []
    netbench._SELF["installedAt"] = time.monotonic() - netbench.SELF_SETTLE_SEC - 1
    assert netbench.self_report(installed=True)["state"] == "running"
    assert len(started) == 1


def test_panel_request_starts_a_run(monkeypatch):
    _reset()
    started = []
    monkeypatch.setattr(netbench.threading, "Thread", lambda **kw: started.append(kw) or type("T", (), {"start": lambda s: None})())
    netbench._SELF["res"] = {"ok": True, "downMbps": 900.0, "upMbps": 800.0, "measuredAt": 1}
    netbench._SELF["installedAt"] = time.monotonic() - 999
    netbench._SELF["at"] = time.monotonic()
    netbench.request("b123")
    out = netbench.self_report(installed=True)
    assert out["state"] == "running"
    assert started and started[0]["args"] == ("b123",)


def test_total_test_time_is_about_two_minutes():
    assert netbench.SELF_PER_SERVER_SEC == 20
    assert netbench.SELF_TOTAL_SEC == 120
