import sqlite3

from backend.agent import main


def test_user_profile_shows_remaining_gifted_and_paid_balances(monkeypatch):
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.executescript(main.SCHEMA)
    monkeypatch.setattr(main, "db", lambda: connection)
    grants_and_spends = [
        ("42", 2000, "gift", "Admin gift"),
        ("42", 1000, "topup", "Paid top-up"),
        ("42", -400, "spend", "[gifted=0 real=400]"),
        ("42", -300, "spend", "[gifted=300 real=0]"),
        ("99", 5000, "gift", "Another user's gift"),
    ]
    try:
        with connection:
            for telegram_id, delta, kind, note in grants_and_spends:
                main._wallet_insert(connection, telegram_id=telegram_id, track="money", delta=delta,
                                    kind=kind, note=note)

        assert main.users_activity("42", _="admin")["topup"] == {
            "giftedAvailableCents": 1700,
            "giftedCreditedCents": 2000,
            "paidAvailableCents": 600,
            "paidCreditedCents": 1000,
        }
        assert main._wallet_money_split(connection, "42") == (1700, 600)
        assert main.users_activity("43", _="admin")["topup"] == {
            "giftedAvailableCents": 0,
            "giftedCreditedCents": 0,
            "paidAvailableCents": 0,
            "paidCreditedCents": 0,
        }
    finally:
        connection.close()
