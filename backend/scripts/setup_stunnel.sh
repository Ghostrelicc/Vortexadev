#!/usr/bin/env bash
# Provision stunnel: pure TLS wrapper for sshd (SSH-over-SSL).
# Idempotent — safe to re-run.
set -euo pipefail

CERT_DIR="${CERT_DIR:-/etc/letsencrypt/live/$(hostname -f)}"
STUNNEL_PORT="${STUNNEL_PORT:-445}"
CONF="/etc/stunnel/grvpn.conf"

if command -v stunnel4 >/dev/null 2>&1; then
  STUNNEL_BIN="$(command -v stunnel4)"
elif command -v stunnel >/dev/null 2>&1; then
  STUNNEL_BIN="$(command -v stunnel)"
else
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y --no-install-recommends stunnel4 || apt-get install -y --no-install-recommends stunnel
  if command -v stunnel4 >/dev/null 2>&1; then
    STUNNEL_BIN="$(command -v stunnel4)"
  else
    STUNNEL_BIN="$(command -v stunnel)"
  fi
fi

# Resolve cert paths (fallback to snakeoil if letsencrypt not present yet).
CERT="${CERT_DIR}/fullchain.pem"
KEY="${CERT_DIR}/privkey.pem"
if [[ ! -s "$CERT" || ! -s "$KEY" ]]; then
  CERT="/etc/ssl/certs/ssl-cert-snakeoil.pem"
  KEY="/etc/ssl/private/ssl-cert-snakeoil.key"
  if [[ ! -s "$CERT" ]]; then
    apt-get install -y --no-install-recommends ssl-cert || true
    make-ssl-cert generate-default-snakeoil --force-overwrite || true
  fi
fi

mkdir -p /etc/stunnel /var/log/stunnel
cat >"$CONF" <<EOF
; GRVPN stunnel — SSH over pure TLS
foreground = yes
setuid = stunnel4
setgid = stunnel4
pid =
output = /var/log/stunnel/grvpn.log
socket = l:TCP_NODELAY=1
socket = r:TCP_NODELAY=1

[ssh-tls]
accept = 0.0.0.0:${STUNNEL_PORT}
connect = 127.0.0.1:22
cert = ${CERT}
key = ${KEY}
sslVersion = all
options = NO_SSLv2
options = NO_SSLv3
TIMEOUTclose = 5
EOF

# Ensure stunnel4 user exists (Debian/Ubuntu package creates it, but be safe).
id stunnel4 >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin stunnel4 || true
chown -R stunnel4:stunnel4 /var/log/stunnel || true

# Some Ubuntu/Debian installs expose only /usr/bin/stunnel4. The service uses
# this wrapper so it never fails with status=203/EXEC or exit=1 just because
# /usr/bin/stunnel is absent.
cat >/usr/local/sbin/grvpn-stunnel-start <<'WRAP'
#!/bin/sh
set -eu
BIN="$(command -v stunnel4 || command -v stunnel)"
exec "$BIN" /etc/stunnel/grvpn.conf
WRAP
chmod 0755 /usr/local/sbin/grvpn-stunnel-start

cat >/etc/systemd/system/autoscript-stunnel.service <<'UNIT'
[Unit]
Description=GRVPN stunnel (SSH over pure TLS)
After=network-online.target ssh.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/sbin/grvpn-stunnel-start
Restart=on-failure
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
# Package-provided services scan old configs and compete for the same ports.
# Keep the binary/package, but permanently retire those service entry points.
for legacy_stunnel in stunnel4 stunnel; do
  if systemctl cat "$legacy_stunnel.service" >/dev/null 2>&1; then
    systemctl stop "$legacy_stunnel.service" >/dev/null 2>&1 || true
    systemctl disable "$legacy_stunnel.service" >/dev/null 2>&1 || true
    systemctl reset-failed "$legacy_stunnel.service" >/dev/null 2>&1 || true
  fi
  systemctl mask "$legacy_stunnel.service" >/dev/null 2>&1 || true
done
systemctl enable --now autoscript-stunnel.service
systemctl restart autoscript-stunnel.service
echo "[ok] stunnel listening on :${STUNNEL_PORT} -> 127.0.0.1:22"
