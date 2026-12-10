"""The panel box's VPN paths forward the customer address behind ANY CDN; admin paths keep nginx's verified one."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TPL = (ROOT / "nginx" / "panel.conf.tpl").read_text()
APPLY = (ROOT / "scripts" / "apply_settings.sh").read_text()


def _locations():
    return re.findall(r"location[^{]*\{[^}]*\}", TPL)


def test_alibaba_and_other_cdn_headers_feed_the_customer_address():
    block = APPLY[APPLY.index("grvpn_panel_client_ip {") - 200:]
    for h in ("http_cf_connecting_ip", "http_ali_cdn_real_ip", "http_fastly_client_ip", "http_x_forwarded_for"):
        assert h in block[:400]


def test_vpn_paths_forward_the_customer_address():
    vpn = [b for b in _locations() if re.search(r"(proxy|grpc)_pass\s+\S*(127\.0\.0\.1:10|xray_)", b)]
    assert vpn
    for b in vpn:
        if "X-Real-IP" in b:
            assert "$grvpn_panel_client_ip" in b and "X-Real-IP  $remote_addr" not in b


def test_admin_paths_never_trust_a_forwarded_header():
    for b in _locations():
        if "grvpn_panel_web" in b:
            assert "$grvpn_panel_client_ip" not in b
