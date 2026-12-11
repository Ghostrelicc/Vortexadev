import asyncio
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
        {"id": "plan-a", "name": "Monthly", "protocol": "vless", "price_usd_cents": 900, "price_pkr_cents": 210000},
        {"id": "plan-b", "name": "Weekly", "protocol": "ssh", "price_usd_cents": 300, "price_pkr_cents": 80000},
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


@pytest.mark.parametrize("active,expected_status", [(False, 409), (True, 402)])
def test_unavailable_plan_or_insufficient_points_leave_order_pending(monkeypatch, active, expected_status):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript("""
            CREATE TABLE plans (id TEXT PRIMARY KEY, active INTEGER);
            CREATE TABLE payments (id TEXT PRIMARY KEY, status TEXT, plan_id TEXT, telegram_id TEXT);
            CREATE TABLE bot_users (telegram_id TEXT PRIMARY KEY, points INTEGER, currency TEXT);
            INSERT INTO payments VALUES ('pay-a', 'pending', 'plan-a', '42');
            INSERT INTO bot_users VALUES ('42', 3, 'USD');
        """)
        connection.execute("INSERT INTO plans VALUES ('plan-a', ?)", (int(active),))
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
