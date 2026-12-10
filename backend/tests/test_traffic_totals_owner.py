from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "agent" / "main.py").read_text(encoding="utf-8")


def test_fastapi_serves_all_time_totals():
    # Node heartbeats are booked by FastAPI, so the all-time total must be
    # summed here; proxying it to the (empty) TanStack ledger read 0.
    assert '@app.get("/traffic/totals")' in SRC


def test_totals_not_proxied_to_tanstack():
    assert 'or p == "/api/traffic/totals"' not in SRC
