from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MAIN = (ROOT / "backend/agent/main.py").read_text(encoding="utf-8")
CLI = (ROOT / "backend/cli.sh").read_text(encoding="utf-8")
INSTALL = (ROOT / "backend/install.sh").read_text(encoding="utf-8")
PURGE = (ROOT / "backend/scripts/purge.sh").read_text(encoding="utf-8")
PROVISION_PROGRESS = (ROOT / "src/components/node-provision-progress.tsx").read_text(encoding="utf-8")
NODES_PAGE = (ROOT / "src/routes/_authed.nodes.tsx").read_text(encoding="utf-8")
NODE_DETAIL = (ROOT / "src/routes/_authed.nodes_.$id.tsx").read_text(encoding="utf-8")
GLOBAL_MAP = (ROOT / "src/components/global-infra-map.tsx").read_text(encoding="utf-8")
CANVAS_MAP = (ROOT / "src/components/map/canvas-world-map.tsx").read_text(encoding="utf-8")
NODE_SYNC = (ROOT / "src/lib/node-sync.server.ts").read_text(encoding="utf-8")
APPLY_SETTINGS = (ROOT / "backend/scripts/apply_settings.sh").read_text(encoding="utf-8")


def test_tanstack_only_mutation_routes_are_proxied_without_api_stripping():
    assert 'p == "/api/public/usage-reset"' in MAIN
    assert 'r"/api/nodes/[^/]+/push-users"' in MAIN
    # Account delivery + scope/config tooling live only in the TanStack server.
    assert 'r"/api/accounts/[^/]+/push-users"' in MAIN
    assert 'r"/api/nodes/[^/]+/scope-report"' in MAIN
    assert 'r"/api/nodes/[^/]+/resync-config"' in MAIN
    assert 'p == "/api/public/master-user-usage"' in MAIN
    assert 'p == "/api/public/ownership-log"' in MAIN


def test_scope_report_query_string_does_not_affect_gateway_route_matching():
    # FastAPI/Starlette exposes request.scope["path"] without the query string.
    # Keep matching that path, then let _proxy_frontend append ?only=excluded.
    assert 'p = scope.get("path", "")' in MAIN
    assert 'r"/api/nodes/[^/]+/scope-report"' in MAIN
    assert 'target += ("&" if "?" in target else "?") + request.url.query' in MAIN


def test_node_hourly_buckets_carry_physical_nic_bytes():
    # The NIC usage cards read wire counters only (no VPN payload fallback),
    # so the durable hourly table must store and serve them.
    assert "nic_rx INTEGER NOT NULL DEFAULT 0" in MAIN
    assert "def _accrue_node_nic_hourly" in MAIN
    assert '"nicRxBytes": int(r["nic_rx"] or 0)' in MAIN


def test_username_purge_does_not_validate_an_absent_node_id():
    assert 'node_id = _node_slug(raw_node_id) if str(raw_node_id).strip() else ""' in MAIN


def test_node_updater_reads_the_namespaced_durable_registry():
    assert "panel:kv:nodes.v1" in CLI
    assert 'kv.get("panel:kv:nodes.v1")' in CLI


def test_server_owned_user_push_reads_namespaced_fleet_and_scopes():
    assert '"panel:kv:nodes.v1"' in NODE_SYNC
    assert '"panel:kv:accountScopes.v1"' in NODE_SYNC


def test_declining_local_node_removes_only_stale_local_row_and_reprints_url():
    assert 'r.get("id") != "local-01"' in INSTALL
    assert 'ok "Panel is ready."' in INSTALL
    assert 'if [[ "$LOCAL_NODE_INSTALLED" == "1" ]]' in INSTALL


def test_clean_install_without_a_trusted_ip_allowlist_reaches_fail2ban_setup():
    # env_put writes agent.env but does not set a shell variable.  Keep a
    # resolved value for the later fail2ban template so `set -u` cannot abort
    # a first install where PANEL_TRUSTED_IPS was never exported.
    assert 'PANEL_TRUSTED_IPS_VALUE="${PANEL_TRUSTED_IPS:-$PREV_TRUSTED_IPS}"' in INSTALL
    assert 'env_put PANEL_TRUSTED_IPS    "$PANEL_TRUSTED_IPS_VALUE"' in INSTALL
    assert 'FAIL2BAN_IGNORE_IPS="${PANEL_TRUSTED_IPS_VALUE//,/ }"' in INSTALL


def test_backup_restore_preserves_the_secret_used_by_paired_nodes():
    restore = INSTALL.index('if [[ "${_restore:-n}" =~ ^[Yy] ]]')
    preserve = INSTALL.index("KEEP_SECRETS=1", restore)
    write_config = INSTALL.index('say "Writing agent config"')
    assert restore < preserve < write_config
    assert '[ "${KEEP_SECRETS:-0}" = "1" ] && cur="$(env_val "$var")"' in INSTALL


def test_uninstall_removes_web_node_units_and_all_managed_nginx_files():
    assert "autoscript-web autoscript-worker" in PURGE
    assert "/etc/nginx/sites-enabled/autoscript-panel-web.conf" in PURGE
    assert "/etc/nginx/conf.d/grvpn-node.conf" in PURGE
    assert "/opt/autoscript-node /var/lib/autoscript-node" in PURGE


def test_panel_renderer_does_not_emit_duplicate_direct_domain_vhost():
    assert "direct_domain not in hosts" in APPLY_SETTINGS
    assert "elif web_out.exists():\n    web_out.unlink()" in APPLY_SETTINGS
