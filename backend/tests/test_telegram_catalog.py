import asyncio
import json
import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from backend.agent import bot, main


def test_plan_commands_share_the_catalog_handler():
    app = bot.build_app("123456:test-token")
    handlers = [handler for group in app.handlers.values() for handler in group]
    assert any(getattr(handler, "commands", ()) >= {"plan", "plans", "buy"}
               for handler in handlers if hasattr(handler, "commands"))
    assert "plans" in [command.command for command in bot._bot_commands("main")]
    assert "plans" not in [command.command for command in bot._bot_commands("support")]
    commands = {name for handler in handlers for name in getattr(handler, "commands", ())}
    assert {"wallet", "support", "find", "manage", "payments"} <= commands


def test_quick_checkout_uses_plan_supported_defaults(monkeypatch):
    plan = {"availableProtocols": ["vmess", "vless"], "protocol": "xray", "allowConfigChooser": True,
            "transportsByProtocol": {"vless": ["grpc", "ws"]}}
    context = SimpleNamespace(user_data={"buy": {"planId": "plan-a", "plan": plan}})

    async def user(_update):
        return {}

    async def checkout(_update, ctx):
        return ctx.user_data["buy"]

    monkeypatch.setattr(bot, "get_user_ctx", user)
    monkeypatch.setattr(bot, "feat", lambda *_: True)
    monkeypatch.setattr(bot, "_create_order", checkout)
    result = asyncio.run(bot.user_quick_checkout(SimpleNamespace(), context, "plan-a"))
    assert result["planId"] == "plan-a" and result["protocol"] == "vless"
    assert result["transports"] == ["ws"]
    assert result["username"].startswith("vpn-") and len(result["password"]) >= 12


def test_subscription_is_direct_url_and_usage_stays_in_telegram():
    keyboard = bot._acc_action_kb("account-a", is_ssh=False, proto="vless", has_configs=True,
                                  sub_url="https://example.test/sub/token", webview_url="https://example.test/sub/webview/token")
    subscription, traffic = keyboard.inline_keyboard[0]
    assert subscription.url == "https://example.test/sub/token?type=html"
    assert subscription.web_app is None
    assert traffic.web_app.url == "https://example.test/sub/webview/token"
    handoff = main._subscription_browser_handoff("https://example.test/sub/token?type=html")
    assert b'app.openLink(link.href' in handoff.body and b'href="https://example.test/sub/token?type=html"' in handoff.body
    assert handoff.headers["referrer-policy"] == "no-referrer"


def test_referral_program_remains_disabled_after_cache_reload(tmp_path, monkeypatch):
    import contextlib

    @contextlib.contextmanager
    def database():
        with sqlite3.connect(tmp_path / "settings.db") as connection:
            connection.row_factory = sqlite3.Row
            connection.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            yield connection

    monkeypatch.setattr(main, "db", database)
    monkeypatch.setattr(main, "_KV_CACHE", {})
    monkeypatch.setattr(main, "_KV_CACHE_LOADED", False)
    monkeypatch.setattr(main, "log", lambda *args, **kwargs: None)
    assert main.referral_program_save(main.ReferralProgramIn(enabled=False), "operator") == {"enabled": False}
    main.kv_invalidate_cache()
    assert main.referral_program_get("operator") == {"enabled": False}
    monkeypatch.setattr(main, "_load_rewards_cfg", lambda *_: pytest.fail("Referral rewards loaded while disabled"))
    main._apply_referral_signup_reward("42", "43")
    main._apply_referral_milestones("42")
    main._grant_referral_on_signup("43")


@pytest.mark.parametrize("username,protocol,expected", [
    ("vpn-2266bca9701f", "vless", "reignovax-2266bca9701f"),
    ("reignovax-alice", "vless", "reignovax-alice"),
    ("zv-alice", "zivpn", "reignovax-alice"),
    (main.ssh_login_username("alice"), "ssh", "reignovax-alice"),
])
def test_telegram_subscription_display_name(username, protocol, expected):
    account = {"username": username, "protocol": protocol, "telegramId": "42", "paymentOrderId": "pay-1"}
    assert main._account_subscription_name(account) == expected
    assert main._account_subscription_name({**account, "paymentOrderId": ""}) == username


def test_bot_subscription_list_is_name_only_and_usage_is_a_mini_app(monkeypatch):
    rows = [{"id": "a", "username": "vpn-2266bca9701f", "protocol": "vless",
             "paymentOrderId": "pay-1", "subscriptionName": "reignovax-2266bca9701f",
             "webviewUrl": "https://example.test/sub/webview/token"}]
    renders = []

    async def agent(method, path):
        assert method == "GET" and path == "/bot/accounts/42"
        return rows

    async def screen(_update, _body, keyboard):
        renders.append(keyboard.inline_keyboard[0][0])

    monkeypatch.setattr(bot, "agent", agent)
    monkeypatch.setattr(bot, "screen", screen)
    update = SimpleNamespace(effective_user=SimpleNamespace(id=42), effective_chat=SimpleNamespace(type="private"))
    asyncio.run(bot.user_accounts(update, None))
    asyncio.run(bot.user_usage(update, None, "24h"))
    assert renders[0].text == "reignovax-2266bca9701f"
    assert renders[1].web_app.url == rows[0]["webviewUrl"]


def test_admin_search_connects_a_referral_code_to_its_customer_and_subscription(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        connection.execute("INSERT INTO bot_users(telegram_id,telegram_name,referral_code,joined_at) VALUES(?,?,?,?)",
                           ("42", "@testcustomer", "TEST-REF", "2026-12-12"))
        connection.execute("INSERT INTO accounts(id,protocol,username,password,created_at,expires_at,telegram_id) VALUES(?,?,?,?,?,?,?)",
                           ("account-a", "vless", "alice", "private", "2026-12-12", "2027-01-12", "42"))
        monkeypatch.setattr(main, "db", lambda: connection)
        matches = main.bot_admin_search("test-ref")
        assert matches["customers"] == [{"telegramId": "42", "name": "@testcustomer"}]
        assert matches["subscriptions"] == [{"id": "account-a", "username": "alice", "protocol": "vless", "status": "active"}]


def test_support_inbox_updates_revision_and_marks_only_read_messages(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        connection.execute("ALTER TABLE support_messages ADD COLUMN user_name TEXT NOT NULL DEFAULT ''")
        connection.execute("ALTER TABLE support_messages ADD COLUMN media_type TEXT NOT NULL DEFAULT ''")
        connection.executemany("INSERT INTO support_messages(telegram_id, sender, text, created_at) VALUES(?,?,?,?)", [
            ("42", "user", "First message", "2026-12-12T12:00:00Z"),
            ("99", "user", "Other chat", "2026-12-12T12:01:00Z"),
            ("42", "user", "Latest message", "2026-12-12T12:02:00Z"),
        ])
        monkeypatch.setattr(main, "db", lambda: connection)
        assert main.admin_support_revision()["revision"] == 3
        main.admin_support_read("42", through=1)
        assert main.admin_support_revision()["revision"] == 4
        threads = main.admin_support_threads()["threads"]
        assert [(row["telegramId"], row["unread"]) for row in threads] == [("42", 1), ("99", 1)]
        assert threads[0]["lastText"] == "Latest message"


def test_support_open_state_survives_replies_and_admin_close(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        for key in ("media_type", "file_id", "caption", "bot", "user_name"):
            connection.execute(f"ALTER TABLE support_messages ADD COLUMN {key} TEXT NOT NULL DEFAULT ''")
        monkeypatch.setattr(main, "db", lambda: connection)
        message = main.SupportAppendIn(telegramId="42", sender="user", text="hello", requireOpen=True)
        assert main.support_append(message)["reason"] == "closed"
        assert main.bot_support_ticket_open("42") == {"open": True}
        assert main.support_append(message)["ok"]
        assert main.support_append(main.SupportAppendIn(telegramId="42", sender="admin", text="How can I help?"))["ok"]
        assert main.bot_support_ticket("42") == {"open": True}
        assert main.support_append(message)["ok"]
        assert main.admin_support_ticket_close("42", "operator") == {"open": False}
        assert main.support_append(message)["reason"] == "closed"
        assert not main.admin_support_threads()["threads"][0]["open"]
        assert main.bot_support_ticket_open("42") == {"open": True}
        assert main.support_append(message)["ok"]


def test_node_benchmark_queues_for_only_the_requested_node(monkeypatch):
    settings = {}
    monkeypatch.setattr(main, "kv_get", settings.get)
    monkeypatch.setattr(main, "kv_set", settings.__setitem__)
    queued = main.queue_node_benchmark("node-a", "operator")
    assert main._node_benchmark_request("node-b", None, queued["at"]) == ""
    assert main._node_benchmark_request("node-a", None, queued["at"]) == queued["id"]
    report = main._clean_node_benchmark({"reqId": queued["id"], "state": "done", "ok": True, "downMbps": 800})
    assert report["downMbps"] == 800
    assert main._node_benchmark_request("node-a", report, queued["at"]) == ""
    assert main._node_benchmark_request("node-a", None, queued["at"] + 31 * 60_000) == ""


def test_node_warp_cannot_be_selected_for_global_or_other_node_routing(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        connection.execute(
            "INSERT INTO outbounds(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)",
            ("warp-a", "Node WARP", "warp", '{"nodeId":"node-a"}', "2026-12-13"),
        )
        settings = {}
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "kv_get", settings.get)
        monkeypatch.setattr(main, "kv_set", settings.__setitem__)
        monkeypatch.setattr(main, "log", lambda *_args, **_kwargs: None)
        monkeypatch.setattr(main, "_apply_xray_outbounds_safe", lambda: None)
        for node in (None, "node-b"):
            with pytest.raises(HTTPException) as denied:
                main.outbounds_policy_set(main.OutboundPolicyIn(default="warp-a", node_id=node), "operator")
            assert denied.value.status_code == 400
        assert not settings
        result = main.outbounds_policy_set(main.OutboundPolicyIn(default="warp-a", node_id="node-a"), "operator")
        assert result["default"] == "warp-a"


def test_latest_wallet_topup_uses_request_history(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        connection.execute("INSERT INTO bot_users(telegram_id,telegram_name,joined_at) VALUES ('42','Alice','2026-12-12')")
        connection.execute(
            "INSERT INTO topup_requests(ts,telegram_id,amount_cents,status) VALUES ('2026-12-13','42',500,'approved')"
        )
        monkeypatch.setattr(main, "db", lambda: connection)
        assert main.wallet_latest_topup("operator") == {
            "id": 1, "createdAt": "2026-12-13", "buyer": "Alice", "amountCents": 500, "status": "approved",
        }


def test_catalog_and_checkout_share_allowed_combinations():
    plan = {"protocol": "xray", "allowedCombos": ["vless:reality-tcp", "vless:tcp", "trojan:reality-tcp"]}
    protocols, transports = main._bot_plan_options(plan)
    assert protocols == ["vless"]
    assert transports == {"vless": ["reality-tcp", "tcp"]}
    assert bot._plan_protocol_choices({"availableProtocols": protocols}) == [("vless", "VLESS")]
    assert bot._plan_allowed_transports_for({"transportsByProtocol": transports}, "vless") == transports["vless"]


def test_xray_category_provisions_the_bought_protocol():
    assert main._plan_provision_map({"protocol": "xray"}, "trojan", "tcp") == (["trojan"], {"trojan": ["tcp"]})
    assert main._plan_provision_map({"protocol": ""}, "zivpn") == (["zivpn"], {})


def test_panel_not_found_is_returned_without_trying_another_path(monkeypatch):
    seen = []

    def send(request):
        seen.append(request.url.path)
        return httpx.Response(404, json={"detail": "Plan not found or inactive"})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(send)) as client:
            monkeypatch.setattr(bot, "_panel_client", client)
            with pytest.raises(bot.PanelError, match="Plan not found or inactive") as error:
                await bot.agent("GET", "/plans")
            assert error.value.status == 404

    asyncio.run(run())
    assert seen == ["/api/public/bot/api/plans"]


def test_catalog_prices_come_from_checkout(monkeypatch):
    plans = [
        {"id": "plan-a", "name": "Monthly", "protocol": "vless", "price_usd_cents": 900, "price_pkr_cents": 210000, "node_ids": "node-a,node-b"},
        {"id": "plan-b", "name": "Weekly", "protocol": "ssh", "price_usd_cents": 300, "price_pkr_cents": 80000, "node_ids": "node-b"},
        {"id": "plan-c", "name": "Unassigned", "protocol": "ssh", "price_usd_cents": 100},
    ]

    @contextmanager
    def database():
        def execute(statement, params=()):
            if "FROM bot_users" in statement:
                assert params == ("42",)
                return SimpleNamespace(fetchone=lambda: {"currency": "PKR"})
            assert "WHERE active = 1" in statement
            return SimpleNamespace(fetchall=lambda: plans)

        yield SimpleNamespace(execute=execute)

    monkeypatch.setattr(main, "db", database)
    monkeypatch.setattr(main, "_currency_ctx", lambda currency: {
        "currency": currency, "symbol": "Rs", "rate": 280, "multiplier": 1,
    })
    result = main.bot_catalog("42")
    assert result["currency"] == "PKR"
    assert [plan["id"] for plan in result["plans"]] == ["plan-b", "plan-a"]
    assert [plan["amountUserCents"] for plan in result["plans"]] == [80000, 210000]
    assert bot._plan_price(result["plans"][0], result) == "Rs800.00"


def test_order_rejects_a_protocol_outside_the_plan(monkeypatch):
    @contextmanager
    def database():
        yield SimpleNamespace(execute=lambda *_: SimpleNamespace(fetchone=lambda: {
            "id": "plan-a", "protocol": "vless", "allowed_combos": "vless:tcp",
        }))

    monkeypatch.setattr(main, "db", database)
    monkeypatch.setattr(main, "_billing_gate", lambda *_: None)
    monkeypatch.setattr(main, "_bot_user_upsert", lambda *_: None)
    with pytest.raises(HTTPException, match="protocol is not available"):
        main.bot_order_create(main.BotOrderIn(
            telegramId="42", planId="plan-a", username="customer", protocol="ssh",
        ))


def test_order_proof_requires_the_order_owner(monkeypatch):
    @contextmanager
    def database():
        yield SimpleNamespace(execute=lambda *_: SimpleNamespace(fetchone=lambda: {
            "id": "pay-a", "plan_id": "plan-a", "telegram_id": "100", "status": "pending",
        }))

    monkeypatch.setattr(main, "db", database)
    with pytest.raises(HTTPException, match="Order not found"):
        main.bot_order_screenshot(main.BotOrderScreenshotIn(orderId="pay-a", fileId="photo", telegramId="200"))


def test_order_proof_is_reviewable_before_telegram_delivery(monkeypatch, tmp_path):
    from fastapi import BackgroundTasks
    import requests

    proof = tmp_path / "proof.jpg"
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT, duration_days INTEGER);
            CREATE TABLE payments (id TEXT PRIMARY KEY, plan_id TEXT, telegram_id TEXT,
              telegram_name TEXT, status TEXT, amount_cents INTEGER, proof_path TEXT,
              custom_protocol TEXT, custom_username TEXT, note TEXT, created_at TEXT);
            INSERT INTO plans VALUES ('plan-a', 'Monthly', 30);
        """)
        connection.execute("INSERT INTO payments VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                           ("pay-a", "plan-a", "100", "Buyer", "pending", 500, str(proof),
                            "vless", "user", "", "2026-12-12"))
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "kv_get", lambda key, default="": "test-token" if key == "bot.token" else default)
        monkeypatch.setattr(main, "_resolve_bot_token_value", lambda token, **_: token)
        monkeypatch.setattr(main, "log", lambda *_a, **_kw: None)
        monkeypatch.setattr(main, "_bot_admin_ids", lambda: {"1", "2"})

        @contextmanager
        def download(*_args, **_kwargs):
            yield SimpleNamespace(raise_for_status=lambda: None, iter_content=lambda **_: iter((b"\xff\xd8\xffproof",)))

        deliveries = []

        def telegram(_token, method, **kwargs):
            if method == "getFile":
                return {"file_path": "photos/file.jpg"}
            if "json" in kwargs and kwargs["json"]["chat_id"] == "1":
                raise HTTPException(502, "Photo ID rejected")
            if "files" in kwargs:
                assert kwargs["files"]["photo"][1].read() == b"\xff\xd8\xffproof"
            deliveries.append((method, (kwargs.get("json") or kwargs["data"])["chat_id"]))
            return {}

        monkeypatch.setattr(requests, "get", download)
        monkeypatch.setattr(main, "_tg_api", telegram)
        tasks = BackgroundTasks()
        assert main.payments_list("pending", _="admin") == []
        result = main.bot_order_screenshot(main.BotOrderScreenshotIn(orderId="pay-a", fileId="image", telegramId="100"), tasks)
        assert result == {"ok": True}
        assert main.payments_list("pending", _="admin")[0]["proofUrl"] == "/api/payments/pay-a/proof"
        assert not deliveries
        tasks.tasks[0].func(*tasks.tasks[0].args, **tasks.tasks[0].kwargs)
        assert deliveries == [("sendPhoto", "1"), ("sendPhoto", "2")]


def test_payment_funding_separates_gifted_paid_and_direct_cash():
    assert main._payment_funding("[mixed gifted=240 real=310]", 70, 650) == {
        "giftedTopupCents": 240, "paidTopupCents": 310, "cashCents": 0,
    }
    assert main._infer_pay_method("[paid with balance gifted=0 real=500]", 0) == "topup"
    assert main._payment_funding("", 0, 900)["cashCents"] == 900


def test_customer_detail_keeps_the_subscription_and_hides_direct_links():
    account = {"protocol": "vless", "showRaw": False}
    detail = {"account": account, "subscriptionUrl": "https://example.test/sub/token",
              "connectionProfiles": [{"link": "vless://example"}], "configLink": "vless://example"}
    hidden = bot._customer_connection_detail(detail)
    assert hidden["subscriptionUrl"] == detail["subscriptionUrl"]
    assert not hidden["connectionProfiles"] and not hidden["configLink"]
    assert bot._customer_connection_detail({**detail, "account": {**account, "showRaw": True}})["connectionProfiles"]


def test_plan_delivery_defaults_survive_an_unrelated_edit(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        installed = {row["name"] for row in connection.execute("PRAGMA table_info(plans)")}
        for field, declaration in main.PLAN_COLUMNS.items():
            if field not in installed:
                connection.execute(f"ALTER TABLE plans ADD COLUMN {field} {declaration}")
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "log", lambda *_a, **_kw: None)
        plan = main.plans_create(main.PlanIn(name="Monthly", mode="prepaid", nodeIds=["node-a", "node-b", "node-b"]), "admin")
        assert plan["nodeIds"] == ["node-a", "node-b"]
        renamed = main.plans_update(plan["id"], main.PlanIn(name="Renamed", mode="prepaid"), "admin")
        assert renamed["nodeIds"] == ["node-a", "node-b"]


def test_cancellation_refunds_a_linked_prepaid_order_only_once(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        connection.execute("ALTER TABLE accounts ADD COLUMN payment_order_id TEXT")
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "_archive_deleted_account", lambda *_a, **_kw: None)
        monkeypatch.setattr(main, "_finish_account_removal", lambda *_: None)
        monkeypatch.setattr(main, "log", lambda *_a, **_kw: None)
        monkeypatch.setattr(main, "kv_get", lambda _key, default="": default)
        notices = []
        monkeypatch.setattr(main, "tg_notify", lambda recipient, _: notices.append(recipient))
        for aid, name, order in [("a1", "alice", "prepaid"), ("a2", "alice-alt", "prepaid"), ("a3", "bob", "cash")]:
            connection.execute("INSERT INTO accounts(id,protocol,username,created_at,expires_at,telegram_id,plan_id,payment_order_id) "
                               "VALUES(?,?,?,?,?,?,?,?)", (aid, "vless", name, "2026-12-12", "2027-01-12", "100", "plan-a", order))
        main._wallet_insert(connection, telegram_id="100", track="prepaid", delta=-1, kind="spend", ref="order:prepaid:plan-a")
        connection.commit()
        payload = main.CancelPrepaidIn(refund=True)
        assert main.accounts_cancel_prepaid("a1", payload, "admin")["refunded"]
        assert not main.accounts_cancel_prepaid("a2", payload, "admin")["refunded"]
        assert not main.accounts_cancel_prepaid("a3", payload, "admin")["refunded"]
        assert len(notices) == 3
        assert connection.execute("SELECT COUNT(*) FROM accounts").fetchone()[0] == 0


def test_cancellation_withdraws_only_the_matching_account_from_node_sets(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(main.SCHEMA)
        snapshot = {"rev": "old", "users": {"policy": {"keep": True}, "xray": [
            {"accountId": "vless-a", "username": "same"}, {"accountId": "vless-b", "username": "same"},
        ]}}
        connection.execute("INSERT INTO settings VALUES(?,?)", ("node.users.remote", json.dumps(snapshot)))
        connection.commit()
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "_KV_CACHE", {})
        monkeypatch.setattr(main, "_KV_CACHE_LOADED", True)
        main._withdraw_account_from_node_sets("vless-a")
        stored = main._get_node_user_set("remote")
        assert stored["rev"] != "old"
        assert stored["users"]["policy"] == {"keep": True}
        assert stored["users"]["xray"] == [{"accountId": "vless-b", "username": "same"}]


@pytest.mark.parametrize("active,expected_status", [(False, 409), (True, 402)])
def test_unavailable_plan_or_insufficient_points_leave_order_pending(monkeypatch, active, expected_status):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE plans (id TEXT PRIMARY KEY, active INTEGER, node_ids TEXT);
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, plan_id TEXT, telegram_id TEXT, delivery_node_ids TEXT);
            CREATE TABLE bot_users (telegram_id TEXT PRIMARY KEY, points INTEGER, currency TEXT);
            INSERT INTO payments VALUES ('pay-a', 'pending', 'plan-a', '42', '');
            INSERT INTO bot_users VALUES ('42', 3, 'USD');
        """)
        connection.execute("INSERT INTO plans VALUES ('plan-a', ?, 'node-a')", (int(active),))
        connection.commit()

        @contextmanager
        def database():
            with connection:
                yield connection

        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "_billing_gate", lambda *_: None)
        monkeypatch.setattr(main, "_plan_price_user_cents", lambda *_: (500, {"pointsPerUnit": 300}))
        with pytest.raises(HTTPException) as error:
            main.bot_order_pay_points(main.BotPayPointsIn(telegramId="42", orderId="pay-a"))
        assert error.value.status_code == expected_status
        assert connection.execute("SELECT status FROM payments").fetchone()["status"] == "pending"
        assert connection.execute("SELECT points FROM bot_users").fetchone()["points"] == 3


def test_plan_catalog_has_a_bounded_page_and_navigation():
    plans = [{"id": f"plan-{i}", "name": f"Plan {i}", "amountUserCents": 500, "durationDays": 30}
             for i in range(9)]
    first = bot._plan_rows(plans, {"symbol": "$"}, 0)
    second = bot._plan_rows(plans, {"symbol": "$"}, 1)
    assert len(first) == bot.CATALOG_PAGE_SIZE + 1
    assert first[0][0].text == "Plan 0 · $5.00 · 30d"
    assert first[-1][0].callback_data == "u:buy:1"
    assert second[-1][0].callback_data == "u:buy:0"


@pytest.mark.parametrize("gifted", [0, 725])
def test_wallet_displays_gifted_and_paid_topups_separately(monkeypatch, gifted):
    renders = []

    async def wallet(method, path):
        assert (method, path) == ("GET", "/bot/wallet/42")
        return {
            "moneyCents": gifted + 300, "moneyGiftedCents": gifted, "moneyRealCents": 300,
            "currencySymbol": "Rs", "points": 15, "prepaid": 1,
            "recent": [{"track": "money", "kind": "gift", "delta": gifted}] if gifted else [],
        }

    async def render(update, text, buttons):
        renders.append(text)

    monkeypatch.setattr(bot, "agent", wallet)
    monkeypatch.setattr(bot, "screen", render)
    asyncio.run(bot.user_wallet(SimpleNamespace(effective_user=SimpleNamespace(id=42)), None))
    assert f"Gifted top-up</b>  ·  Rs{gifted / 100:.2f}" in renders[0]
    assert "Paid top-up</b>  ·  Rs3.00" in renders[0]
    if gifted:
        assert "Gifted top-up +Rs7.25" in renders[0]


def test_approval_preserves_remote_checkout_nodes_after_plan_edit(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT, protocol TEXT, duration_days INTEGER,
                node_ids TEXT, ip_limit INTEGER, speed_up_kbps INTEGER, speed_dn_kbps INTEGER, quota_gb REAL);
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, plan_id TEXT, telegram_id TEXT,
                telegram_name TEXT, delivery_node_ids TEXT, custom_username TEXT);
            INSERT INTO plans VALUES ('plan-a', 'Example', 'vless', 30, 'local-01', 1, 0, 0, 0);
            INSERT INTO payments VALUES ('pay-a', 'pending', 'plan-a', '42', 'buyer', 'remote-a,remote-b', 'buyer');
        """)

        @contextmanager
        def database():
            with connection:
                yield connection

        captured = []
        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "_create_account", lambda inp, actor, **kwargs: captured.append(kwargs) or {})
        monkeypatch.setattr(main, "_grant_referral_on_purchase", lambda *_: None)
        monkeypatch.setattr(main, "tg_notify", lambda *_, **__: None)
        monkeypatch.setattr(main, "kv_get", lambda *_: "{}")
        monkeypatch.setattr(main, "log", lambda *_, **__: None)
        monkeypatch.setattr(main, "_fetch_invoice", lambda *_: {})
        monkeypatch.setattr(main, "_render_invoice_pdf", lambda *_: b"%PDF")
        monkeypatch.setattr(main, "_tg_send_document", lambda *_, **__: None)

        result = main.payments_approve("pay-a", "admin")
        assert result["ok"]
        assert captured == [{"payment_order_id": "pay-a", "delivery_node_ids": "remote-a,remote-b"}]
        assert connection.execute("SELECT delivery_node_ids FROM payments").fetchone()[0] == "remote-a,remote-b"
        monkeypatch.setattr(main, "_fleet_nodes_all", lambda: [{"id": "local-01", "master": True, "aliases": []}])
        assert not main._fleet_local_allowed({"planNodeIds": ["remote-a", "remote-b"]})


def test_node_earnings_rounds_mixed_wallet_in_invoice_currency():
    funding = main._invoice_earnings_funding(
        "[mixed scope=all: money=1400.00 (gifted=28000 real=112000) + pts=60 total_user_cents=280000]",
        60, 1000,
    )
    assert funding == {
        "cashCents": 0, "paidTopupCents": 400, "giftedTopupCents": 100,
        "pointsCents": 500, "pointsUsed": 60, "prepaidCents": 0, "unclassifiedCents": 0,
    }
    legacy = main._invoice_earnings_funding("[mixed (gifted=28000 real=112000) + pts=60]", 60, 1000)
    assert legacy["paidTopupCents"] == 0
    assert legacy["unclassifiedCents"] == 1000
    assert main._invoice_earnings_funding("gifted=1000 real=0 · Admin prepaid gift", 0, 1000)["prepaidCents"] == 1000


def test_remote_only_zivpn_plan_stays_out_of_local_passwords(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE accounts (id TEXT, account_uuid TEXT, password TEXT, expires_at TEXT,
                plan_node_ids TEXT, protocol TEXT, status TEXT);
            INSERT INTO accounts VALUES ('remote', 'uuid-a', 'remote-pass', '', 'remote-a', 'zivpn', 'active');
            INSERT INTO accounts VALUES ('both', 'uuid-b', 'local-pass', '', 'remote-a,uuid-local', 'zivpn', 'active');
        """)

        @contextmanager
        def database():
            yield connection

        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "kv_get", lambda *_: "{}")
        monkeypatch.setattr(main, "_fleet_nodes_all", lambda: [
            {"id": "local-01", "master": True, "aliases": ["uuid-local"]},
        ])
        assert main._zivpn_account_passwords() == ["local-pass"]


def test_home_exposes_referral_and_redemption_outside_wallet():
    markup = bot.user_home_kb({"referralEnabled": True, "features": {
        "buy": True, "wallet": True, "referrals": True, "giftCodes": True, "coupons": True,
    }})
    actions = {button.callback_data for row in markup.inline_keyboard for button in row}
    assert {"u:buy", "u:wal", "u:ref", "u:gift", "u:coup"} <= actions


def test_wallet_funding_separates_deposits_and_gifts(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE wallet_txns (id INTEGER, ts TEXT, telegram_id TEXT, track TEXT,
                delta INTEGER, balance_after INTEGER, kind TEXT, ref TEXT, note TEXT, admin_actor TEXT);
            CREATE TABLE bot_users (telegram_id TEXT PRIMARY KEY, currency TEXT);
            CREATE TABLE referral_earnings_log (telegram_id TEXT, points INTEGER);
            CREATE TABLE topup_requests (status TEXT);
            CREATE TABLE prepaid_requests (status TEXT);
            INSERT INTO bot_users VALUES ('42','USD'), ('43','PKR');
            INSERT INTO wallet_txns VALUES
                (1,'','42','money',5000,5000,'topup','','','admin'),
                (2,'','42','money',105000,110000,'gift','','','admin'),
                (3,'','42','money',-5000,105000,'spend','','',''),
                (4,'','43','money',25000,25000,'topup','','','admin');
        """)

        @contextmanager
        def database():
            yield connection

        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "_currency_ctx", lambda: {"baseCurrency": "USD"})
        funding = {row["currency"]: row for row in main.wallet_summary()["funding"]}
        assert funding["USD"] == {"currency": "USD", "paidCents": 5000, "giftedCents": 105000}
        assert funding["PKR"]["paidCents"] == 25000


def test_purchases_group_protocols_and_nodes_by_order_and_require_admin(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE accounts (id TEXT PRIMARY KEY, username TEXT, status TEXT, note TEXT,
                protocol TEXT, account_uuid TEXT, plan_node_ids TEXT, payment_order_id TEXT, password TEXT);
            CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT);
            CREATE TABLE bot_users (telegram_id TEXT PRIMARY KEY, telegram_name TEXT);
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, telegram_id TEXT,
                telegram_name TEXT, plan_id TEXT, created_at TEXT, purchase_appeal_at TEXT DEFAULT '',
                note TEXT DEFAULT '', paid_with_points INTEGER DEFAULT 0, amount_cents INTEGER DEFAULT 0);
            INSERT INTO plans VALUES ('plan-a','Monthly');
            INSERT INTO bot_users VALUES ('42', 'Alice');
            INSERT INTO payments(id,status,telegram_id,telegram_name,plan_id,created_at) VALUES ('pay-pending','pending','42','Old name','plan-a','2026-12-12');
            INSERT INTO accounts VALUES ('trial','Trial','trial',NULL,'ssh','uuid','', '', 'secret'),
                ('awaiting','Pending','pending',NULL,'ssh','uuid','','pay-pending','secret');
        """)
        connection.executemany("INSERT INTO payments(id,status,telegram_id,telegram_name,plan_id,created_at) VALUES (?,'approved','42','Old name','plan-a','2026-12-12')",
                               [(f"pay-{number}",) for number in range(9)])
        connection.executemany("INSERT INTO accounts VALUES (?,?,'active',NULL,'vless','uuid','a-uuid',?,'secret')",
                               [(f"paid-{number}", f"Buyer {number}", f"pay-{number}") for number in range(9)])
        connection.execute("INSERT INTO accounts VALUES ('ssh-a','Alice SSH','active',NULL,'ssh','another','a-uuid,b','pay-0','secret')")
        connection.execute("UPDATE payments SET paid_with_points=450, note='Private admin memo' WHERE id='pay-0'")

        @contextmanager
        def database():
            yield connection

        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "_is_bot_admin", lambda identifier: identifier == "7")
        monkeypatch.setattr(main, "_read_fleet_scopes", lambda: {})
        monkeypatch.setattr(main, "_fleet_nodes_all", lambda: [
            {"id": "a", "aliases": ["a-uuid"], "label": "Singapore"},
            {"id": "b", "aliases": [], "label": "Tokyo"},
        ])
        with pytest.raises(HTTPException) as denied:
            main.bot_admin_purchase_detail("pay-0", "42")
        assert denied.value.status_code == 403
        first = main.bot_admin_purchased_accounts("7", 0)
        second = main.bot_admin_purchased_accounts("7", 1)
        assert len(first["items"]) == 8 and first["hasMore"]
        assert not second["hasMore"] and len(second["items"]) == 1
        order = second["items"][0]
        assert order["id"] == "pay-0" and order["buyer"] == "Alice" and order["planName"] == "Monthly"
        assert [(a["protocol"], [n["name"] for n in a["nodes"]]) for a in order["accounts"]] == [
            ("ssh", ["Singapore", "Tokyo"]), ("vless", ["Singapore"]),
        ]
        assert order["paidWith"] == "points" and order["pointsSpent"] == 450
        assert "secret" not in str(order) and "Private admin memo" not in str(order)
        assert main.admin_purchase_detail("pay-0", "operator") == order
        connection.execute("UPDATE payments SET purchase_appeal_at='2026-12-12' WHERE id='pay-0'")
        appeals = main.admin_purchased_accounts(0, True, "operator")["items"]
        assert [item["id"] for item in appeals] == ["pay-0"]
        assert appeals[0]["appealedAt"] == "2026-12-12"


def test_account_delete_retains_approved_order_and_allows_appeal(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, telegram_id TEXT, purchase_appeal_at TEXT DEFAULT '');
            CREATE TABLE support_messages (account_id TEXT, telegram_id TEXT, sender TEXT, text TEXT, created_at TEXT, source TEXT);
            CREATE TABLE accounts (id TEXT PRIMARY KEY, payment_order_id TEXT, telegram_id TEXT, username TEXT, protocol TEXT, status TEXT, note TEXT);
            INSERT INTO payments(id,status,telegram_id) VALUES ('pay-one','approved','42');
            INSERT INTO accounts VALUES ('one','pay-one','42','alice','vless','active','original'),
                ('two','pay-one','42','alice-trojan','trojan','active','');
        """)
        notices = []
        withdrawn = []
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "_withdraw_purchase_access", lambda row: withdrawn.append(row["id"]))
        monkeypatch.setattr(main, "_bot_admin_ids", lambda: {"7"})
        monkeypatch.setattr(main, "tg_notify", lambda who, message, reply_markup=None: notices.append((who, reply_markup)))
        monkeypatch.setattr(main, "log", lambda *args, **kwargs: None)
        assert main.accounts_delete("one", "operator")["retainedPurchase"]
        assert main.accounts_delete("one", "operator")["retainedPurchase"]
        row = connection.execute("SELECT * FROM accounts WHERE id='one'").fetchone()
        assert main._purchase_account_state(row) == ("cancel", "active", "original")
        assert connection.execute("SELECT status FROM accounts WHERE id='two'").fetchone()[0] == "active"
        assert withdrawn == ["one"]
        assert [notice[0] for notice in notices] == ["42", "7"]
        assert "u:pa:pay-one" in str(notices[0][1])
        assert main.bot_purchase_appeal("pay-one", main.BotPurchaseAppeal(telegramId="42")) == {"ok": True}


def test_purchase_actions_update_only_the_selected_bundle(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, telegram_id TEXT, purchase_appeal_at TEXT DEFAULT '');
            CREATE TABLE support_messages (account_id TEXT, telegram_id TEXT, sender TEXT, text TEXT, created_at TEXT, source TEXT);
            CREATE TABLE accounts (id TEXT PRIMARY KEY, payment_order_id TEXT, status TEXT, note TEXT, expires_at TEXT);
            INSERT INTO payments(id,status,telegram_id) VALUES ('pay-one','approved','42'), ('pay-two','approved','42');
            INSERT INTO accounts VALUES ('one','pay-one','active','original note','2099-01-01'),
                ('two','pay-one','active',NULL,'2099-01-01'),
                ('three','pay-one','locked','manual hold','2099-01-01'),
                ('other','pay-two','active',NULL,'2099-01-01');
        """)

        @contextmanager
        def database():
            with connection:
                yield connection

        withdrawn = []
        monkeypatch.setattr(main, "db", database)
        monkeypatch.setattr(main, "_is_bot_admin", lambda identifier: identifier == "7")
        monkeypatch.setattr(main, "_withdraw_account_from_node_sets", withdrawn.append)
        monkeypatch.setattr(main, "row_to_account", dict)
        monkeypatch.setattr(main, "revoke_account", lambda *_: None)
        monkeypatch.setattr(main, "_bot_admin_ids", lambda: {"7"})
        monkeypatch.setattr(main, "log", lambda *_, **__: None)
        monkeypatch.setattr(main, "tg_notify", lambda *_, **__: None)

        def action(verb, admin="7"):
            return main.bot_admin_purchase_action("pay-one", main.BotPurchaseAction(adminId=admin, action=verb))

        with pytest.raises(HTTPException) as denied:
            action("cancel", "42")
        assert denied.value.status_code == 403
        assert action("hold")["changed"] == 2
        assert set(withdrawn) == {"one", "two"}
        assert action("resume")["changed"] == 2
        assert connection.execute("SELECT note FROM accounts WHERE id='one'").fetchone()[0] == "original note"
        assert connection.execute("SELECT note FROM accounts WHERE id='three'").fetchone()[0] == "manual hold"
        assert action("suspend")["changed"] == 2
        assert action("unsuspend")["changed"] == 2
        assert action("hold")["changed"] == 2
        assert action("cancel")["changed"] == 3
        with pytest.raises(HTTPException) as denied:
            main.bot_purchase_appeal("pay-one", main.BotPurchaseAppeal(telegramId="7"))
        assert denied.value.status_code == 404
        assert main.bot_purchase_appeal("pay-one", main.BotPurchaseAppeal(telegramId="42")) == {"ok": True}
        assert main.bot_purchase_appeal("pay-one", main.BotPurchaseAppeal(telegramId="42"))["alreadySubmitted"]
        assert connection.execute("SELECT COUNT(*) FROM support_messages").fetchone()[0] == 1
        assert main.admin_purchase_action("pay-one", main.PurchaseAction(action="restore"), "operator")["changed"] == 3
        assert connection.execute("SELECT purchase_appeal_at FROM payments WHERE id='pay-one'").fetchone()[0] == ""
        assert connection.execute("SELECT status FROM accounts WHERE id='one'").fetchone()[0] == "locked"
        assert connection.execute("SELECT note FROM accounts WHERE id='three'").fetchone()[0] == "manual hold"
        assert connection.execute("SELECT status FROM accounts WHERE id='other'").fetchone()[0] == "active"
        assert connection.execute("SELECT status FROM payments WHERE id='pay-one'").fetchone()[0] == "approved"



def test_enforcement_counts_canonical_devices_and_scopes_bans_to_reporting_node(monkeypatch):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE accounts(id TEXT,account_uuid TEXT,username TEXT,status TEXT,quota_gb INTEGER,
                used_bytes INTEGER,daily_quota_gb INTEGER,daily_quota_enabled INTEGER,expires_at TEXT,ip_limit INTEGER);
            INSERT INTO accounts VALUES ('active-id','active-uuid','same-name','active',0,0,0,0,'2099-01-01',1),
                ('expired-id','expired-uuid','same-name','expired',0,0,0,0,'2000-01-01',1);
        """)
        now = int(main.time.time() * 1000)
        def observation(ip, node, age=0):
            return {"ip": ip, "nodes": [node], "at": now - age}
        monkeypatch.setattr(main, "db", lambda: connection)
        monkeypatch.setattr(main, "kv_get", {"ip.limitAction": "warn"}.get)
        monkeypatch.setattr(main, "_FLEET_IPS", {
            "active-id": {"one": observation("203.0.113.1", "a", 500), "admin": observation("::ffff:203.0.113.3", "b")},
            "active-uuid": {"same": observation("::ffff:203.0.113.1", "b", 300),
                            "two": observation("203.0.113.2", "b"), "old": observation("203.0.113.7", "a", 60_000)},
        })
        assert main._ip_ban_minutes() == 0
        assert main._backend_enforcement_snapshot("a", {"203.0.113.3"}) == (
            {"expired-id": "expired"}, {"active-id": ["203.0.113.1"]}
        )
        assert main._backend_enforcement_snapshot("c", {"203.0.113.3"}) == ({"expired-id": "expired"}, {})
