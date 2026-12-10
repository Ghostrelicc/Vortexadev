"""Permanent node-side network tuning for high-throughput VPN traffic.

The installer runs the same commands during first install. Keeping them here
lets panel-triggered updates/rebuilds re-apply the tuning to existing nodes so
new releases do not require a full reinstall.
"""
from __future__ import annotations

import os
import pathlib
import shutil
import subprocess

SYSCTL = """# managed by autoscript-node — overwritten by update/rebuild
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.rmem_max = 134217728
net.core.wmem_max = 134217728
net.core.rmem_default = 1048576
net.core.wmem_default = 1048576
net.core.optmem_max = 262144
net.ipv4.tcp_rmem = 4096 1048576 134217728
net.ipv4.tcp_wmem = 4096 1048576 134217728
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 250000
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_syncookies = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_max_tw_buckets = 1440000
net.ipv4.tcp_fastopen = 3
net.ipv4.tcp_mtu_probing = 1
net.ipv4.tcp_slow_start_after_idle = 0
net.ipv4.tcp_no_metrics_save = 1
net.ipv4.tcp_adv_win_scale = 1
net.ipv4.tcp_moderate_rcvbuf = 1
net.ipv4.tcp_timestamps = 1
net.ipv4.tcp_sack = 1
net.ipv4.tcp_dsack = 1
net.ipv4.ip_local_port_range = 10240 65000
net.ipv4.tcp_keepalive_time = 120
net.ipv4.tcp_keepalive_intvl = 20
net.ipv4.tcp_keepalive_probes = 3
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.netfilter.nf_conntrack_max = 1048576
fs.file-max = 1048576
fs.inotify.max_user_instances = 8192
"""


def _run(cmd: list[str], timeout: int = 20) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()
    except Exception as e:  # noqa: BLE001
        return 1, str(e)


def _write(path: str, body: str, details: list[str]) -> bool:
    """Best-effort config write.

    Containers / hardened hosts mount /etc (or parts of it) read-only. That is
    not a fatal condition: the runtime sysctl + tc tuning still applies, only
    persistence across reboot is lost. Never let it abort startup.
    """
    p = pathlib.Path(path)
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body)
        return True
    except OSError as e:
        details.append(f"skipped {path} ({e.strerror or e})")
        return False


def apply() -> dict:
    """Apply high-throughput defaults. Safe to call repeatedly."""
    if os.geteuid() != 0:
        return {"ok": False, "detail": "root required"}
    details: list[str] = []
    for mod in ("tcp_bbr", "ifb", "sch_htb", "act_mirred"):
        _run(["modprobe", mod], 10)
    _write("/etc/modules-load.d/autoscript-bbr.conf", "tcp_bbr\n", details)
    _write("/etc/modules-load.d/autoscript-shaping.conf", "ifb\nsch_htb\nact_mirred\n", details)
    _write("/etc/sysctl.d/99-autoscript-node.conf", SYSCTL, details)
    code, out = _run(["sysctl", "--system"], 60)
    details.append("sysctl applied" if code == 0 else f"sysctl warnings: {out[-500:]}")


    # Route initcwnd/initrwnd improves first-RTT ramp and is not persistent, so
    # re-apply every update/rebuild/agent start where possible.
    if shutil.which("ip"):
        cwnd = os.environ.get("SHAPE_INITCWND", "40")
        routes = _run(["ip", "route", "show", "default"], 10)[1].splitlines()
        for line in routes:
            parts = line.split()
            if parts and parts[0] == "default" and "initcwnd" not in parts:
                _run(["ip", "route", "change", *parts, "initcwnd", cwnd, "initrwnd", cwnd], 10)

    # Make process limits permanent for Xray and the agent without replacing
    # operator-owned unit files.
    # Keep resource limits in a dedicated drop-in. Xray's 99-autoscript-tuning
    # file also carries its runtime user, capabilities, and log-path repair;
    # overwriting that file here reverted Xray to the upstream `nobody` user
    # after every agent update and made access.log fail with EACCES.
    for unit in ("xray.service", "autoscript-node.service"):
        _write(
            f"/etc/systemd/system/{unit}.d/90-autoscript-limits.conf",
            "[Service]\nLimitNOFILE=1048576\nLimitNPROC=65535\n",
            details,
        )

    _run(["systemctl", "daemon-reload"], 20)
    return {"ok": True, "detail": "; ".join(details)}
