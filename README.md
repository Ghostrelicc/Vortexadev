
<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/reignovax-wordmark.webp">
    <img src="docs/assets/reignovax-logo-light.png" alt="ReignovaX VPN" width="340">
  </picture>

  <h3>One Platform. Complete Control.</h3>

  <p>A modern, self-hosted VPN management platform.</p>

  <a href="https://t.me/reignovaxvpn">
    <img src="https://img.shields.io/badge/Telegram-Join%20Our%20Channel-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Join ReignovaX VPN on Telegram">
  </a>

  <br><br>

  <img src="https://img.shields.io/badge/Platform-Linux-64748B?style=flat-square&logo=linux&logoColor=white" alt="Linux">
  <img src="https://img.shields.io/badge/Deployment-Self%20Hosted-16A34A?style=flat-square" alt="Self Hosted">
  <img src="https://img.shields.io/badge/Architecture-AMD64%20%7C%20ARM64-2563EB?style=flat-square" alt="Architecture">

  <br><br>

  <a href="#install-the-panel">Installation</a> ·
  <a href="#features">Features</a> ·
  <a href="#panel-gallery">Screenshots</a> ·
  <a href="#community-and-support">Community</a> ·
  <a href="#documentation">Documentation</a>

</div>

---

# ReignovaX VPN

ReignovaX VPN is a self-hosted control panel for managing VPN servers, customer accounts, subscriptions, network infrastructure, and billing from a centralized dashboard.

The **panel** is where you sign in and manage your infrastructure. A **node** runs the VPN services that customers connect to.

Run everything on a single VPS or deploy multiple nodes across different regions to build your own VPN network.

## Panel Preview

![ReignovaX VPN Dashboard](docs/assets/reignovax-dashboard.png)

*Dashboard showing demo accounts, live connections, server nodes, and network traffic.*

[Explore more screenshots](#panel-gallery)

## Features

### Account & Subscription Management

- Centralized customer account management.
- Multi-node account assignments.
- Subscription and share links.
- Connection QR codes.
- Account expiration dates.
- Bandwidth quotas and traffic monitoring.
- Device and connection limits.
- Speed limits where supported.
- Live session monitoring.

### Supported VPN Protocols

| Protocol | Availability |
| --- | --- |
| VLESS | Supported |
| VMess | Supported |
| Trojan | Supported |
| SSH | Supported |
| SSH over WebSocket | Supported |
| ZiVPN | Supported |
| WireGuard | Optional |
| AmneziaWG | Optional |
| Telegram MTProto | Optional |

Supported Xray transports include:

- TCP TLS
- TCP REALITY
- WebSocket
- xHTTP
- gRPC

Transport availability depends on the selected protocol and node configuration.

### Server Fleet Management

- Centralized VPN node management.
- Node health and availability monitoring.
- Live connections and traffic statistics.
- CPU, RAM, and disk monitoring.
- Server performance benchmarks.
- Custom outbound configurations.
- Per-node routing.
- Remote node updates.
- Regional server deployments.

### Billing & Telegram Integration

- Subscription plans and packages.
- Automated Telegram sales.
- Customer wallets.
- Invoices and payment receipts.
- Manual payment review.
- Referral management.
- Customer support inbox.
- Purchased account management.

Billing and referral features are available in Advanced mode.

## Before You Install

Make sure your server meets the following requirements:

| Requirement | Recommendation |
| --- | --- |
| Operating System | Ubuntu or Debian |
| Virtualization | KVM or full virtual machine |
| CPU | 2 vCPUs or more |
| Memory | 2 GB RAM or more |
| Architecture | AMD64 or ARM64 |
| Network | Public IP or forwarded ports |
| Init System | systemd |
| Access | Root privileges |
| Domain | A domain with editable DNS records |

Additional memory or swap may be needed during the initial build. Size VPN nodes according to their expected network traffic.

Allow SSH on your management port and TCP ports 80 and 443 through your VPS provider firewall.

Port 80 is used by the default certificate challenge.

The installer and `reignovax update` try GitHub without a token. They ask for a read token if GitHub requires authentication for the repository.

## Supported Operating Systems

| Operating System or Environment | Support |
| --- | --- |
| Ubuntu and Debian | Recommended |
| Rocky Linux | Installer detects DNF or YUM |
| AlmaLinux | Installer detects DNF or YUM |
| CentOS Stream | Installer detects DNF or YUM |
| Oracle Linux | Installer detects DNF or YUM |
| Fedora | Installer detects DNF or YUM |
| Amazon Linux | Installer detects DNF or YUM |
| openSUSE | Installer detects Zypper |
| Arch Linux | Installer detects Pacman |
| KVM and QEMU | Suitable |
| Proxmox VM | Suitable |
| VMware and Hyper-V | Suitable |
| Bare Metal | Suitable |
| LXC, LXD, OpenVZ | May have restrictions |
| Standard Alpine Linux | Not recommended; uses OpenRC |

Package availability and optional VPN protocol support may vary between distributions.

A full virtual machine is recommended for VPN traffic nodes because restricted containers may prevent access to networking devices, firewall rules, and required ports.

### VPS Providers

ReignovaX VPN can be deployed on suitable Linux instances from providers including:

- Amazon Web Services
- Amazon Lightsail
- Google Cloud
- Microsoft Azure
- Oracle Cloud
- Hetzner
- DigitalOcean
- Vultr
- Contabo

Always check your provider's firewall or security group separately from the Linux firewall.

## Plan Your Domains

Configure your DNS records before installation.

Replace `example.com` with your actual domain.

| Domain Type | Example | DNS Target |
| --- | --- | --- |
| Panel Domain | `panel.example.com` | Panel VPS |
| Subscription Domain | `sub.example.com` | Panel VPS |
| Node RPC Domain | `sg01-rpc.example.com` | Node VPS |
| VPN Domain | `sg01-vpn.example.com` | Node VPS |
| Wildcard VPN Domain | `*.edge.example.com` | Serving VPN nodes |

### Panel Domain

The main administrative dashboard and panel API.

Example:

```text
panel.example.com
```

Dashboard URL:

```text
https://panel.example.com/dash/
```

### Node RPC Domain

The hostname used by the panel to communicate with a VPN node, push customer accounts, and retrieve server status.

Example:

```text
sg01-rpc.example.com
```

The node installer may refer to this field as `PANEL_DOMAIN`.

### VPN Domain

The hostname used for VPN traffic and TLS identity.

Example:

```text
sg01-vpn.example.com
```

Use a different hostname from the node RPC domain, even when both records point to the same VPS.

### Wildcard VPN Domain

When using wildcard certificates, enter the base domain in the installer.

Example:

```text
edge.example.com
```

The wildcard certificate covers hostnames such as:

```text
sg01.edge.example.com
de01.edge.example.com
us01.edge.example.com
```

Each concrete hostname must resolve to its respective VPN node.

Wildcard certificates require DNS-01 validation and supported DNS provider credentials.

### Subscription Domain

The public hostname customers use to open or import their VPN subscriptions.

Example:

```text
sub.example.com
```

You can also reuse the panel domain during installation.

### DNS Configuration

- Start with DNS-only A records and individual hostnames.
- Keep node RPC records DNS-only.
- Configure wildcard DNS-01 validation when required.
- Ensure direct TCP and UDP transports have reachable node addresses.
- Open the ports specified in generated connection profiles.

## Install the Panel

### Step 1 — Prepare Your VPS

Connect to your VPS using SSH.

Switch to the root user if necessary:

```bash
sudo -i
```

If curl is not installed on Ubuntu or Debian:

```bash
apt update && apt install -y curl ca-certificates
```

Point your panel domain to the VPS public IP before continuing.

### Step 2 — Run the Installer

Run the following command as root:

```bash
curl -fsSL https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh -o reignovax-install.sh && bash ./reignovax-install.sh
```

The installer is downloaded directly from the public GitHub repository and installs the latest **stable release** by default:

| Install from | Command |
| --- | --- |
| Latest stable release (default) | `bash ./reignovax-install.sh` |
| Latest `dev` branch code | `bash ./reignovax-install.sh --dev` |

A local checkout is used only when it is an **unmodified clone of the official repository** — the installer verifies the Git origin, a clean worktree and that `HEAD` is a published official commit. A rebranded fork or edited clone automatically installs the official release instead:

```bash
git clone https://github.com/Ghostrelicc/Vortexadev.git
cd Vortexadev
sudo bash backend/install.sh
```

Maintainers testing unpublished edits can set `REIGNOVAX_ALLOW_LOCAL=1`; passing `--stable` or `--dev` always fetches from GitHub.

For installations where you prefer to review the script before running it:

```bash
curl -fsSL https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh -o reignovax-install.sh
less reignovax-install.sh
bash ./reignovax-install.sh
```

### Step 3 — Configure Your Installation

Follow the interactive installation prompts:

1. Enter your panel domain.
2. Configure your administrator credentials.
3. Choose the subscription hostname for client links.
4. Provide a GitHub read token only if the repository requires authentication.
5. Optionally install a local VPN node on the same VPS.
6. Complete the installation.

The optional local node allows you to host the panel and VPN services on the same VPS.

### Step 4 — Access Your Dashboard

Open your panel in a web browser:

```text
https://panel.example.com/dash/
```

Replace `panel.example.com` with your configured domain.

Sign in using the administrator credentials created during installation.

### Step 5 — Verify Installation

Run the built-in health check:

```bash
reignovax doctor --check
```

## Add Another VPN Server

Deploy additional VPN nodes without installing another management panel.

1. Prepare a new Linux VPS.
2. Create DNS-only A records for the node RPC and VPN domains.
3. Point both records to the new VPS.
4. Open **Nodes → Add node** in the dashboard.
5. Enter the server address and hostnames.
6. Record the node agent port.
7. Open the node's **Install** action.
8. Copy the generated enrollment command.
9. Run the command as root on the new VPS.
10. Allow the node agent port from the panel and the required VPN client ports.
11. Confirm that the node appears online.
12. Create a test account and verify connectivity.

### Common UDP Ports

| Protocol | Default Port |
| --- | --- |
| ZiVPN | 5667 |
| WireGuard | 51820 |
| AmneziaWG | 51821 |

Actual listener ports may vary depending on your installed services and port availability.

Always refer to the generated connection profiles and displayed node agent port when configuring firewall rules.

## Create Your First Customer

1. Open **Nodes → Servers** and confirm your VPN node is online.
2. Open **Infrastructure → Connection profiles**.
3. Select your node and review its available connection profiles.
4. Navigate to **Customers → Accounts**.
5. Create a new customer account.
6. Select the desired VPN protocol.
7. Assign one or more VPN nodes.
8. Configure the account expiry, data quota, and supported limits.
9. Open the account detail page.
10. Copy a connection profile or subscription link.
11. Import the configuration into a compatible VPN client.
12. Verify the connection under **Overview → Live sessions**.

## Telegram Sales Integration

ReignovaX VPN includes Telegram-based customer sales and subscription management.

To configure automated sales:

1. Create a subscription plan.
2. Select the supported VPN protocols.
3. Assign the VPN nodes included in the plan.
4. Configure your Telegram bot.
5. Configure the payment settings.
6. Perform a test purchase.
7. Review the payment under **Payments**.
8. Verify the subscription under **Purchased accounts**.

Complete a test purchase before accepting real customer payments.

## Panel Gallery

The following screenshots contain demonstration accounts, server information, and payment receipts.

### Dashboard

![ReignovaX Dashboard](docs/assets/reignovax-dashboard.png)

Monitor your VPN infrastructure, customer accounts, network traffic, and live sessions from a centralized dashboard.

### Customer Accounts

![ReignovaX Account Management](docs/assets/reignovax-accounts.webp)

Manage customer accounts, filter by protocol, review bandwidth usage, configure limits, and track expiration dates.

### Node Fleet

![ReignovaX Node Fleet](docs/assets/reignovax-nodes.webp)

Monitor server availability, regional infrastructure, CPU usage, memory utilization, storage, and network performance.

### Payment Management

![ReignovaX Payment Management](docs/assets/reignovax-payments.webp)

Review customer payment receipts, approve or reject payments, and manage purchased subscriptions.

## Command Line Management

ReignovaX includes command-line utilities for maintaining your VPN infrastructure.

| Command | Description |
| --- | --- |
| `reignovax doctor --check` | Check panel health |
| `reignovax logs` | View service logs |
| `reignovax backup` | Create a backup |
| `reignovax update` | Update the management panel to the latest stable release |
| `reignovax update --dev` | Switch the panel to the latest `dev` build |
| `reignovax update --stable` | Return the panel to the stable release channel |
| `reignovax node status` | Check managed node status |
| `reignovax update-nodes` | Update managed VPN nodes |

## Update and Troubleshoot

### Update the Panel

```bash
reignovax update            # latest stable release (default)
reignovax update --dev      # latest dev branch build (test VPS)
reignovax update --stable   # switch back to the stable release channel
```

Public installations start on the stable channel. `dev` is for test VPSes. A
panel installed from a local checkout reports the `local` channel and is not
moved by GitHub updates until you switch channels explicitly.

### Update VPN Nodes

```bash
reignovax update-nodes
```

### Check Node Status

```bash
reignovax node status
```

### Create a Backup

```bash
reignovax backup
```

Create a backup before performing updates, maintenance, or reinstallations.

### Reinstall While Retaining Data

Create a backup:

```bash
reignovax backup
```

Download and run the installer with the `--keep-data` option:

```bash
curl -fsSL https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh -o reignovax-install.sh && bash ./reignovax-install.sh --keep-data
```

### View Service Logs

```bash
reignovax logs
```

### Check System Health

```bash
reignovax doctor --check
```

## Troubleshooting

### The Dashboard Opens but VPN Connections Fail

- Confirm that the connection profile points to the correct node.
- Verify that the required VPN listener ports are open.
- Check the provider firewall and Linux firewall.
- Confirm that the VPN domain resolves correctly.
- Verify that the selected protocol is running.

A working dashboard does not necessarily mean VPN traffic is reachable.

### VPN Node Remains Offline

- Verify the node RPC domain.
- Check the configured node agent port.
- Confirm that the panel can reach the node.
- Review provider firewall rules.
- Inspect service logs before retrying enrollment.

### SSL Certificate Remains Pending

- Verify that the domain resolves to the correct IP address.
- Ensure TCP port 80 is reachable for HTTP-01 validation.
- Check DNS provider credentials for DNS-01 validation.
- Verify wildcard challenge records when applicable.

### The Panel Is Not Responding

Run:

```bash
reignovax logs
reignovax doctor --check
```

Review the reported errors before restarting or reinstalling services.

## Security Recommendations

- Use strong administrator credentials.
- Prefer SSH key-based authentication.
- Restrict administrative ports where possible.
- Restrict node RPC access to trusted panel addresses.
- Keep VPN node services and the panel updated.
- Create regular backups.
- Never expose administrator credentials or enrollment secrets.
- Keep Telegram bot tokens and payment credentials private.
- Review installation scripts before executing them as root.

## Documentation

| Resource | Description |
| --- | --- |
| [Installation Guide](docs/installation.md) | Detailed installation instructions |
| [Deployment & Rollback](DEPLOY.md) | Deployment and recovery procedures |
| [Compatibility](docs/compatibility.md) | Operating system and environment compatibility |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and solutions |
| [Security](docs/security.md) | Security and deployment recommendations |

## Community and Support

Join the official ReignovaX VPN Telegram channel for project announcements, release updates, and installation information.

<div align="center">

  <a href="https://t.me/reignovaxvpn">
    <img src="https://img.shields.io/badge/Telegram-ReignovaX%20VPN-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="ReignovaX VPN Telegram">
  </a>

  <p>
    <a href="https://t.me/reignovaxvpn">@reignovaxvpn</a>
  </p>

</div>

If you encounter a problem, include your operating system, relevant error messages, and installation details when requesting assistance.

Never share passwords, private keys, bot tokens, or other sensitive credentials publicly.

## Responsible Usage

ReignovaX VPN is designed for legitimate network management, private connectivity, and authorized VPN deployments.

Users and administrators are responsible for complying with applicable laws and hosting provider policies.

---

<div align="center">

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/reignovax-wordmark.webp">
    <img src="docs/assets/reignovax-logo-light.png" alt="ReignovaX VPN" width="220">
  </picture>

  <h3>Connect Beyond Limits.</h3>

  <p>Speed · Privacy · Freedom</p>

  <a href="https://t.me/reignovaxvpn">
    <img src="https://img.shields.io/badge/Join%20Our%20Community-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Join Telegram">
  </a>

  <br><br>

  <sub>ReignovaX VPN — One Platform. Complete Control.</sub>

</div>
