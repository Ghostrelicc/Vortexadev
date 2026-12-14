# 📜 Changelog

All notable changes to ReignovaX VPN. This project follows
[semantic versioning](https://semver.org): `patch` = fixes, `minor` = new or changed
behaviour, `major` = breaking panel↔node contract.

Only **published releases** are installable — `vortexa update` never installs
individual commits.

---

## v1.0.0 — first public release

📄 Full notes: [`docs/releases/v1.0.0.md`](docs/releases/v1.0.0.md) · node agent `3.0.14`

### ✨ Added
- Multi-node VPN control panel: accounts, nodes, traffic, routing, billing and a
  Telegram storefront in one console
- Accounts for SSH / SSH-WS, VMess, VLESS, Trojan and ZiVPN with expiry, quota and
  device limits, QR codes, share links and subscription URLs
- Unlimited nodes with a signed-heartbeat agent, per-node health and traffic, and
  fleet-wide config, routing, blocklist and banner pushes
- Outbounds: Direct, Cloudflare WARP (auto-registered with `wgcf`) and custom Xray URIs
- Business layer: plans, invoices, wallets, coupons, redeem codes, referrals, profit
  reporting, QR payments and multi-currency
- Telegram bot for self-service purchase/renewal/trial and admin alerts
- Customizable SSH banner with live preview and per-user / per-node variables
- Backups, alerts, audit log and in-panel system logs
- `vortexa` admin CLI: status, version, update, update-nodes, restart, repair, logs,
  backup, set-domain, set-port, set-path, maintenance, uninstall
- Installer support for Debian/Ubuntu, RHEL/Rocky/Alma/Fedora, SUSE, Arch and Alpine
  on amd64 and arm64, with hypervisor detection and graceful degradation on containers

### 🔖 Release-based installs
- The installer resolves the latest published GitHub release and checks out that exact
  tag; `PANEL_VERSION=vX.Y.Z` pins any other released version
- The installed release is printed at the end of install and saved to
  `/etc/autoscript/panel-credentials.txt`
- `vortexa version` reports installed vs. latest release

### 🏗️ Architecture
- Nginx terminates TLS on :443 and proxies to uvicorn over plain HTTP on loopback with
  keepalive; the API is no longer exposed on a public port
- Edge caching for build output and static assets, `no-store` everywhere else
- Cloudflare real-IP restoration built into the panel vhost
- Panel path defaults to `/dash`

### 🔒 Security
- SSH panel accounts are tunnel-only — no shell, no sftp, no remote commands
- Fail2ban, secret panel path and root-only credential storage by default
- Official-build verification: unofficial forks are flagged and refused updates
- The repository is public, so the installer no longer asks for a GitHub token
