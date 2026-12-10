from node.agent.services import limits


def test_firewall_ban_is_limited_to_dedicated_vpn_ports(monkeypatch):
    calls = []
    limits._blocked.clear()
    monkeypatch.setattr(limits, "_ensure_chain", lambda: True)
    monkeypatch.setattr(limits, "_sh", lambda cmd: calls.append(cmd) or 1)

    limits._block_ip("203.0.113.7", "account-1")

    added = [cmd for cmd in calls if "-A" in cmd]
    assert len(added) == 2
    assert all("--dports" in cmd and "22" not in cmd for cmd in added)
    assert all(cmd != ["iptables", "-A", limits.CHAIN, "-s", "203.0.113.7", "-j", "DROP"] for cmd in added)


def test_restore_replaces_orphaned_rules_with_persisted_bans(monkeypatch, tmp_path):
    state = tmp_path / "ip-limit-bans.json"
    state.write_text('[{"owner":"account-1","ip":"203.0.113.7","until":9999999999}]')
    calls = []
    limits._blocked.clear()
    limits._ban_until.clear()
    monkeypatch.setattr(limits, "BAN_STATE_FILE", state)
    monkeypatch.setattr(limits, "_ensure_chain", lambda: True)
    monkeypatch.setattr(limits, "_sh", lambda cmd: calls.append(cmd) or 1)

    limits._restore_bans()

    assert ["iptables", "-F", limits.CHAIN] in calls
    assert ("account-1", "203.0.113.7") in limits._ban_until


def test_ban_on_an_address_that_becomes_protected_is_lifted(monkeypatch, tmp_path):
    """The admin's own address (same NAT as a test device) must get the panel
    on port 443 back as soon as the panel marks it never-ban."""
    calls = []
    limits._blocked.clear()
    limits._ban_until.clear()
    limits._safe_ips.clear()
    monkeypatch.setattr(limits, "BAN_STATE_FILE", tmp_path / "bans.json")
    monkeypatch.setattr(limits, "_ensure_chain", lambda: True)
    monkeypatch.setattr(limits, "_local_ssh_peers", lambda: set())
    # -C fails (rule absent) so -A runs; -D succeeds once then reports gone.
    deleted = []
    def fake_sh(cmd):
        calls.append(cmd)
        if "-D" in cmd:
            if cmd in deleted:
                return 1
            deleted.append(cmd)
            return 0
        return 1
    monkeypatch.setattr(limits, "_sh", fake_sh)
    limits._ban_until[("account-1", "198.51.100.9")] = 9999999999.0
    limits._block_ip("198.51.100.9", "account-1")
    assert limits._blocked.get("198.51.100.9") == "account-1"

    limits.set_fleet_bans({}, minutes=10, safe_ips=["198.51.100.9"])

    assert "198.51.100.9" not in limits._blocked
    assert ("account-1", "198.51.100.9") not in limits._ban_until
    assert any("-D" in c and "198.51.100.9" in c for c in calls)


def test_ban_on_an_unprotected_address_stays(monkeypatch, tmp_path):
    limits._blocked.clear()
    limits._ban_until.clear()
    monkeypatch.setattr(limits, "BAN_STATE_FILE", tmp_path / "bans.json")
    monkeypatch.setattr(limits, "_ensure_chain", lambda: True)
    monkeypatch.setattr(limits, "_local_ssh_peers", lambda: set())
    monkeypatch.setattr(limits, "_sh", lambda cmd: 1)
    limits._ban_until[("account-1", "203.0.113.50")] = 9999999999.0
    limits._block_ip("203.0.113.50", "account-1")

    limits.set_fleet_bans({}, minutes=10, safe_ips=["198.51.100.9"])

    assert limits._blocked.get("203.0.113.50") == "account-1"
