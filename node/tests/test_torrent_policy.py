"""Torrent blocking is decided per node by the panel; default is allow."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from agent.services import system_policy as sp  # noqa: E402
from agent.services import torrent_policy as tp  # noqa: E402
from agent.services import xray_config  # noqa: E402


def _string_rules(calls):
    return [c for c in calls if "--string" in c and "torrent" in c]


def _run_policy(policy, users):
    calls = []
    sp._has = lambda b: b in ("iptables", "ip6tables")
    sp._run = lambda args, timeout=8: calls.append(list(args)) or True
    sp._sh = lambda cmd, timeout=15: calls.append(["sh", cmd]) or True
    applied = sp.apply(policy, users)
    return applied, calls


def test_node_switch_off_allows_torrents_even_for_flagged_accounts():
    applied, calls = _run_policy({"blockTorrent": False}, [{"blockTorrent": True}])
    assert applied["torrent"] is False
    assert _string_rules(calls) == []


def test_node_switch_on_blocks_accounts_that_follow_the_node():
    applied, calls = _run_policy({"blockTorrent": True}, [{"blockTorrent": True}])
    assert applied["torrent"] is True
    assert _string_rules(calls)


def test_allow_torrents_and_unlock_all_accounts_stay_exempt_when_node_blocks():
    policy = {"blockTorrent": True}
    assert tp.user_blocked({"blockTorrent": False}, policy) is False
    assert tp.user_blocked({"blockTorrent": True, "unlockAll": True}, policy) is False
    assert tp.user_blocked({"blockTorrent": True}, policy) is True


def test_older_panel_without_switch_keeps_per_account_behaviour():
    assert tp.user_blocked({"blockTorrent": True}, {}) is True
    assert tp.user_blocked({"blockTorrent": False}, {}) is False


def _bt_rules(cfg):
    return [r for r in cfg["routing"]["rules"] if r.get("protocol") == ["bittorrent"]]


def test_xray_has_no_bittorrent_rule_when_node_allows():
    users = [{"protocol": "vless", "uuid": "11111111-1111-1111-1111-111111111111",
              "accountId": "vless-a", "username": "a", "blockTorrent": True}]
    assert _bt_rules(xray_config.build(users, {"blockTorrent": False})) == []
    assert _bt_rules(xray_config.build(users, {"blockTorrent": True}))
