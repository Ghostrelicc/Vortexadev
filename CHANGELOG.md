# Changelog

Stable releases are available on [GitHub](https://github.com/Ghostrelicc/Vortexadev/releases).

## v1.1.0 — Easier accounts and safer profile changes

### Panel
- Create accounts in three steps. Set the limits, choose the connections, then pick the servers and routing.
- See which custom profiles belong to each node, and keep local settings when editing a global profile.
- Check routes before saving. Resolve a port conflict on an individual node by choosing another port or skipping that node.
- Send a custom GeoIP or GeoSite rule file to one or several nodes and see which nodes accepted it.

### Node update · 3.9.0
- Nodes check new routes before applying them. Invalid configurations leave the previous working setup in place.
- Compatible profiles can share managed Nginx ports. Exclusive use of a managed port is optional and requires confirmation. Removing the exclusive profile returns the port to Nginx.
- Nodes verify uploaded rule files before installing them and keep rule-file blocks active when an account has a panel site-block exception.
- Reliable profile delivery, more connection options, and better reports when a node cannot apply a change.

### Updating
Back up, update the panel with `reignovax update --stable`, then run `reignovax update-nodes`. Shared forwarding and rule-file uploads passed local checks. Verify exclusive port switching on a test node before using it on a live server.

[Full commit list](https://github.com/Ghostrelicc/Vortexadev/compare/v1.0.0...v1.1.0) · [Feedback and comments](https://github.com/Ghostrelicc/Vortexadev/issues) · [Telegram](https://t.me/reignovaxvpn)

## v1.0.0 — first public release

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
- Official-build verification runs silently: unofficial forks never update from
  an unofficial source and fall back to the official release
- The repository is public, so the installer no longer asks for a GitHub token
