"""Force re-pin must clear the pin the node RPC proxy actually reads.

The deployed panel dials nodes from the FastAPI agent, which keeps its own pin
in KV. Clearing only the web server's copy left "fingerprint mismatch" on every
push no matter how often the operator pressed Force re-pin."""
import ast
import re
import time
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"
NAMES = {"_fingerprint", "_node_pin_key", "_get_node_pin", "_set_node_pin", "_force_repin_local"}

OLD = "a" * 64
NEW = "b" * 64


def _ns(kv, beats):
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in NAMES]
    keep += [n for n in tree.body if isinstance(n, ast.Assign)
             and any(getattr(t, "id", "") == "_REPIN_REPORT_MAX_AGE_MS" for t in n.targets)]
    ns = {
        "re": re, "time": time, "_NODE_PINS": {}, "_NODE_BEATS": beats,
        "kv_get": lambda k, d="": kv.get(k, d),
        "kv_set": lambda k, v: kv.__setitem__(k, v),
        "_node_slug": lambda n: n,
        "_num": lambda v, d=0.0: float(v) if v is not None else d,
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns


def test_heartbeat_alone_never_rotates_the_pin():
    kv = {"node.pin.n1": OLD}
    ns = _ns(kv, {})
    assert ns["_set_node_pin"]("n1", NEW) == OLD
    assert kv["node.pin.n1"] == OLD


def test_force_repin_adopts_fresh_signed_report():
    kv = {"node.pin.n1": OLD}
    beats = {"n1": {"reportedFingerprint": NEW, "reportedFingerprintAt": int(time.time() * 1000)}}
    out = _ns(kv, beats)["_force_repin_local"]("n1")
    assert out["previousFingerprint"] == OLD
    assert out["fingerprint"] == NEW
    assert kv["node.pin.n1"] == NEW


def test_force_repin_with_stale_report_waits_for_next_heartbeat():
    kv = {"node.pin.n1": OLD}
    stale = int(time.time() * 1000) - 11 * 60 * 1000
    beats = {"n1": {"reportedFingerprint": NEW, "reportedFingerprintAt": stale}}
    ns = _ns(kv, beats)
    out = ns["_force_repin_local"]("n1")
    assert out["fingerprint"] == "" and out["waitingForHeartbeat"] is True
    assert kv["node.pin.n1"] == ""
    # The next signed beat now pins the new certificate.
    assert ns["_set_node_pin"]("n1", NEW) == NEW


def test_rpc_proxy_handles_relayed_force_repin_before_dialing():
    source = MAIN.read_text()
    rpc = source[source.index('@app.post("/public/node-rpc")'):]
    assert rpc.index('method == "_force_repin"') < rpc.index("pin = _get_node_pin(node_id)")
    assert '@app.post("/nodes/{node_id}/force-repin")' in source

def test_empty_persisted_pin_overrules_stale_process_cache():
    kv = {"node.pin.n1": ""}
    ns = _ns(kv, {})
    ns["_NODE_PINS"]["n1"] = OLD
    assert ns["_get_node_pin"]("n1") == ""
    assert "n1" not in ns["_NODE_PINS"]

def test_current_signed_report_keeps_the_working_pin():
    kv = {"node.pin.n1": OLD}
    beats = {"n1": {"reportedFingerprint": OLD, "reportedFingerprintAt": int(time.time() * 1000)}}
    out = _ns(kv, beats)["_force_repin_local"]("n1")
    assert out["unchanged"] is True
    assert kv["node.pin.n1"] == OLD
