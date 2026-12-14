# Autoscript Backend (VPS side)

Everything in this folder is deployed to the VPS by `install.sh`. Lovable
does not run this code — it runs on your server behind Nginx.

## Layout

- `install.sh` — one-shot installer (English). Prompts for domain, TLS mode,
  admin credentials, DB path. Issues certs with acme.sh, installs xray + ssh-ws,
  sets up systemd units, deploys the agent and the web UI bundle.
- `agent/` — FastAPI Python agent (the API the web UI talks to).
- `nginx/` — Nginx templates for the panel vhost + the SSH-WS `/` upgrade.
- `systemd/` — unit files.
- `scripts/` — thin bash wrappers around existing account logic (create user,
  set tc speed limit, revoke, etc). The agent shells out to these.

## Install (on a fresh Ubuntu 22.04+ VPS)

```
bash <(curl -fsSL https://raw.githubusercontent.com/<you>/<repo>/main/backend/install.sh)
```

The installer uses the latest stable GitHub Release by default; add `--dev` for
the latest `dev` branch code, or run this file from a checkout to install that
working tree.

You will be asked for:

1. Panel domain (e.g. `panel.example.com`)
2. Admin username + password for the web panel
3. Subscription hostname for client links
4. Telegram bot token / admin chat ID (optional)
5. A GitHub read token, only if the repository requires authentication
6. Whether to install a local node on the same VPS

The same TLS cert is symlinked into xray so VMess/VLESS/Trojan and the panel
all share one fullchain. Cloudflare WARP / Zero Trust are **not** installed
and are actively purged if found from an older install.

## Self-update

Updates are CLI-only (`reignovax update`); the web UI cannot trigger them.
The CLI fetches the stable release tag (`--dev` for the `dev` branch), records
saved local source changes, checks out the build, rebuilds the web panel with
Node 22, executes migrations, then restarts `autoscript-agent`,
`autoscript-web`, `autoscript-bot`, `autoscript-ssh-ws` and `nginx`. A panel
installed from a local checkout reports the `local` channel and is not moved
until an explicit `reignovax update --stable` or `--dev`.

## Ops: fail2ban / public /sub/ hardening

- Check the panel jail: `fail2ban-client status autoscript-panel`
- Unban yourself: `fail2ban-client set autoscript-panel unbanip <ip>`
  (nginx flood jail: `fail2ban-client set nginx-limit-req unbanip <ip>`)
- Never get banned again: add your static IP/CIDR to `PANEL_TRUSTED_IPS`
  (comma-separated) in `/etc/autoscript/agent.env`, then
  `systemctl restart autoscript-agent`. Trusted IPs log `panel-gate-skip`
  instead of `panel-gate-reject`, which the jail filter does not match.
- The `[autoscript-panel]` jail is intentionally forgiving (`maxretry=8`,
  `findtime=15m`) so an admin retry burst during a load spike cannot ban you;
  `[sshd]` and `[nginx-limit-req]` keep the stricter defaults.
- Public `/sub/{token}/data` payloads are cached in-process for
  `SUB_DATA_CACHE_TTL` seconds (default 60) — set it to `0` in
  `agent.env` to disable while debugging stale usage numbers.
- `autoscript-agent` / `autoscript-web` run under `CPUQuota=150%` and
  `MemoryMax=512M` so no panel bug can starve `sshd` again. An OOM kill
  self-heals via `Restart=on-failure` / `RestartSec=3`.
- Do NOT add `--workers` to uvicorn in `autoscript-agent.service`: the /sub/
  concurrency caps, per-IP rate limiter and payload cache are per-process.

After changing the units: `systemctl daemon-reload && systemctl restart autoscript-agent autoscript-web`
