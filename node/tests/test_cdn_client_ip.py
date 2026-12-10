"""The node forwards the customer's real address behind ANY CDN, as one clean address."""
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "render-config.sh").read_text()


def test_alibaba_and_other_cdn_headers_are_read():
    block = SRC[SRC.index("<<'GRVPN_NODE_CLIENTIP'"):]
    for h in ("http_cf_connecting_ip", "http_ali_cdn_real_ip", "http_true_client_ip",
              "http_fastly_client_ip", "http_x_forwarded_for"):
        assert h in block[:400]


def test_no_cdn_range_lists_or_learning():
    assert "grvpn_cdn_peer" not in SRC and "grvpn_from_cf" not in SRC
