"""The vendored proxy refuses a NEW client IP once an account's IP limit is full."""
import pathlib

SRC = (pathlib.Path(__file__).resolve().parents[1] / "mtproto" / "mtprotoproxy.py").read_text()


def test_proxy_reads_the_unique_ip_limit():
    assert 'conf_dict.setdefault("USER_MAX_UNIQUE_IPS", {})' in SRC


def test_new_ip_beyond_limit_is_refused_existing_ip_allowed():
    # Same rule as handle_client, evaluated on the real expression.
    start = SRC.index("ip_limit_hit = ")
    expr = SRC[start + len("ip_limit_hit = "):SRC.index("\n", start)]
    def hit(limit, active, ip):
        return eval(expr, {}, {"ip_limit": limit, "active_ips": active, "cl_ip": ip})
    assert hit(2, {"1.1.1.1": 1, "2.2.2.2": 3}, "3.3.3.3") is True
    assert hit(2, {"1.1.1.1": 1, "2.2.2.2": 3}, "2.2.2.2") is False
    assert hit(2, {"1.1.1.1": 1}, "3.3.3.3") is False
    assert hit(0, {"1.1.1.1": 1, "2.2.2.2": 1}, "3.3.3.3") is False
