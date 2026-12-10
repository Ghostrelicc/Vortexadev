from node.agent.services import limits


def test_panel_box_never_firewall_blocks(monkeypatch):
    blocked = []
    monkeypatch.setattr(limits, "_panel_on_box", lambda: True)
    monkeypatch.setattr(limits, "_is_protected", lambda ip: False)
    monkeypatch.setattr(limits, "_block_ip", lambda ip, o: blocked.append(ip))
    monkeypatch.setattr(limits, "_kill_ssh", lambda *a: None)
    monkeypatch.setattr(limits, "_ban_minutes", [10])
    limits._enforce_device_ban("acc1", "203.0.113.9", "node")
    assert blocked == []
    assert ("acc1", "203.0.113.9") not in limits._ban_until
