#!/usr/bin/env bash
# Provision an SSH user. Env: USERNAME (panel user), SYSTEM_USERNAME (Linux user), PASSWORD, EXPIRES (ISO date)
# Non-essential steps (banner, sshd reload) never fail the whole run.
set -u
: "${USERNAME:?USERNAME is required}"
: "${PASSWORD:?PASSWORD is required}"
: "${EXPIRES:?EXPIRES is required}"

SYSUSER="${SYSTEM_USERNAME:-${USERNAME}}"
LEGACY_SYSUSER="${LEGACY_SYSTEM_USERNAME:-grvpn-${USERNAME}}"

# Linux account expiry is date-only and disables the user at the start of that
# date.  The panel stores exact timestamps, so set the OS account expiry to the
# next UTC date and let the agent enforce the exact hour/quota.  Without this,
# same-day accounts/trials look like "invalid username or password" in VPN apps.
EXPIRE_DAY="$(python3 - "$EXPIRES" <<'PY' 2>/dev/null || true
from __future__ import annotations
import sys
from datetime import datetime, timedelta, timezone

raw = (sys.argv[1] if len(sys.argv) > 1 else "").strip()
if not raw:
    raise SystemExit(1)
try:
    if len(raw) == 10:
        dt = datetime.fromisoformat(raw).replace(tzinfo=timezone.utc)
    else:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        dt = dt.astimezone(timezone.utc)
    print((dt.date() + timedelta(days=1)).isoformat())
except Exception:
    raise SystemExit(1)
PY
)"
if [ -z "$EXPIRE_DAY" ]; then
  base="${EXPIRES:0:10}"
  EXPIRE_DAY="$(date -d "$base + 1 day" +%F 2>/dev/null || echo "$base")"
fi

# ---- soft steps (banner shell, banner file, sshd banner directive) --------
{
  cat >/usr/local/bin/grvpn-motd <<'MOTD'
#!/usr/bin/env bash
TOKEN_FILE="/etc/autoscript/agent.env"
TOKEN=""; AGENT_URL=""; LOG="/var/log/grvpn-motd.log"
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
# Hand off to a real login shell so interactive/PTY clients (HTTP Custom,
# Injector, HA Tunnel, NetMod, etc.) get proper stdin, signals and EOF on
# disconnect. Without exec-ing a real shell, sshd's session channel has no
# interactive process and clients drop with "Cannot read full block, EOF
# reached" immediately after "session opened". Port-forward-only sessions
# also benefit: the shell stays alive naturally until the client closes the
# transport, so we still get tunnel-only compatibility.
for _sh in /bin/bash /bin/sh /usr/bin/bash /usr/bin/sh; do
  if [ -x "$_sh" ]; then
    exec "$_sh" -l "$@"
  fi
done
# Fallback only if no POSIX shell exists on the system.
trap 'exit 0' TERM INT HUP
while :; do sleep 3600; done
MOTD
  chmod 0755 /usr/local/bin/grvpn-motd || true
  if ! grep -qx '/usr/local/bin/grvpn-motd' /etc/shells 2>/dev/null; then
    echo '/usr/local/bin/grvpn-motd' >> /etc/shells || true
  fi
  if [ ! -f /etc/grvpn-ssh-banner.html ]; then
    cat >/etc/grvpn-ssh-banner.html <<'BANNER'
<div style="text-align:center;">
    <h4>GR VPN SSH</h4>
</div>
BANNER
  fi
  if ! grep -q '^Banner /etc/grvpn-ssh-banner.html' /etc/ssh/sshd_config 2>/dev/null; then
    sed -i '/^Banner /d' /etc/ssh/sshd_config 2>/dev/null || true
    printf '\nBanner /etc/grvpn-ssh-banner.html\n' >> /etc/ssh/sshd_config 2>/dev/null || true
  fi
  mkdir -p /etc/ssh/sshd_config.d 2>/dev/null || true
  cat >/etc/ssh/sshd_config.d/99-grvpn.conf <<'SSHD'
PasswordAuthentication yes
KbdInteractiveAuthentication yes
ChallengeResponseAuthentication yes
UsePAM yes
PermitEmptyPasswords no
DisableForwarding no
AllowTcpForwarding yes
AllowStreamLocalForwarding yes
AllowAgentForwarding yes
# Restrict client-initiated forwards (-L / -D) to Cloudflare-supported ports,
# the stunnel wrapper port, and sshd itself. Prevents users from tunneling
# arbitrary traffic (SMTP relays, internal pivots, etc.) through the VPS.
PermitOpen any:22 any:80 any:443 any:445 any:2052 any:2053 any:2082 any:2083 any:2086 any:2087 any:2095 any:2096 any:8080 any:8443 any:8880
# Disable remote (-R) forwards entirely — the VPN product does not need them,
# and allowing them (even bound to localhost) enables reverse-relay abuse.
PermitListen none
PermitTunnel yes
GatewayPorts no
X11Forwarding no
TCPKeepAlive yes
ClientAliveInterval 30
ClientAliveCountMax 6
MaxStartups 500:30:1000
MaxSessions 200
Compression no
UseDNS no
GSSAPIAuthentication no
SSHD
} 2>/dev/null || true

# Make sure the drop-in is actually included by /etc/ssh/sshd_config on older
# distros that ship without an Include directive.
if [ -f /etc/ssh/sshd_config ] && ! grep -Eq '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/' /etc/ssh/sshd_config 2>/dev/null; then
  printf '\nInclude /etc/ssh/sshd_config.d/*.conf\n' >> /etc/ssh/sshd_config 2>/dev/null || true
fi

ensure_sshd_user_allowed() {
  # Strip any earlier drop-in that would forbid TCP forwarding or restrict
  # PermitOpen — those silently break SSH-as-proxy on VPS providers that ship
  # hardened defaults.
  for _f in /etc/ssh/sshd_config.d/*.conf /etc/ssh/sshd_config; do
    [ -f "$_f" ] || continue
    case "$_f" in *99-grvpn.conf) continue ;; esac
    sed -i -E \
      -e 's/^[[:space:]]*AllowTcpForwarding[[:space:]]+no.*/# &/I' \
      -e 's/^[[:space:]]*DisableForwarding[[:space:]]+yes.*/# &/I' \
      -e 's/^[[:space:]]*AllowStreamLocalForwarding[[:space:]]+no.*/# &/I' \
      -e 's/^[[:space:]]*PermitOpen[[:space:]]+none.*/# &/I' \
      -e 's/^[[:space:]]*PermitTunnel[[:space:]]+no.*/# &/I' \
      "$_f" 2>/dev/null || true
  done
  local U="$1"
  local files=()
  local f tmp changed found
  [ -f /etc/ssh/sshd_config ] && files+=(/etc/ssh/sshd_config)
  for f in /etc/ssh/sshd_config.d/*.conf; do [ -f "$f" ] && files+=("$f"); done

  for f in "${files[@]}"; do
    # If a server already uses AllowUsers, OpenSSH rejects every user not in
    # that list. Append GRVPN users to the existing directive instead of adding
    # a later directive that may be ignored by first-match parsing.
    if grep -Eq '^[[:space:]]*AllowUsers[[:space:]]+' "$f" 2>/dev/null; then
      tmp="${f}.grvpn.$$"
      awk -v u="$U" '
        BEGIN { changed=0 }
        /^[[:space:]]*AllowUsers[[:space:]]+/ {
          found=0
          for (i=2; i<=NF; i++) if ($i == u) found=1
          if (!found) { print $0 " " u; changed=1; next }
        }
        { print }
        END { if (changed) exit 10 }
      ' "$f" >"$tmp" 2>/dev/null
      case "$?" in
        10) cat "$tmp" >"$f" 2>/dev/null || true ;;
      esac
      rm -f "$tmp" 2>/dev/null || true
    fi
    # Remove an exact user token from DenyUsers if a previous install/cleanup
    # accidentally blocked it. Wildcard/global DenyUsers are left untouched.
    if grep -Eq '^[[:space:]]*DenyUsers[[:space:]]+' "$f" 2>/dev/null; then
      tmp="${f}.grvpn.$$"
      awk -v u="$U" '
        /^[[:space:]]*DenyUsers[[:space:]]+/ {
          out=$1
          for (i=2; i<=NF; i++) if ($i != u) out=out " " $i
          print out
          next
        }
        { print }
      ' "$f" >"$tmp" 2>/dev/null && cat "$tmp" >"$f" 2>/dev/null || true
      rm -f "$tmp" 2>/dev/null || true
    fi
  done
}

# ---- ESSENTIAL: user create / update + password ---------------------------
# Prefer the panel banner shell; fall back to /bin/false if not registered as a valid shell.
SHELL_PATH=/usr/local/bin/grvpn-motd
if ! grep -qx "$SHELL_PATH" /etc/shells 2>/dev/null; then
  SHELL_PATH=/bin/false
fi

# Hash the password ourselves and set it with `usermod -p` so PAM cracklib
# does NOT reject weak passwords or ones that look like the username.
HASH=""
if command -v openssl >/dev/null 2>&1; then
  HASH="$(openssl passwd -6 "$PASSWORD" 2>/dev/null || true)"
fi
if [ -z "$HASH" ] && command -v python3 >/dev/null 2>&1; then
  HASH="$(python3 -c 'import crypt,sys; print(crypt.crypt(sys.argv[1], crypt.mksalt(crypt.METHOD_SHA512)))' "$PASSWORD" 2>/dev/null || true)"
fi
configure_login_user() {
  local U="$1"
  local REQUIRED="$2"
  local COMMENT="GRVPN panel user"

  if id "$U" >/dev/null 2>&1; then
    if [ "$REQUIRED" != "1" ]; then
      # Do not take over a real system user that was not created by GRVPN.
      if ! getent passwd "$U" | grep -q "GRVPN panel"; then
        echo "skipped unmanaged ssh alias $U" >&2
        return 0
      fi
    fi
    usermod -s "$SHELL_PATH" -e "$EXPIRE_DAY" -c "$COMMENT" "$U" \
      || { echo "usermod failed for $U" >&2; return 1; }
  else
    useradd -m -s "$SHELL_PATH" -e "$EXPIRE_DAY" -c "$COMMENT" "$U" \
      || useradd -m -s /bin/false -e "$EXPIRE_DAY" -c "$COMMENT" "$U" \
      || { echo "useradd failed for $U" >&2; return 1; }
  fi

  if [ -n "$HASH" ]; then
    usermod -p "$HASH" "$U" \
      || { echo "usermod -p failed for $U" >&2; return 1; }
  else
    # Last-resort fallback: chpasswd (may hit PAM cracklib for weak passwords).
    echo "${U}:${PASSWORD}" | chpasswd -c SHA512 2>/dev/null \
      || echo "${U}:${PASSWORD}" | chpasswd \
      || { echo "chpasswd failed for $U" >&2; return 1; }
  fi

  # Force the account into a usable password-login state. Some distros leave a
  # user locked after creation, expiry, fail2ban/faillock, or a previous revoke;
  # VPN clients surface all of those cases as the same generic auth failure.
  usermod -U "$U" 2>/dev/null || passwd -u "$U" 2>/dev/null || true
  [ -f /etc/nologin ] && rm -f /etc/nologin 2>/dev/null || true
  chage -E "$EXPIRE_DAY" -I -1 -m 0 -M 99999 "$U" 2>/dev/null || true
  faillock --user "$U" --reset 2>/dev/null || true
  pam_tally2 --user "$U" --reset 2>/dev/null || true
  ensure_sshd_user_allowed "$U"

  local PASS_STATE
  PASS_STATE="$(passwd -S "$U" 2>/dev/null | awk '{print $2}' || true)"
  case "$PASS_STATE" in
    L|LK|NP)
      echo "ssh user $U is still locked or has no password (state: $PASS_STATE)" >&2
      return 1
      ;;
  esac

  if command -v python3 >/dev/null 2>&1; then
    if ! python3 - "$U" "$PASSWORD" 2>/dev/null <<'PY'
import sys
try:
    import crypt
    import spwd
except Exception:
    # Some Python builds hide these modules; password was already installed via
    # usermod/chpasswd, so skip only this extra verification in that case.
    raise SystemExit(0)

user, password = sys.argv[1], sys.argv[2]
shadow = spwd.getspnam(user).sp_pwdp
if not shadow or shadow.startswith(("!", "*")):
    raise SystemExit(2)
if crypt.crypt(password, shadow) != shadow:
    raise SystemExit(3)
PY
    then
      echo "password verification failed for $U" >&2
      return 1
    fi
  fi

  if command -v sshd >/dev/null 2>&1; then
    SSHD_EFFECTIVE="$(sshd -T -C user="$U",host=localhost,addr=127.0.0.1 2>/dev/null || true)"
    if printf '%s\n' "$SSHD_EFFECTIVE" | grep -q '^passwordauthentication no'; then
      echo "warning: sshd effective config still has PasswordAuthentication=no for $U" >&2
    fi
    if printf '%s\n' "$SSHD_EFFECTIVE" | grep -q '^kbdinteractiveauthentication no'; then
      echo "warning: sshd effective config still has KbdInteractiveAuthentication=no for $U" >&2
    fi
  fi

  # Per-user byte accounting via iptables owner match. `-m owner` only works
  # in OUTPUT, so we use CONNMARK to tag OUTPUT sockets and match reply
  # traffic in INPUT. Two counting chains: AS_ (server→client / user "tx"),
  # ASI_ (client→server / user "rx"). Multiple accepted SSH login names
  # (grvpn-<user> and legacy <user>) share the same accounting chain.
  UID_NUM="$(id -u "$U" 2>/dev/null || echo '')"
  if [ -n "$UID_NUM" ]; then
    CHAIN_OUT="AS_${USERNAME:0:20}"
    CHAIN_IN="ASI_${USERNAME:0:20}"
    # Derive a stable-ish mark from the UID (kept < 32-bit).
    MARK_HEX="$(printf '0x%x' $(( (UID_NUM & 0x7fffff) | 0x100000 )))"
    iptables -N "$CHAIN_OUT" 2>/dev/null || true
    iptables -C "$CHAIN_OUT" -j RETURN 2>/dev/null || iptables -A "$CHAIN_OUT" -j RETURN 2>/dev/null || true
    iptables -N "$CHAIN_IN"  2>/dev/null || true
    iptables -C "$CHAIN_IN"  -j RETURN 2>/dev/null || iptables -A "$CHAIN_IN"  -j RETURN 2>/dev/null || true
    # Remove stale/duplicate rules. Older installs appended counters after
    # broad ACCEPT rules or only marked connmark=0, which made usage freeze.
    while iptables -D OUTPUT -m owner --uid-owner "$UID_NUM" -j ACCEPT 2>/dev/null; do :; done
    while iptables -D OUTPUT -m owner --uid-owner "$UID_NUM" -j "$CHAIN_OUT" 2>/dev/null; do :; done
    while iptables -t mangle -D OUTPUT -m owner --uid-owner "$UID_NUM" -m connmark --mark 0x0 \
        -j CONNMARK --set-xmark "${MARK_HEX}/0xffffff" 2>/dev/null; do :; done
    while iptables -t mangle -D OUTPUT -m owner --uid-owner "$UID_NUM" \
        -j CONNMARK --set-xmark "${MARK_HEX}/0xffffff" 2>/dev/null; do :; done
    while iptables -D INPUT -m mark --mark "${MARK_HEX}/0xffffff" -j "$CHAIN_IN" 2>/dev/null; do :; done

    # Insert counters/marks first so no firewall ACCEPT can bypass accounting.
    iptables -I OUTPUT 1 -m owner --uid-owner "$UID_NUM" -j "$CHAIN_OUT" 2>/dev/null || true
    iptables -t mangle -I OUTPUT 1 -m owner --uid-owner "$UID_NUM" \
      -j CONNMARK --set-xmark "${MARK_HEX}/0xffffff" 2>/dev/null || true
    # Restore that mark on all inbound packets so INPUT can match.
    iptables -t mangle -C PREROUTING -j CONNMARK --restore-mark --mask 0xffffff 2>/dev/null \
      || iptables -t mangle -A PREROUTING -j CONNMARK --restore-mark --mask 0xffffff 2>/dev/null || true
    iptables -I INPUT 1 -m mark --mark "${MARK_HEX}/0xffffff" -j "$CHAIN_IN" 2>/dev/null || true
  fi

}

# Primary login shown in the panel: grvpn-<username>. Also keep/provision the
# plain username as a compatibility alias when safe, because many VPN tunnel
# apps/users still enter the panel username. Both names use the same password.
configure_login_user "$SYSUSER" 1 || exit 1
if [ "$LEGACY_SYSUSER" != "$SYSUSER" ]; then
  configure_login_user "$LEGACY_SYSUSER" 0 || true
fi

# ---- Networking guarantees for SSH-as-proxy --------------------------------
# The most common "SSH connects but no internet" symptom on a fresh VPS is
# ip_forward disabled, missing NAT MASQUERADE, or a firewall (ufw / fail2ban /
# cloud-init) that installed a FORWARD/OUTPUT DROP policy. Re-apply the
# essentials on every provision so a new account is always usable, without
# depending on setup_xray having been run recently.
{
  sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
  sysctl -w net.ipv6.conf.all.forwarding=1 >/dev/null 2>&1 || true

  # Bug 8 fix: only reset built-in policies to ACCEPT if the box's forwarding
  # path is actually broken. The old unconditional reset stomped on any
  # deliberately hardened firewall on every routine account add. Detect the
  # broken states we care about (a DROP/REJECT default on FORWARD, or
  # ip_forward off) and repair loudly; otherwise leave the operator's policy
  # alone.
  FORWARD_POLICY="$(iptables -L FORWARD -n 2>/dev/null | head -1 | grep -oE 'DROP|REJECT' || true)"
  IP_FWD="$(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo 0)"
  if [ -n "$FORWARD_POLICY" ] || [ "$IP_FWD" != "1" ]; then
    echo "repairing forwarding policy (was blocking VPN traffic: FORWARD=${FORWARD_POLICY:-ok} ip_forward=${IP_FWD})" >&2
    iptables -P INPUT ACCEPT   2>/dev/null || true
    iptables -P OUTPUT ACCEPT  2>/dev/null || true
    iptables -P FORWARD ACCEPT 2>/dev/null || true
  fi

  # NOTE: we intentionally do NOT insert a `-I OUTPUT 1 -j ACCEPT` for the SSH
  # user's UID here — that would short-circuit the AS_<user> accounting chain
  # (also on OUTPUT) and freeze usage counters at 0. Downstream DROP rules
  # from ufw/f2b are handled by the conditional repair block above.

  # NAT + FORWARD helpers on the default WAN interface (harmless if repeated).
  WAN_IF="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
  if [ -n "$WAN_IF" ]; then
    iptables -t nat -C POSTROUTING -o "$WAN_IF" -j MASQUERADE 2>/dev/null \
      || iptables -t nat -A POSTROUTING -o "$WAN_IF" -j MASQUERADE 2>/dev/null || true
    iptables -C FORWARD -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null \
      || iptables -I FORWARD 1 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
    iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null \
      || iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true
  fi
} 2>/dev/null || true

# Reload SSH so the banner change is picked up; never fatal.
systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true

echo "provisioned ssh user $SYSUSER for panel user $USERNAME (alias $LEGACY_SYSUSER, expires $EXPIRE_DAY)"
exit 0


