# Changelog

Stable releases are available on [GitHub](https://github.com/Ghostrelicc/Vortexadev/releases).

## v1.6.4 - Official ZiVPN installer, assignment fix, subscription redesign

### Fixed
- ZiVPN node assignments no longer disappear: scope lookups match every account identity alias (`id`, `accountUuid`, `uuid`, `username`) case-insensitively, a non-empty assignment always beats a stale empty entry, and fleet scope merges no longer let an empty browser snapshot de-assign nodes. Single-account saves now persist `assignedNodeIds` and mirror node scope with merge semantics, so account delivery stays aligned with the selected nodes.
- Account edits and bulk creation keep node selections stable.

### Changed
- ZiVPN is provisioned by running the official `zahidbd2/udp-zivpn` installer scripts verbatim (`zi.sh` for amd64, `zi2.sh` for arm64, `uninstall.sh` for removal) on fresh installs, protocol installs/reinstalls, panel local-node installs and existing nodes during node updates. A minimal PATH shim keeps `apt-get upgrade` from upgrading the OS, the installer receives a random disabled sentinel password, and the configured listen port plus panel-managed account passwords are restored after reinstall. Legacy `grvpn-zivpn.service` units and the `REIGNOVAX_ZIVPN` NAT chain are retired automatically.
- The account page, account summaries, connection list and subscription page now match the ZiVPN app's actual server-address + password model; Obfs and port-range cards, badges and instructions were removed. Each server offers **Copy host**, **Copy app link** (`zivpn://HOST@PASSWORD`) and password reveal/copy.
- Subscription page redesigned with a compact hero, tighter spacing and a 1040px content column, plus a dedicated ZiVPN setup card that shows only the server address and password (inline for one server, a compact list for several).
- Panel ZiVPN setup/teardown scripts locate the shared official-installer helper and allow 600s for installer downloads/package updates.

### Node update - 3.17.0
- New installs and existing nodes converge to the official ZiVPN layout: official binary, `zivpn.service` unit, RSA-4096 certificate, kernel buffers and idempotent `6000:19999 -> listener` UDP DNAT rule, with the old unit and redirect chain removed.

### Updating
Back up, update the panel with `reignovax update --stable`, then run `reignovax update-nodes`.

## v1.6.3 - ZiVPN app connectivity fix

### Added
- ZiVPN app guidance on the account page and subscription page: Host, UDP password, built-in Obfs (`hu``hqb`c`) and UDP port range (`6000-19999`), plus a per-server **Copy app link** (`zivpn://HOST@PASSWORD`) for the app's import field.
- ZiVPN listener reports now distinguish a missing or invalid node config (`Listener unavailable`) from a node that has not checked in yet.
- Per-account ZiVPN delivery failures are surfaced separately in node push results instead of failing the whole node sync.

### Fixed
- ZiVPN accounts created in the panel now connect from the ZiVPN app: installer, service manager and agent health checks open UDP `6000-19999` and redirect that range to the configured ZiVPN listener (default UDP `5667`).
- Creating or updating a ZiVPN account reconciles the daemon password list immediately, including on the panel's local node.
- Subscription and account profiles now emit the raw `zivpn://HOST@PASSWORD` link the app imports, with the server's direct address and the correct obfs/port range instead of the panel host and a URL-encoded link.
- Nodes whose ZiVPN config is missing or invalid no longer advertise a dead endpoint.
- ZiVPN firewall rules survive restarts and are re-applied every minute; stale redirect rules are cleaned up when ZiVPN is turned off or removed.

### Improved
- Saving the fleet OBFS value stores it on nodes without restarting live ZiVPN connections (the bundled server always uses its built-in Salamander key).
- Connection rows, account summaries and the ZiVPN settings card show the port range and obfs the app actually uses.
- Node push confirmations now handle partial failures across SSH, ZiVPN, Xray, WireGuard and MTProto planes.

### Node update - 3.16.0
- Nodes open and redirect the ZiVPN app's `6000-19999` UDP range to the configured listener, report missing/invalid ZiVPN configs as not ready, and store OBFS changes without restarting clients.

### Updating
Back up, update the panel with `reignovax update --stable`, then run `reignovax update-nodes`.

## v1.6.2 - Midnight Indigo console polish and ZiVPN fixes

### Panel
- Midnight Indigo visual system across the console: matte flat surfaces without gradient, sheen or blur chrome, shared border-contrast tokens, a consistent type scale, light/dark parity, reduced-motion and RTL support.
- Server cards rebuilt: country flag in a fixed 4:3 frame, a single seven-cell metric strip (CPU, RAM, Disk, Users, Traffic, Live NIC, Uptime), status-tinted offline and maintenance states, inline warning strips, and per-interface live NIC rates.
- Providers can attach existing nodes and edit provider/plan assignment from the node dialog.
- Activity-log and wallet-log tables align their columns consistently.
- ZiVPN fixes: trial accounts send their generated UDP password and keep Xray-plane limits zeroed; bulk creation from a plan no longer reintroduces limits on ZiVPN accounts; node delivery and counting treat ZiVPN as explicit-assignment only, matching the server pusher; connection-profile gap explanations recognize ZiVPN nodes.

### Updating
Back up and update the panel with `reignovax update --stable`. No node update is required (nodes stay on 3.15.0).

## v1.6.1 - Transport parity, plan-driven account creation, notification inbox

### Panel
- Account creation: "Create with plan" builds the account from a chosen plan (no limit or expiry prompts; plan protocols, node scope and defaults apply) while "New account" keeps manual overrides. Connection options (custom profiles, flow, client options, routing overrides, CDN endpoints) are flattened inline instead of hidden in collapsed sections.
- Notification inbox with severity (Critical / Warning / Info) in the header bell, alongside server alerts, pending payments and unread support. Errors and warnings from actions go to the inbox instead of side toasts; success toasts only show for creates, bulk actions, exports and clipboard copies (plus undo actions). Server-side critical alerts toast once after login; alert rule incidents feed the inbox.
- Online account dots glow across accounts, detail pages, connections, nodes, dashboard, users and badges.
- Xray connection profiles: full FinalMask editing in shared and outbound directions (client-only masks are projected for links), externalProxy fronting fans out one connection profile per front, QUIC hop parameters, ECH socket/server options, HTTP/2 and xHTTP uplink tuning, additional socket-option strategies and system/network selectors.
- Xray transport options editor and validator updated to match the new schema.
- Console fixes: dashboard fleet health spans its full row without squeezing traffic/account-health cards or causing page-level horizontal scroll; the sticky header fully covers scrolled content; the accounts directory protocol column fits single-line badges without overlapping expiry and only the table scrolls on narrow screens; solid color protocol badges (VLESS blue, Telegram Proxy cyan, neutral fallback) are shared across the panel.

### Node update - 3.15.0
- Nodes accept and validate the extended FinalMask, externalProxy, ECH, HTTP/2, QUIC and socket-option transport objects.

### Updating
Back up, update the panel with `reignovax update --stable`, then run `reignovax update-nodes`.
## v1.6.0 — Xray protocol settings and richer profile options

### Panel
- Protocols → Xray tab: a panel-wide Xray settings card (sniffing mode and destinations, VLESS Vision/testseed/flow suppression, TLS minimum/maximum version, cipher suites, curve preferences, session resumption, reject-unknown-SNI, master key logs, REALITY fallback upload/download limits, and socket options including custom sockopt). Saved settings push to every node and generated links and subscriptions follow the same rules.
- Config profile maker: per-profile VLESS flow suppression and testseed, TLS maximum version/cipher suites/master key log/curve preferences/client system-root toggle, REALITY master key log and fallback limits, and the full socket-option suite (TCP no-delay, multipath TCP, max segment, SO_MARK, TPROXY, penetrate, IPv6-only, interface, dialer proxy, domain strategy, trusted X-Forwarded-For, custom sockopt JSON). Advanced sections stay visible instead of being hidden behind collapsed details.
- Bulk account creator: VLESS flow selector (XTLS Vision, or Vision skipping UDP/443) applied to every created account.
- Online account dots glow while connected.
- Admin giveaways are hidden from the storefront.
- Telegram support button no longer errors in the Basic edition.
- Console improvements: multi-language interface, table export menu, scheduled reports, alert rule engine, audit-log diff view, offline snapshot, and timezone-aware dashboard layout.

### Node update — 3.14.0
- Nodes apply panel-wide Xray settings as defaults and per-profile settings as overrides on both built-in and custom inbounds.
- Global flow suppression keeps links, subscriptions, and inbounds in agreement so Vision-tagged links always match a real listener.
- The full 3x-ui-style settings surface: sniffing (fakedns included), VLESS testseed, TLS/REALITY security, and socket options with custom sockopt.

### Updating
Back up, update the panel with `reignovax update --stable`, then run `reignovax update-nodes`.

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
