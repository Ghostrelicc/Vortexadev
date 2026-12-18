<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/reignovax-wordmark.webp">
    <img src="docs/assets/reignovax-logo-light.png" alt="ReignovaX VPN" width="340">
  </picture>
  <p>Self-hosted VPN management for one server or a fleet.</p>
  <p>
    <a href="#install-the-panel">Install</a> ·
    <a href="#features">Features</a> ·
    <a href="#panel-gallery">Screenshots</a> ·
    <a href="https://github.com/Ghostrelicc/Vortexadev/releases/latest">Stable release</a> ·
    <a href="https://t.me/reignovaxvpn">Telegram</a>
  </p>
</div>

# ReignovaX VPN

Install the panel on a Linux VPS, sign in, and create an account using the built-in connection profiles. Set the expiry, data quota, and speed limits, choose a server, and send the customer a subscription link or QR code. The panel offers a ready-to-copy enrollment command whenever you need to add another server.

The **panel** is your dashboard. **Nodes** are the servers customers connect to. You can run both on one VPS and add regional nodes later while managing everything from the same dashboard.

![ReignovaX dashboard with node health, sessions and usage](docs/assets/reignovax-dashboard.png)

## Features

| What you want to do | What ReignovaX provides |
| --- | --- |
| Get customers connected quickly | Built-in profiles, a three-step account form, subscription links, and QR codes |
| Manage every server in one place | Node enrollment, multi-node account assignments, health checks, live sessions, and traffic statistics |
| Set limits for each customer | Expiry, data quotas, device limits, and upload or download caps where supported |
| Customize how customers connect | Global profiles, settings for individual nodes, route checks before saving, and advanced Xray controls in the same editor |
| Control where traffic goes | Per-node routing, WARP and custom outbounds, site blocks, and GeoIP or GeoSite rule files |
| Sell and support subscriptions | Telegram storefront, customer wallets, manual payment review, invoices, referrals, and a support inbox |
| Keep the service running | Node status, logs, backups, and guided updates |

### Protocols

| Service | Connections |
| --- | --- |
| Xray | VLESS, VMess, and Trojan. Transport choices include TCP, WebSocket, HTTPUpgrade, gRPC, and xHTTP. TLS and REALITY availability depends on the selected transport and node. |
| SSH | Direct SSH and SSH over WebSocket |
| ZiVPN | UDP VPN |
| Optional services | WireGuard, AmneziaWG, and Telegram MTProto |

## Install the panel

For a first installation, use an **Ubuntu or Debian VPS** with **systemd**, root access, a public address, and a domain you can configure. Start with **2 vCPUs and 2 GB of RAM**. The build may need extra memory or swap. ReignovaX supports AMD64 and ARM64. A full VM is recommended for VPN nodes.

### 1. Set up DNS

| Name | Example | Where it points |
| --- | --- | --- |
| Panel domain | `panel.example.com` | The VPS running the dashboard |
| Subscription domain | `sub.example.com` | The panel VPS. You can reuse the panel domain. |
| Node RPC domain | `sg01-rpc.example.com` | The node VPS. The panel uses this address to manage the node. |
| VPN domain | `sg01-vpn.example.com` | The node VPS. Customers connect to this address. |

Start with DNS-only records and keep node RPC records DNS-only. Open your management SSH port and the panel's TCP ports 80 and 443 in the VPS firewall. Port 80 is used by the default certificate challenge. Follow each node's setup screen for its management and customer ports. Wildcard VPN certificates require DNS validation. [Detailed installation guide](docs/installation.md)

### 2. Run the guided installer

Open an interactive root shell on your VPS. If `curl` is missing on Ubuntu or Debian, install it with `apt update && apt install -y curl ca-certificates`. Then run:

```bash
curl -fsSL https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh -o reignovax-install.sh
bash ./reignovax-install.sh
```

The installer uses the latest published stable release. It prompts for domains, administrator credentials, and whether to install the first VPN node on the same VPS. The public repository is available without a GitHub token. For a test VPS, use `bash ./reignovax-install.sh --dev`.

### 3. Sign in and make a test connection

1. Open your dashboard at the URL printed by the installer, such as `https://panel.example.com/dash/`.
2. Confirm the node is online under **Nodes → Servers**.
3. Go to **Customers → Accounts** and select **New account**.
4. Enter the credentials and limits, choose the connection profiles, then pick the nodes and routing.
5. Open the saved account and copy its subscription link or scan its QR code from a compatible client. Check **Live sessions** after connecting.

## Add another VPN server

Open **Nodes → Add node**, enter the new server's hostnames, and use its **Install** action. Run the generated command as root on the new VPS. When the node appears online, it can be assigned to accounts from the existing panel.

## Edit connection profiles

The built-in profiles are ready to use. To customize them, open **Infrastructure → Connection profiles** and choose **Global profiles** or a specific node. Global edits apply to inherited settings, and a node keeps its explicit overrides.

Use **Check routes** before saving a custom profile. If a global port conflicts on a node, enter an alternative port or skip that node. Compatible WebSocket, HTTPUpgrade, and xHTTP profiles can share a managed Nginx port. Exclusive use of a managed public port requires confirmation and pauses Nginx services on that port until the profile is disabled or removed.

Under **Routing & outbounds → Advanced Xray rule sets**, upload custom rule files to the chosen nodes and check each result. Per-account site exceptions apply to the panel site blocklist. Rule-file blocks continue to apply. [Advanced profile guide](docs/connection-profiles.md)

## Update and maintain

| Task | Command |
| --- | --- |
| Check installation health | `reignovax doctor --check` |
| Create a backup | `reignovax backup` |
| Update to the latest stable release | `reignovax update --stable` |
| Update a test panel from `dev` | `reignovax update --dev` |
| Update VPN nodes | `reignovax update-nodes` |

Back up before updating and keep the panel and nodes on compatible versions. [Deployment and rollback](DEPLOY.md) · [CLI reference](docs/cli.md)

## Panel gallery

| Customer accounts | Server fleet |
| --- | --- |
| ![Account management](docs/assets/reignovax-accounts.webp) | ![Node health and management](docs/assets/reignovax-nodes.webp) |

![Payment review and billing](docs/assets/reignovax-payments.webp)

## Documentation

- [Installation and domains](docs/installation.md)
- [Compatibility and VPS requirements](docs/compatibility.md)
- [Advanced Xray profiles and rule files](docs/connection-profiles.md)
- [Billing and Telegram](docs/billing.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Security](docs/security.md)
- [Release history](CHANGELOG.md)

## Community and support

Get release announcements on [Telegram](https://t.me/reignovaxvpn). For feedback and release comments, use [GitHub Issues](https://github.com/Ghostrelicc/Vortexadev/issues). Include the panel version, node version, and the relevant error. Keep credentials and subscription links out of public reports.
