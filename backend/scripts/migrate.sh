#!/usr/bin/env bash
# DB / KV migrations for autoscript panel.
set -e
INSTALL_ROOT="${INSTALL_ROOT:-/opt/autoscript}"
ENV_FILE="${ENV_FILE:-/etc/autoscript/agent.env}"

# Repair installs that shipped the old comment-bearing agent.env. That file was
# rendered from an unquoted heredoc, so its doc comments were shell-expanded at
# install time and the parentheses in them survived as bare tokens — sourcing it
# died with: agent.env: line 26: syntax error near unexpected token `('.
# Every service uses this file, so heal it before anything tries to read it:
# keep only well-formed KEY=VALUE lines, drop comments and stray fragments.
if [ -r "$ENV_FILE" ] && ! bash -n "$ENV_FILE" 2>/dev/null; then
  echo "migrate: $ENV_FILE is not valid shell — rewriting it without comments"
  cp -a "$ENV_FILE" "$ENV_FILE.broken.$(date +%s)" 2>/dev/null || true
  tmp_env="$(mktemp)"
  grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" >"$tmp_env" || true
  if bash -n "$tmp_env" 2>/dev/null; then
    cat "$tmp_env" >"$ENV_FILE"
    chmod 600 "$ENV_FILE"
    echo "migrate: repaired $ENV_FILE"
  else
    echo "migrate: could not repair $ENV_FILE automatically" >&2
  fi
  rm -f "$tmp_env"
fi

source "$ENV_FILE" 2>/dev/null || true

cd "$INSTALL_ROOT" || exit 0

if [ -d .git ]; then
  chmod 700 "$INSTALL_ROOT" .git
  origin="$(git config --local --get remote.origin.url 2>/dev/null || true)"
  clean_origin="$(printf '%s' "$origin" | sed -E 's#^https?://[^/@]+@#https://#')"
  clean_origin="${clean_origin%/}"
  case "${clean_origin,,}" in
    https://github.com/ghostrelicc/vortexadev|https://github.com/ghostrelicc/vortexadev.git|git@github.com:ghostrelicc/vortexadev|git@github.com:ghostrelicc/vortexadev.git)
      git remote set-url origin https://github.com/Ghostrelicc/Vortexadev.git
      ;;
  esac
fi

PYTHON="$INSTALL_ROOT/backend/.venv/bin/python"
[ -x "$PYTHON" ] || PYTHON="python3"

DB_PATH="${DB_PATH:-/etc/autoscript/db.sqlite}"

# Older installs have no PANEL_STATE_PATH, so the panel kept fleet usage only
# in memory and every `systemctl restart autoscript-web` reset each user's
# used bytes to zero. Backfill the key so the web server persists to disk.
if ! grep -qE '^PANEL_STATE_PATH=' "$ENV_FILE" 2>/dev/null; then
  printf 'PANEL_STATE_PATH=%s\n' "$(dirname "$ENV_FILE")/panel-state.json" >>"$ENV_FILE"
  echo "migrate: added PANEL_STATE_PATH to $ENV_FILE"
fi


"$PYTHON" - "$DB_PATH" <<'PY'
import sqlite3, sys, os, re
from pathlib import Path
from datetime import datetime, timezone

DB_PATH = sys.argv[1]
Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)

# Ensure settings table exists.
con = sqlite3.connect(DB_PATH)
con.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)")
con.execute("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY)")
con.commit()

def kv_get(key, default=""):
    r = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return r[0] if r else default

def kv_set(key, value):
    con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, value))
    con.commit()

OLD_DEFAULT = """<div style="text-align:center;">
    <h3><font color="#00E5FF">⚡ GR VPN · SSH ⚡</font></h3>
    <h4><font color="#F6BE00">Host</font>: {{DOMAIN}}  <font color="#F6BE00">IP</font>: {{SERVER_IP}}</h4>
    <h4><font color="#F6BE00">Users</font>: {{TOTAL_USERS}}   <font color="#F6BE00">Online</font>: {{ONLINE_USERS}}   <font color="#F6BE00">IPs online</font>: {{TOTAL_ONLINE_IPS}}</h4>
    <h4><font color="#F6BE00">Total data used</font>: {{TOTAL_DATA}}   <font color="#F6BE00">Today</font>: {{TOTAL_DATA_TODAY}}</h4>
    <h4><font color="#F6BE00">Uptime</font>: {{UPTIME}}   <font color="#F6BE00">Time</font>: {{TIME}}</h4>
    <h4><font color="green">Term of services</font></h4>
    <h4><font color="yellow">No Spam · No Hacking · No DDOS · No Multi-login</font></h4>
    <h4><font color="red">GR VPN</font></h4>
</div>
"""

USER_STATIC_BANNER = """<div style="text-align:center;">

    <h4><font color="#ffff">⚡️GR VPN SSH</font></h4>

    <h4><font color="green">⚡️Term of services</font></h4>

    <h3><font color="yellow">⚡️No Spam</font></h3>

    <h3><font color="#ffff">⚡️No Hacking</font></h3>

    <h3><font color="blue">⚡️No DDOS</font></h3>

    <h1><font color="#F6BE00">⚡️No Multi login, Auto delete</font></h1>

    <h3><font color="red">GR VPN</font></h3>

</div>
"""

NEW_DEFAULT = """<div style="text-align:center;">
    <h4><font color="#ffff">⚡️GR VPN SSH</font></h4>
    <h4><font color="green">⚡️Term of services</font></h4>
    <h3><font color="yellow">⚡️No Spam</font></h3>
    <h3><font color="#ffff">⚡️No Hacking</font></h3>
    <h3><font color="blue">⚡️No DDOS</font></h3>
    <h1><font color="#F6BE00">⚡️No Multi login, Auto delete</font></h1>
    <h4><font color="#00E5FF">── Account Info ──</font></h4>
    <h4><font color="#F6BE00">User</font> : <font color="white">{{USERNAME}}</font></h4>
    <h4><font color="#F6BE00">Status</font> : <font color="green">{{STATUS}}</font></h4>
    <h4><font color="#F6BE00">IP limit</font> : <font color="yellow">{{IP_LIMIT}}</font></h4>
    <h4><font color="#F6BE00">Data</font> : <font color="#F6BE00">{{USED_GB}} / {{QUOTA_GB}} GB</font></h4>
    <h4><font color="#F6BE00">Remaining</font> : <font color="white">{{REMAINING_GB}} GB</font></h4>
    <h4><font color="#F6BE00">Expires</font> : <font color="white">{{EXPIRES}} ({{DAYS_LEFT}} days)</font></h4>
    <h4><font color="red">GR VPN</font></h4>
</div>
"""

stored = kv_get("ssh.banner", "").strip()
if not stored or stored == OLD_DEFAULT.strip() or stored == USER_STATIC_BANNER.strip():
    kv_set("ssh.banner", NEW_DEFAULT)
    print("ssh.banner: updated to dynamic default")
else:
    print("ssh.banner: user custom banner preserved")

# ---- Rewrite pre-auth static banner using the latest template --------------

def server_ip():
    try:
        import socket
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(2)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return ""

def fmt_uptime(seconds):
    s = int(seconds); d, s = divmod(s, 86400); h, s = divmod(s, 3600); m, _ = divmod(s, 60)
    if d: return f"{d}d {h}h"
    if h: return f"{h}h {m}m"
    return f"{m}m"

def human_bytes(n):
    n = float(max(0, int(n or 0)))
    for unit in ("B", "KB", "MB", "GB", "TB", "PB"):
        if n < 1024 or unit == "PB":
            return f"{n:.2f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1024
    return f"{n:.2f} PB"

tpl = kv_get("ssh.banner", NEW_DEFAULT)
now = datetime.now(timezone.utc)

total = 0; total_bytes = 0; today_bytes = 0
online = 0; online_ips = 0
try:
    total = int(con.execute("SELECT COUNT(*) FROM accounts").fetchone()[0] or 0)
    rows = con.execute("SELECT * FROM accounts").fetchall()
    # Try to detect active IPs; best-effort only.
    for r in rows:
        try:
            total_bytes += int(r[1] or 0)  # usedBytes is likely column index 1
        except Exception:
            pass
        try:
            data = r[0] if isinstance(r[0], str) else ""
            if data and re.search(r'"active"', data):
                online += 1
        except Exception:
            pass
    try:
        today = now.date().isoformat()
        row = con.execute("SELECT COALESCE(SUM(rx_bytes)+SUM(tx_bytes),0) FROM account_traffic WHERE day=?", (today,)).fetchone()
        today_bytes = int(row[0] or 0)
    except Exception:
        today_bytes = 0
except Exception:
    pass

try:
    import psutil
    up = (datetime.now(timezone.utc) - datetime.fromtimestamp(psutil.boot_time(), tz=timezone.utc)).total_seconds()
    uptime = fmt_uptime(up)
except Exception:
    uptime = ""

vars_ = {
    "{{DOMAIN}}": kv_get("panel.domain", os.environ.get("PANEL_DOMAIN", "")),
    "{{SERVER_IP}}": kv_get("cache.server_ip", "") or server_ip(),
    "{{TOTAL_USERS}}": str(total),
    "{{ONLINE_USERS}}": str(online),
    "{{TOTAL_ONLINE_IPS}}": str(online_ips),
    "{{TOTAL_DATA}}": human_bytes(total_bytes),
    "{{TOTAL_DATA_TODAY}}": human_bytes(today_bytes),
    "{{UPTIME}}": uptime,
    "{{DATE}}": now.strftime("%Y-%m-%d"),
    "{{TIME}}": now.strftime("%H:%M UTC"),
    "{{USERNAME}}": "",
    "{{IP_LIMIT}}": "",
    "{{DAYS_LEFT}}": "",
    "{{EXPIRES}}": "",
    "{{USED_GB}}": "",
    "{{QUOTA_GB}}": "",
    "{{REMAINING_GB}}": "",
    "{{STATUS}}": "",
}

for k, v in vars_.items():
    tpl = tpl.replace(k, str(v))

pre_auth_path = Path("/etc/grvpn-ssh-banner.html")
try:
    pre_auth_path.write_text(tpl, encoding="utf-8")
    print("pre-auth banner rewritten")
except Exception as exc:
    print(f"pre-auth-banner-write-failed: {exc}", file=sys.stderr)

con.close()
PY

# ---- Rewrite /usr/local/bin/grvpn-motd to exec a real login shell ---------
# Older installs shipped a MOTD script that ended with `sleep 3600` in a loop.
# That works for pure port-forward tunnels but breaks PTY/session clients
# (HTTP Custom, Injector, HA Tunnel) with "Cannot read full block, EOF
# reached" right after `session opened`. Rewrite the on-disk script in place
# so existing users pick up the fix without reprovisioning.
if [ -f /usr/local/bin/grvpn-motd ]; then
  cat >/usr/local/bin/grvpn-motd <<'MOTD'
#!/usr/bin/env bash
TOKEN_FILE="/etc/autoscript/agent.env"
TOKEN=""; AGENT_URL=""
if [ -r "$TOKEN_FILE" ]; then
  TOKEN=$(grep -E '^BOT_INTERNAL_TOKEN=' "$TOKEN_FILE" | tail -n1 | cut -d= -f2- | tr -d '"'"'"'')
  AGENT_URL=$(grep -E '^AGENT_URL=' "$TOKEN_FILE" | tail -n1 | cut -d= -f2- | tr -d '"'"'"'')
fi
[ -z "$AGENT_URL" ] && AGENT_URL="http://127.0.0.1:8443"
USER_NAME="${USER:-$(whoami)}"
HTML=""
JSON=$(curl -fsSk --max-time 1 -H "X-Internal-Token: ${TOKEN}" \
       "${AGENT_URL}/internal/motd?username=${USER_NAME}" 2>/dev/null || true)
if [ -n "$JSON" ]; then
  HTML=$(printf '%s' "$JSON" | python3 -c 'import json,sys; print((json.load(sys.stdin).get("html") or ""))' 2>/dev/null || true)
fi
if [ -z "$HTML" ] && [ -r /etc/grvpn-ssh-banner.html ]; then
  HTML=$(cat /etc/grvpn-ssh-banner.html)
fi
printf '%s\n' "$HTML" | sed -e 's/<br[^>]*>/\n/gI' -e 's/<\/h[1-6]>/\n/gI' -e 's/<[^>]*>//g' -e '/^\s*$/d'
for _sh in /bin/bash /bin/sh /usr/bin/bash /usr/bin/sh; do
  if [ -x "$_sh" ]; then
    exec "$_sh" -l "$@"
  fi
done
trap 'exit 0' TERM INT HUP
while :; do sleep 3600; done
MOTD
  chmod 0755 /usr/local/bin/grvpn-motd || true
  echo "grvpn-motd: rewritten to exec real login shell"
fi

