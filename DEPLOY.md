# Deploy and rollback

These steps apply to the systemd installation at /opt/autoscript. Use a staging panel with the same storage profile first.

## Deploy

1. On the VPS run `sudo -i`, then `cd /opt/autoscript`.
2. Save the current commit with `git rev-parse HEAD | tee /root/autoscript-rollback-commit`.
3. Run `vortexa backup` and record the archive path. Keep a matching PostgreSQL snapshot if the scale profile is enabled.
4. Run `vortexa update`. It backs up the current state before updating the checkout.
5. Run `vortexa doctor --check` and `systemctl is-active autoscript-agent autoscript-web nginx`.
6. Sign in, check Nodes and Accounts, and verify an account reaches each node you select.
7. Update SSH nodes to agent 3.0.0 during a maintenance window and reissue SSH profiles. The current format is `newbarnd-username`. Confirm a canary can sign in on each upgraded node before publishing its profiles.

## Rollback

Run these commands from a root shell. Use the matching database backup if reverting a schema change. Restoring it discards writes made after that backup.

```bash
cd /opt/autoscript
vortexa maintenance on
systemctl stop autoscript-web autoscript-agent
git checkout --detach "$(cat /root/autoscript-rollback-commit)"
bun install --frozen-lockfile
bun run build
/opt/autoscript/backend/.venv/bin/pip install -r backend/agent/requirements.txt
install -m 755 backend/cli.sh /usr/local/bin/vortexa
systemctl start autoscript-agent autoscript-web
nginx -t && systemctl reload nginx
vortexa maintenance off
vortexa doctor --check
```

If SSH nodes were upgraded, restore their previous agent and SSH profiles in the same maintenance window. For a data rollback, stop every service that writes to the database and use the installer's documented restore flow with the recorded archive and matching database snapshot. Keep the restored agent.env so paired nodes retain their credentials.
