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
raw = json.loads(p.read_text())
if not isinstance(raw, dict):
    raise ValueError("invalid ZiVPN config")
# Drop legacy fields that the bundled daemon cannot decode (a string
# `resolver` makes its JSON5 decoder abort startup). DNS/egress policy is
# enforced by the node's kernel rules instead.
cfg = {k: v for k, v in raw.items() if k not in ("resolver", "resolvers", "outbound")}
old_auth = cfg.get("auth", {}) if isinstance(cfg.get("auth", {}), dict) else {}
if not daemon_users:
    previous = old_auth.get("config")
    sentinel = previous[0] if isinstance(previous, list) and previous else None
    if not isinstance(sentinel, str) or not sentinel.startswith("__grvpn_disabled_"):
        sentinel = "__grvpn_disabled_" + secrets.token_hex(24)
    daemon_users = [sentinel, sentinel]
stale = raw != cfg
if old_pw == users and old_auth.get("mode") == "passwords" and old_auth.get("config") == daemon_users and not stale:
    sys.exit(10)
pw.write_text(json.dumps(users) + "\n")
auth = cfg.get("auth") if isinstance(cfg.get("auth"), dict) else {}
auth["mode"] = "passwords"
auth["config"] = daemon_users
cfg["auth"] = auth
tmp = p.with_name(".config.json.tmp")
tmp.write_text(json.dumps(cfg, indent=2) + "\n")
tmp.chmod(0o600)
tmp.replace(p)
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
  systemctl reset-failed zivpn.service >/dev/null 2>&1 || true
  systemctl restart zivpn.service
elif systemctl is-active --quiet grvpn-zivpn.service; then
  systemctl reset-failed grvpn-zivpn.service >/dev/null 2>&1 || true
  systemctl restart grvpn-zivpn.service
elif systemctl cat zivpn.service >/dev/null 2>&1; then
  systemctl reset-failed zivpn.service >/dev/null 2>&1 || true
  systemctl restart zivpn.service
elif systemctl cat grvpn-zivpn.service >/dev/null 2>&1; then
  systemctl reset-failed grvpn-zivpn.service >/dev/null 2>&1 || true
  systemctl restart grvpn-zivpn.service
fi
