# Autoscript — panel web vhost (direct host only, always uncached).
# Rendered by apply_settings.sh.
#
#   * Direct host — the panel hostname. nginx terminates TLS here and proxies
#                   to uvicorn over plain HTTP on loopback with keepalive.

# The `grvpn_panel_web` upstream and the Cloudflare real-IP directives are
# declared once in /etc/nginx/conf.d/grvpn-realip.conf to avoid duplicates.

__DIRECT_SERVER__
