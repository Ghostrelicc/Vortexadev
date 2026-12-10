"""Single-line upstream blocks must yield a real port, not "{"."""
from agent.services.pathaudit import _upstream_ports, _location_target

CONF = """
upstream xray_vmess_xh { server 127.0.0.1:10011; keepalive 128; }
upstream xray_vless_xh {
    server 127.0.0.1:10012;
    keepalive 128;
}
server {
    listen 80;
    location ^~ /upload { proxy_pass http://xray_vmess_xh;
        proxy_http_version 1.1;
    }
}
"""


def test_single_line_upstream():
    ports = _upstream_ports(CONF)
    assert ports["xray_vmess_xh"] == 10011
    assert ports["xray_vless_xh"] == 10012


def test_location_target():
    assert _location_target(CONF, "/upload") == "xray_vmess_xh"
