# Compatibility

The installer detects distribution, package manager, CPU architecture and hypervisor at
runtime and adapts package names, the Node.js 22 source and the firewall backend.

## Operating systems

| Family | Supported | Package manager | Firewall |
|---|---|---|---|
| Debian | 11 / 12 / 13, Raspberry Pi OS | `apt` | UFW |
| Ubuntu | 20.04 / 22.04 / 24.04 LTS, Mint, Pop!_OS, Kali | `apt` | UFW |
| RHEL | 8 / 9, Rocky, AlmaLinux, CentOS Stream, Oracle | `dnf` / `yum` | firewalld |
| Fedora | 38+ | `dnf` | firewalld |
| Amazon Linux | 2023 | `dnf` | firewalld |
| SUSE | Leap / Tumbleweed, SLES 15 | `zypper` | firewalld |
| Arch | Arch, Manjaro, EndeavourOS | `pacman` | UFW / nftables |
| Alpine | 3.19+ (systemd images) | `apk` | nftables / iptables |

Architectures: **x86_64/amd64** and **aarch64/arm64** (ARM builds `better-sqlite3` from
source automatically); `armv7` works for nodes.

## Virtualization

| Platform | Panel | Node | Notes |
|---|---|---|---|
| KVM / QEMU, Proxmox VE | Full | Full | Recommended |
| VMware, Xen, Hyper-V, VirtualBox | Full | Full | |
| Bare metal | Full | Full | |
| AWS, GCP, Azure, Oracle, Hetzner, DigitalOcean, Vultr, Contabo | Full | Full | |
| LXC / LXD / Proxmox CT | Full | Full | Needs privileged container with `NET_ADMIN` |
| OpenVZ 7 / Virtuozzo | Limited | Limited | Host kernel blocks tc/BBR |
| Docker | Limited | Limited | Not recommended for the data plane |

On container platforms the installer prints the detected virtualization and degrades
kernel-level steps (shaping, BBR, iptables persistence) instead of aborting.
