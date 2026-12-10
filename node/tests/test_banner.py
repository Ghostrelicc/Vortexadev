"""Unit tests for node/agent/banner.py — Root Cause 3 fallbacks."""
import os
import sys
from pathlib import Path

# Make `node.agent.banner` importable from the repo root layout.
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from node.agent import banner  # noqa: E402


def test_known_id_resolves_country_and_city(monkeypatch):
    monkeypatch.delenv("NODE_COUNTRY", raising=False)
    monkeypatch.delenv("NODE_CITY", raising=False)
    monkeypatch.delenv("NODE_FLAG", raising=False)
    v = banner.server_vars("it-mil-01")
    assert v["{{SERVER_COUNTRY}}"] == "Italy"
    assert v["{{SERVER_CITY}}"] == "Milan"
    assert v["{{SERVER_NODE}}"] == "it-mil-01"
    assert v["{{SERVER_FLAG}}"]  # non-empty flag emoji


def test_custom_named_node_falls_back_and_line_dropped(monkeypatch):
    """A node id like 'prod' has no city-shaped segment — the empty City:
    label must be dropped from the rendered banner rather than left dangling."""
    monkeypatch.delenv("NODE_COUNTRY", raising=False)
    monkeypatch.delenv("NODE_CITY", raising=False)
    v = banner.server_vars("prod")
    assert v["{{SERVER_NODE}}"] == "prod"
    assert v["{{SERVER_CITY}}"] == ""
    template = "Node:    {SERVER_NODE}\nCity:    {SERVER_CITY}\nBye"
    rendered = banner._render(template, v)
    assert "Node:    prod" in rendered
    # The dangling "City:" line must be dropped, not rendered empty:
    assert "City:" not in rendered
    assert rendered.endswith("\r\n")
    assert "\r\n" in rendered  # CRLF preserved


def test_explicit_env_override_wins(monkeypatch):
    monkeypatch.setenv("NODE_COUNTRY", "Neverland")
    monkeypatch.setenv("NODE_CITY", "Atlantis")
    monkeypatch.setenv("NODE_FLAG", "🏴")
    v = banner.server_vars("random-thing")
    assert v["{{SERVER_COUNTRY}}"] == "Neverland"
    assert v["{{SERVER_CITY}}"] == "Atlantis"
    assert v["{{SERVER_FLAG}}"] == "🏴"


def test_unknown_city_segment_uses_uppercase_fallback(monkeypatch):
    monkeypatch.delenv("NODE_CITY", raising=False)
    monkeypatch.delenv("NODE_COUNTRY", raising=False)
    v = banner.server_vars("fr-xyz-02")
    assert v["{{SERVER_COUNTRY}}"] == "France"
    # xyz isn't in CITY_NAMES — fall back to uppercase instead of blank.
    assert v["{{SERVER_CITY}}"] == "XYZ"


def test_render_resolves_server_placeholders_and_normalises_lines(monkeypatch):
    monkeypatch.delenv("NODE_COUNTRY", raising=False)
    monkeypatch.delenv("NODE_CITY", raising=False)
    v = banner.server_vars("de-fra-01")
    template = (
        "Server:  {SERVER_FLAG} {SERVER_COUNTRY}\n"
        "Node:    {SERVER_NODE}\n"
        "City:    {SERVER_CITY}\n"
        "Account: alice\n"
        "Expires: 2030-01-01 (365d left)\n"
        "Usage:   1.23 / 50 GB\n"
        "Status:  active\n"
    )
    out = banner._render(template, v)
    # Every SERVER_* placeholder resolved:
    assert "{SERVER" not in out
    assert "{{SERVER" not in out
    # CRLF endings, one field per line:
    assert out.count("\r\n") >= 7
    assert "Node:    de-fra-01" in out
    assert "City:    Frankfurt" in out
