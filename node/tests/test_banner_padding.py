"""Android SSH clients flow the banner; padding must force one field per row."""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from agent import banner  # noqa: E402


def test_every_plain_line_fills_a_whole_row(monkeypatch):
    monkeypatch.delenv("NODE_BANNER_COLS", raising=False)
    text = "\n".join([
        "==============================",
        "🌍 Server : {{SERVER_LINE}}",
        "",
        "👤 User : ibrahim",
    ])
    out = banner._render(text, banner.server_vars("ie-dub01-01"))
    rows = out.split("\r\n")[:-1]
    cols = banner.DEFAULT_COLS
    for row in rows:
        w = banner._width(row)
        assert w % cols == 0, f"row not padded to a full row: {row!r} ({w})"
        assert w >= cols


def test_padding_can_be_tuned_or_disabled(monkeypatch):
    monkeypatch.setenv("NODE_BANNER_COLS", "20")
    out = banner._render("👤 User : x", {})
    assert banner._width(out.split("\r\n")[0]) == 20

    monkeypatch.setenv("NODE_BANNER_COLS", "0")
    out = banner._render("👤 User : x", {})
    # Unpadded: the line is untouched, followed only by the attribution block.
    assert out.startswith("👤 User : x\r\n")
    assert all(row == row.rstrip() for row in out.split("\r\n"))


def test_html_rows_are_left_alone(monkeypatch):
    monkeypatch.delenv("NODE_BANNER_COLS", raising=False)
    html = '<span style="color:#22D3EE;"><b>GRVPN</b></span><br>'
    out = banner._render(html, {})
    assert out.startswith(html + "\r\n")
    assert banner.BANNER_ATTRIBUTION in out


def test_long_line_pads_to_next_full_row(monkeypatch):
    monkeypatch.delenv("NODE_BANNER_COLS", raising=False)
    line = "x" * (banner.DEFAULT_COLS + 5)
    assert banner._width(banner.pad_line(line, banner.DEFAULT_COLS)) == banner.DEFAULT_COLS * 2
