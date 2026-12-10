#!/usr/bin/env bash
# Revoke an SSH user.
#
# Bug 10 fix: revoke used to unconditionally `pkill -KILL -u` and `userdel -r`
# both SYSUSER and LEGACY_SYSUSER. If a panel username collided with a real
# pre-existing Linux account (backup, deploy, monitor, …), revoking the VPN
# account would kill that user's processes and delete their home directory —
# and this can fire from unattended paths (expiry cron, auto-suspend).
#
# provision_ssh.sh already refuses to take over an unmanaged account by
# checking the passwd GECOS for "GRVPN panel". Mirror the same check here so
# revoke can only touch users the panel actually created. Namespaced
# `vortexa-*` / `grvpn-*` names are always ours by construction and skip the check.
set -euo pipefail
USER=${1:?}
SYSUSER="${SYSTEM_USERNAME:-${USER}}"
LEGACY_SYSUSER="${LEGACY_SYSTEM_USERNAME:-grvpn-${USER}}"

for U in "$SYSUSER" "$LEGACY_SYSUSER"; do
  id "$U" >/dev/null 2>&1 || continue
  if [[ "$U" != vortexa-* && "$U" != grvpn-* ]] && ! getent passwd "$U" | grep -q "GRVPN panel"; then
    echo "skipped unmanaged ssh alias $U" >&2
    continue
  fi
  pkill -KILL -u "$U" 2>/dev/null || true
  userdel -r "$U" 2>/dev/null || true
done
echo "revoked ssh user $SYSUSER for panel user $USER"
