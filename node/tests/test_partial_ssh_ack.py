"""One SSH account the OS refuses must not hold back every other account.

Before 2.33.2 a single failed Linux account made the node refuse to
acknowledge the whole revision, so the panel showed every pushed account on
that node as "not confirmed" forever.
"""
from unittest.mock import patch

from agent import heartbeat as hb
from agent.services import enforce, ssh, xray, zivpn


def _apply(tmp_path, failed, failed_routes=None):
    users = {
        "ssh": [
            {"username": "alice", "accountId": "a1", "password": "x"},
            {"username": "bob", "accountId": "b1", "password": "y"},
        ],
        "xray": [],
        "zivpn": [],
    }
    hb._users_rev[0] = "old"
    hb._users_failed[0] = {}
    with (
        patch.object(hb, "_last_user_set", [None]),
        patch.object(hb, "_known_ssh", set()),
        patch.object(hb, "_known_ssh_ids", {}),
        patch.object(hb, "_known_xray_ids", {}),
        patch.object(hb, "_known_zivpn_ids", {}),
        patch.object(hb, "USERS_REV_FILE", tmp_path / "users.rev"),
        patch.object(hb, "_save_user_set"),
        patch.object(hb, "_save_identity"),
        patch.object(hb, "_prune_user_ledger"),
        patch.object(enforce, "publish_gate"),
        patch.object(enforce, "set_account_map"),
        patch.object(enforce, "apply_resets", return_value=[]),
        patch.object(enforce, "filter_active", side_effect=lambda rows: (list(rows), {})),
        patch.object(enforce, "note_blocked", return_value=[]),
        patch.object(xray, "apply_users"),
        patch.object(zivpn, "apply_users"),
        patch.object(ssh, "apply_users", return_value=failed),
        patch.object(ssh, "remove_users"),
        patch("agent.services.system_policy.apply"),
        patch("agent.services.warp.pending_ssh_routes", return_value=failed_routes or []),
        patch("agent.services.limits.set_users"),
    ):
        hb._apply_user_set_unlocked(users, "new-rev")


def test_failed_ssh_account_is_reported_and_revision_still_acknowledged(tmp_path):
    _apply(tmp_path, ["bob"])
    assert hb._users_rev[0] == "new-rev"
    assert hb._users_failed[0] == {"ssh": ["bob"]}


def test_clean_apply_clears_failure_report(tmp_path):
    _apply(tmp_path, [])
    assert hb._users_rev[0] == "new-rev"
    assert hb._users_failed[0] == {}


def test_unverified_warp_route_is_retried_without_holding_other_accounts(tmp_path):
    _apply(tmp_path, [], ["alice"])
    assert hb._users_rev[0] == "new-rev"
    assert hb._users_failed[0] == {"ssh": ["alice"]}
