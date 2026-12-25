#!/usr/bin/env bash
# Rebuild ZIVPN password list from newline-separated passwords passed on stdin,
# then restart the service. No-op if ZIVPN is not installed.
set -euo pipefail
CONF="/etc/zivpn/config.json"
PW="/etc/zivpn/passwords.json"
[[ -f "$CONF" ]] || exit 0

INPUT_USERS="$(cat || true)"
set +e
ZIVPN_USERS_PAYLOAD="$INPUT_USERS" python3 - "$@" <<'PY'
import json, os, pathlib, secrets, sys
users = sorted({u.strip() for u in os.environ.get("ZIVPN_USERS_PAYLOAD", "").splitlines()
                if u.strip() and u.strip() != "__grvpn_no_active_zivpn_users__"})
# The upstream udp-zivpn daemon's auth handler misbehaves when the password
# list contains exactly one entry (session drops shortly after handshake).
# The official installer works around this by duplicating the sole password.
# Mirror that on-disk shape for the daemon while keeping the panel-facing
# passwords.json de-duplicated.
daemon_users = list(users)
if len(daemon_users) == 1:
    daemon_users.append(daemon_users[0])
pw = pathlib.Path("/etc/zivpn/passwords.json")
p = pathlib.Path("/etc/zivpn/config.json")
try:
    old_pw = json.loads(pw.read_text())
except Exception:
    old_pw = None
cfg = json.loads(p.read_text())
old_auth = cfg.get("auth", {}) if isinstance(cfg.get("auth", {}), dict) else {}
if not daemon_users:
    previous = old_auth.get("config")
    sentinel = previous[0] if isinstance(previous, list) and previous else None
    if not isinstance(sentinel, str) or not sentinel.startswith("__grvpn_disabled_"):
        sentinel = "__grvpn_disabled_" + secrets.token_hex(24)
    daemon_users = [sentinel, sentinel]
if old_pw == users and old_auth.get("mode") == "passwords" and old_auth.get("config") == daemon_users:
    sys.exit(10)
pw.write_text(json.dumps(users) + "\n")
cfg.setdefault("auth", {})["mode"] = "passwords"
cfg["auth"]["config"] = daemon_users
p.write_text(json.dumps(cfg, indent=2) + "\n")
PY
rc=$?
set -e
if [[ "$rc" -eq 10 ]]; then
  exit 0
fi
if [[ "$rc" -ne 0 ]]; then
  exit "$rc"
fi

if systemctl is-active --quiet zivpn.service; then
  systemctl restart zivpn.service
else
  systemctl restart grvpn-zivpn.service 2>/dev/null || true
fi
