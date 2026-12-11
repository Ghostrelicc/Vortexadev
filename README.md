<div align="center">

<img src="docs/assets/vortexa-hero.png" alt="GRVPN Vortexa - multi-node VPN control panel" width="100%">

<br>

<img src="public/vortexa-logo.png" alt="Vortexa logo" width="88">

# ⚡ GRVPN Vortexa

### One panel. Every server. All your VPN users. 🌍

**The control panel for people who sell and run VPN access — accounts, servers, traffic, and billing in one fast dark console.**

[![Documentation](https://img.shields.io/badge/📚%20Docs-docs.ghostrelic.com-6c47ff?style=for-the-badge)](https://docs.ghostrelic.com/)
[![Telegram](https://img.shields.io/badge/💬%20Community-@vortexagrvpn-229ED9?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/vortexagrvpn)

</div>

---

## 🖥️ See it

<div align="center">

<img src="docs/assets/screenshot-dashboard.png" alt="Vortexa dashboard: live fleet, online users and traffic" width="100%">

<sub>**Dashboard** — your whole fleet, live users and traffic at a glance</sub>

<br><br>

<table>
<tr>
<td width="50%"><img src="docs/assets/screenshot-accounts.png" alt="Vortexa accounts list" width="100%"><br><sub><b>Accounts</b> — every user, protocol, expiry and quota in one list</sub></td>
<td width="50%"><img src="docs/assets/screenshot-account-detail.png" alt="Vortexa account detail with usage and speed" width="100%"><br><sub><b>Account detail</b> — usage history, live speed, devices and configs</sub></td>
</tr>
</table>

<br>

<table>
<tr>
<td width="33%"><img src="docs/assets/screenshot-nodes.png" alt="Vortexa fleet of servers" width="100%"><br><sub><b>Servers</b> — health, load, protocol mix and update badges</sub></td>
<td width="33%"><img src="docs/assets/screenshot-node-detail.png" alt="Vortexa single server detail" width="100%"><br><sub><b>Server detail</b> — NIC speed, sessions, services and live logs</sub></td>
<td width="33%"><img src="docs/assets/screenshot-billing.png" alt="Vortexa billing and wallet" width="100%"><br><sub><b>Billing</b> — plans, invoices, wallets, coupons and referrals</sub></td>
</tr>
</table>

</div>


---

## 🚀 Why Vortexa

| | | |
|---|---|---|
| 🌐 **Unlimited servers** | 👥 **Unlimited accounts** | 📊 **Real usage, measured on the server** |
| One command adds a VPS to your fleet | Any protocol combo, one form | Not estimated — counted where the traffic runs |
| 💳 **Built-in billing** | 🤖 **Telegram storefront** | 🛡️ **Blocking & routing** |
| Plans, invoices, wallets, coupons, referrals | Users buy and renew in chat | Ads, adult, torrents, WARP, custom outbounds |

---

## 🔌 Protocols

| Protocol | Status | Best for |
|---|---|---|
| **SSH** | ✅ Ready | Classic tunnel clients, injectors |
| **SSH-WS** | ✅ Ready | Restricted networks, CDN-friendly |
| **VMess** | ✅ Ready | Broad app support |
| **VLESS** | ✅ Ready | Lightweight, high throughput |
| **Trojan** | ✅ Ready | Traffic that must look like plain HTTPS |
| **ZiVPN** | ✅ Ready | UDP-based mobile clients |
| **stunnel** | ✅ Ready | TLS wrapping for anything above |

Every account can carry one protocol or all of them — you just tick boxes. Each
server can serve a different mix, and the panel tracks who lives where. 🧠

---

## ✨ Core features

| Area | What you get |
|---|---|
| 👥 **Accounts** | Create in seconds, bulk create, any protocol combo, per-account server scope |
| 📱 **Configs** | QR codes, share links, app-ready configs, auto-updating subscriptions |
| ⏳ **Limits** | Expiry dates, data caps, speed caps, device limits, auto-suspend and renew |
| 📈 **Monitoring** | Live online users, IPs, per-node sessions, hour/day/week/month/all-time history |
| 🌍 **Fleet** | Node health, NIC usage, benchmarks, maintenance, per-node protocol mix |
| 💳 **Billing** | Plans, invoices, wallets, coupons, redeem codes, gifts, referrals |
| 🤖 **Bot** | Telegram purchase, renewal and admin alerts |
| 🔐 **Security** | Secret panel path, per-server TLS, blocklists, full audit log |
| 🎨 **Branding** | Custom SSH banner and post-login server message with rich layout |

### 🛡️ Multi-device (IP limit) policy

Settings → **IP Limit Enforcement Policy** now controls exactly what happens when an
account is used from more devices than it is allowed:

| Setting | Meaning |
|---|---|
| **Enforcement Action** | Warn / instant suspend / warn-then-suspend |
| **Violation Grace Time** | Cooldown between strikes |
| **Device Ban Duration** | How long a surplus device stays firewalled on the node before it may reconnect — default **10 minutes**, never permanent |
| **Never-Ban IP Allowlist** | Extra addresses that are recorded but never blocked |

Admin safety is enforced automatically: the IPs you use for the panel, any live SSH
session to the panel or a node, and your own node hosts are **never** banned. A
violation from one of those addresses is still recorded and its account sessions are
killed, but no `iptables` DROP is installed — an IP-limit strike can never lock you
out of your own server. When a node loses contact with the panel it falls back to
per-node enforcement with the same rules: record, kill that account's sessions from
the offending IP, and ban that IP for the configured window only.

> The panel screenshots above are captured from a live deployment. After applying
> this update, re-capture `docs/assets/screenshot-dashboard.png` and add
> `docs/assets/screenshot-ip-policy.png` from your own panel's Settings tab.

---


## 💻 Compatibility

### Operating systems

| Family | Versions | Package manager | Firewall |
|---|---|---|---|
| Debian | 11 / 12 / 13, Raspberry Pi OS | `apt` | UFW |
| Ubuntu | 20.04 / 22.04 / 24.04 LTS, Mint, Pop!_OS, Kali | `apt` | UFW |
| RHEL family | 8 / 9, Rocky, AlmaLinux, CentOS Stream, Oracle | `dnf` / `yum` | firewalld |
| Fedora | 38+ | `dnf` | firewalld |
| Amazon Linux | 2023 | `dnf` | firewalld |
| SUSE | Leap / Tumbleweed, SLES 15 | `zypper` | firewalld |
| Arch | Arch, Manjaro, EndeavourOS | `pacman` | UFW / nftables |
| Alpine | 3.19+ (systemd images) | `apk` | nftables / iptables |

Architectures: **x86_64 / amd64** and **aarch64 / arm64**; `armv7` works for nodes.

### Virtualization

| Platform | Panel | Node | Notes |
|---|---|---|---|
| KVM / QEMU, Proxmox VE | ✅ Full | ✅ Full | Recommended |
| VMware, Xen, Hyper-V, VirtualBox | ✅ Full | ✅ Full | |
| Bare metal | ✅ Full | ✅ Full | |
| AWS, GCP, Azure, Oracle, Hetzner, DigitalOcean, Vultr, Contabo | ✅ Full | ✅ Full | |
| LXC / LXD / Proxmox CT | ✅ Full | ✅ Full | Privileged container with `NET_ADMIN` |
| OpenVZ 7 / Virtuozzo | ⚠️ Limited | ⚠️ Limited | Host kernel blocks tc / BBR |
| Docker | ⚠️ Limited | ⚠️ Limited | Not recommended for the data plane |

**Minimum box:** 1 CPU · 1 GB RAM · root access · ports 22 / 80 / 443 open.

---

## 🚀 Install

Point an `A` record for your panel address at the VPS, then run as root:

```bash
export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx
bash <(curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh)
```

It asks four things — hostname, admin username and password, whether this box
also carries VPN traffic, and (optional) Telegram bot details. ☕

Reinstalling on a box that already ran it?

```bash
./uninstall.sh --yes
./install.sh --fresh
```

---

## 🔄 Updates

| | |
|---|---|
| 🔔 **Panel** | Tells you when a newer version exists — `reignovax update` |
| 🖱️ **Servers** | Show an **Update available** badge — `reignovax update-nodes` |
| 🧩 **Your data** | Accounts, usage history and settings are never touched |

**Current server (node) version: `2.3.0`.** Every server reports its own version
to the panel; anything older than this shows an **Update available** badge.

| Version | What changed on your servers |
|---|---|
| **2.3.0** | Service logs open instantly instead of failing with a timeout |
| 2.2.0 | Idle servers stopped counting panel traffic as VPN traffic |
| 2.1.0 | Servers keep their identity when renamed — usage history stays attached |
| 2.0.0 | Clean identity rebuild (reinstall required) |

---

## 🧰 Commands

| Command | What it does |
|---|---|
| `reignovax` | 📋 Menu |
| `reignovax status` | 💚 Health check |
| `reignovax update` | ⬆️ Update the panel |
| `reignovax update-nodes` | 🌐 Update every server |
| `reignovax doctor` | 🩺 Fix panel reachability |
| `reignovax backup` | 💾 Snapshot config + database |
| `reignovax set-domain` | 🌍 Change the panel address |
| `reignovax reset-pass` | 🔑 New admin password |
| `reignovax uninstall` | 🧹 Remove everything |

---

<div align="center">

### 📚 Everything else lives in the docs

## [**docs.ghostrelic.com**](https://docs.ghostrelic.com/)

[![Read the docs](https://img.shields.io/badge/Read%20the%20full%20documentation-docs.ghostrelic.com-6c47ff?style=for-the-badge&logo=readthedocs&logoColor=white)](https://docs.ghostrelic.com/)

<sub>💬 Questions? Join <a href="https://t.me/vortexagrvpn">@vortexagrvpn</a> on Telegram.</sub>

</div>
