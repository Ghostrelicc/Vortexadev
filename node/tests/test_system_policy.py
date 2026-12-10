"""Dual-stack enforcement: every policy rule must exist on IPv4 AND IPv6."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.services import system_policy as sp  # noqa: E402


def _capture(monkey_calls):
    def _run(args, timeout=8):
        monkey_calls.append(list(args))
        return True
    return _run


def _install(calls):
    sp._has = lambda b: b in ("iptables", "ip6tables")
    sp._run = _capture(calls)
    sp._sh = lambda cmd, timeout=15: calls.append(["sh", cmd]) or True


def test_policy_is_mirrored_on_both_stacks():
    calls = []
    _install(calls)
    out = sp.apply(
        {"ports": {"tcp": ["25"], "udp": []},
         "blockedDomains": ["example.com"],
         "dns": {"primary": "1.1.1.1", "blockDoh": True}},
        [{"blockTorrent": True}],
    )
    assert out["families"] == ["iptables", "ip6tables"]
    flat = [" ".join(c) for c in calls]
    for binary in ("iptables", "ip6tables"):
        assert any(f"{binary} -A AUTOSCRIPT_POLICY -p tcp -m multiport --dports 25" in f for f in flat)
        assert any(f"{binary} -A AUTOSCRIPT_POLICY" in f and "example.com" in f for f in flat)
        assert any(f"{binary} -A AUTOSCRIPT_POLICY" in f and "BitTorrent" in f for f in flat)
    # v4 resolver -> DNAT on v4, port 53 rejected on v6 so it can't be dodged.
    assert any("iptables -t nat -A AUTOSCRIPT_POLICY -p udp --dport 53" in f and "DNAT" in f for f in flat)
    assert any("ip6tables -A AUTOSCRIPT_POLICY -p udp --dport 53" in f and "DNAT" not in f for f in flat)
    # v6 DoH resolvers are the v6 list, not the v4 one.
    assert any("2606:4700:4700::1111" in f for f in flat)


def test_allowlist_drops_on_ipv6_too():
    calls = []
    _install(calls)
    out = sp.apply_panel_allowlist(8443, ["203.0.113.7"])
    assert out["ok"]
    flat = [" ".join(c) for c in calls]
    assert any("ip6tables -A AUTOSCRIPT_CTRL -p tcp --dport 8443 -j DROP" in f for f in flat)
    assert any("iptables -A AUTOSCRIPT_CTRL -p tcp --dport 8443 -s 203.0.113.7 -j ACCEPT" in f for f in flat)
    # v4 literal must never be handed to ip6tables.
    assert not any("ip6tables" in f and "203.0.113.7" in f for f in flat)


def test_server_replies_and_loopback_bypass_policy_before_any_block():
    """The panel box runs a local node: its own web replies must never hit the
    torrent string match (page bundles contain "torrent"/"tracker")."""
    calls = []
    _install(calls)
    sp.apply({"ports": {"tcp": ["25"], "udp": []}}, [{"blockTorrent": True}])
    for binary in ("iptables", "ip6tables"):
        rules = [" ".join(c) for c in calls if c[:3] == [binary, "-A", "AUTOSCRIPT_POLICY"]]
        reply = rules.index(f"{binary} -A AUTOSCRIPT_POLICY -m conntrack --ctdir REPLY -j RETURN")
        lo = rules.index(f"{binary} -A AUTOSCRIPT_POLICY -o lo -j RETURN")
        first_block = next(i for i, r in enumerate(rules) if "REJECT" in r or "DROP" in r)
        assert reply < first_block and lo < first_block
