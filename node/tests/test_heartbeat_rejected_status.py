"""A heartbeat the panel refuses must never be treated as delivered."""
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "agent" / "heartbeat.py").read_text()


def test_non_2xx_is_raised_before_clearing_backoff():
    check = SRC.index("if not (200 <= res.status_code < 300):")
    cleared = SRC.index("fail_count = 0  # a good beat clears any backoff")
    hello_off = SRC.index("hello = False   # the panel has the full picture now")
    assert check < cleared and check < hello_off
    assert 'raise RuntimeError(f"heartbeat rejected: HTTP {res.status_code}")' in SRC
