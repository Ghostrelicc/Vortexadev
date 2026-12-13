<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/reignovax-wordmark.webp">
    <img src="docs/assets/reignovax-logo-light.png" alt="ReignovaX VPN" width="340">
  </picture>
</div>

# ReignovaX VPN

ReignovaX VPN is a self-hosted control panel for managing VPN servers, customer accounts, subscriptions, and billing. The **panel** is where you sign in and manage the fleet. A **node** runs the VPN services that customers connect to. You can run both on one VPS or add separate nodes.

[Install the panel](#install-the-panel) · [Plan your domains](#plan-your-domains) · [See the panel](#panel-preview) · [Troubleshoot](#update-and-troubleshoot)

## Panel preview

![ReignovaX VPN panel overview showing accounts, live connections, nodes, and traffic](docs/assets/reignovax-dashboard.png)

*Dashboard with demo data.* [More panel screenshots](#panel-gallery)

## Before you install

- Start with a clean Linux VPS with a working systemd installation, root access, and a public IP or forwarded ports. A full KVM VPS running Ubuntu or Debian is the recommended starting point.
- For a small panel, start with 2 vCPUs, 2 GB of RAM, and disk space for the build, database, and backups. Allow extra memory or swap for the initial build. Size VPN nodes for the traffic they will carry.
- Have a domain you can edit. For a self-hosted panel, use a fine-grained GitHub token scoped to the private repository with **Contents: Read-only**. Use the token only on a VPS you control. See [source access and GitHub credentials](docs/security.md#source-access-and-github-credentials).
- In the VPS provider firewall, allow SSH on your management port and TCP 80 and 443 for the panel. Port 80 is used by the default certificate challenge.

## Which VPS and operating systems can I use?

| Setup | Support |
| --- | --- |
| **Ubuntu and Debian** | Recommended for the panel and nodes. Install on a current systemd image. |
| **Rocky Linux, AlmaLinux, CentOS Stream, Oracle Linux, Fedora, Amazon Linux** | The installers detect `dnf` or `yum`. Availability of packages and optional VPN protocols depends on the image. |
| **openSUSE and Arch-based distributions** | The installers recognize `zypper` and `pacman`. Use an image running systemd. |
| **KVM, QEMU, Proxmox VM, VMware, Hyper-V, and bare metal** | Suitable when the guest controls its networking and firewall. Choose an `amd64` or `arm64` image for the broadest protocol availability. |
| **LXC, LXD, OpenVZ, and containers** | Host restrictions can prevent VPN services from opening devices, ports, or firewall rules. A full VM is the safer choice for a traffic node. |

AWS and Lightsail, Google Cloud, Azure, Oracle Cloud, Hetzner, DigitalOcean, Vultr, and Contabo are examples of providers where you can choose a suitable Linux VPS. Check the instance firewall or security group separately from the Linux firewall. Standard Alpine images use OpenRC, while the installers require systemd.

## Plan your domains

Use the example names as a pattern and replace `example.com` with your own domain.

| Installer or panel label | Example | What it does | DNS target |
| --- | --- | --- | --- |
| **Panel domain / direct domain** | `panel.example.com` | Admin dashboard and panel API. Sign in at `https://panel.example.com/dash/`. | Panel VPS |
| **Node panel domain / RPC domain** | `sg01-rpc.example.com` | A single hostname the panel uses to manage a node, push accounts, and read its status. In the node installer this field may be called `PANEL_DOMAIN`. | That node’s VPS |
| **VPN domain / single Root VPN domain** | `sg01-vpn.example.com` | The hostname used for the node’s VPN traffic and TLS identity. Use a different name from the node RPC domain, even when both records point to the same IP. | That node’s VPS |
| **Wildcard Root VPN domain** | `edge.example.com` | The base name entered when you choose **Wildcard root**. The resulting certificate covers names such as `sg01.edge.example.com` under `*.edge.example.com`. The concrete hostname still needs to resolve to the appropriate node. | VPN host records point to their serving nodes |
| **Subscription domain** | `sub.example.com` | The public website where customers open or import subscriptions. The installer can reuse the panel domain. | Panel VPS |

Start with single hostnames and DNS-only `A` records. For a wildcard certificate, use the installer’s DNS-01 option and the credentials for your DNS provider. Keep node RPC DNS-only. Direct transports such as raw TCP TLS, TCP REALITY, and UDP need a reachable node address and the ports shown in the generated profile.

## Install the panel

1. Point the panel domain at the panel VPS. If you want a separate subscription domain, create its record before running the installer.
2. SSH into the VPS and open an interactive root shell. Run the following commands. Enter your read-access GitHub token when prompted.

```bash
read -r -s -p "GitHub read token: " GITHUB_TOKEN
printf '\n'
export GITHUB_TOKEN
printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" | curl -fsS --header @- \
  https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh \
  -o reignovax-install.sh && bash ./reignovax-install.sh
unset GITHUB_TOKEN
```

3. Enter the panel domain and admin credentials, then choose where subscription links are hosted. Choose the optional **local node** if this same VPS should carry VPN traffic. Have its separate RPC and VPN hostnames ready.
4. Open `https://panel.example.com/dash/` using your real panel domain. Sign in and confirm the panel is reachable with `reignovax doctor --check`.

## Add another VPN server

1. Create DNS-only `A` records for the node’s RPC and VPN hostnames. Both should point to the new VPS.
2. In the panel, open **Nodes → Add node** and enter the node’s address and hostnames. Record the agent port and use the node’s **Install** action to get its enrollment command.
3. Run the generated command as root on that node. Allow the agent port from the panel in the provider firewall, along with the client ports for the services you enabled.
4. Wait for the node to show online. Create a test account, assign it to the node, and connect using that node’s subscription profile.

Node listener ports can vary with the installed protocols and port availability. Use the generated client profiles and the node’s displayed agent port when setting firewall rules. Common UDP defaults are **5667** for ZiVPN, **51820** for WireGuard, and **51821** for AmneziaWG.

## Set up your first customer

1. Open **Nodes → Servers** and confirm the node is online. In **Infrastructure → Connection profiles**, choose that node to review the built-in profiles and any custom configurations.
2. Open **Customers → Accounts** and create an account. Choose its protocol, assign the nodes it can use, and set an expiry and any limits you need.
3. Open the account detail page and copy a connection profile or subscription link. Import it into a compatible client and test each node assigned to the account.
4. Open **Overview → Live sessions** to check whether the connection appears and that traffic is recorded for the account.

For automated Telegram sales, create a plan with its own protocol and node selection, then configure the bot and its payment settings. Run one test purchase before opening sales. Review the payment under **Payments** and the resulting subscription under **Purchased accounts**.

## Features

- **Accounts and subscriptions** with node assignments, QR codes, share links, expiry dates, and data, device, and speed limits where the protocol supports them.
- **VPN services** including VLESS, VMess, Trojan, SSH, SSH over WebSocket, and ZiVPN. Optional node services include WireGuard, AmneziaWG, and Telegram MTProto. Xray transports include TCP TLS, REALITY, WebSocket, xHTTP, and gRPC depending on the protocol.
- **Fleet monitoring and routing** with node health, sessions, usage, benchmarks, custom outbounds, and per-node routing.
- **Billing and Telegram** with plans, invoices, wallets, payment review, referrals, and a support inbox. Billing and referral features are available in Advanced mode.

## Panel gallery

These screenshots use demo accounts, servers, and payment receipts.

### Accounts

![ReignovaX VPN account directory with protocol filters, expiry, device limits, speed limits, and bandwidth](docs/assets/reignovax-accounts.webp)

Filter by protocol, find customers by name or Telegram ID, and check quota and expiry before opening an account.

### Node Fleet

![ReignovaX VPN Node Fleet showing regional availability, server metrics, and benchmark controls](docs/assets/reignovax-nodes.webp)

Check which servers are online and inspect CPU, RAM, and disk usage. Run a benchmark from the fleet view or open a server for more detail.

### Payments

![ReignovaX VPN payment review with pending receipts and approve, hold, and reject actions](docs/assets/reignovax-payments.webp)

Review Telegram purchase receipts and approve, hold, or reject payments. Open **Purchased accounts** to see the subscriptions associated with those purchases.

## Update and troubleshoot

| Command | Purpose |
| --- | --- |
| `reignovax doctor --check` | Check panel health. |
| `reignovax logs` | Inspect service logs. |
| `reignovax backup` | Create a backup before maintenance. |
| `reignovax update` | Update the panel. |
| `reignovax node status` | List managed nodes and their status. |
| `reignovax update-nodes` | Update the managed nodes. |

Use updates for an existing installation. For a reinstall that must retain accounts and settings, make a backup and use the installer’s `--keep-data` option.

- **The panel opens but a VPN profile fails.** Confirm that the profile points to the intended node and that the provider firewall allows its exact port and transport. A working dashboard only confirms the panel route is reachable.
- **A node stays offline.** Check the node’s RPC hostname, agent port, and firewall access from the panel before retrying enrollment.
- **A panel certificate stays pending.** Check the domain’s DNS records and port 80 reachability for HTTP-01. For a wildcard, check the DNS-01 provider credentials and challenge record.

[Deployment and rollback](DEPLOY.md) · [Installation details](docs/installation.md) · [Compatibility notes](docs/compatibility.md) · [Troubleshooting](docs/troubleshooting.md)
