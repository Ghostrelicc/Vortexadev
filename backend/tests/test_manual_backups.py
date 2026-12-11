from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from jose import jwt

from backend.agent import main


def test_browser_can_download_the_saved_archive_with_an_admin_session(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "_BACKUP_DIR", tmp_path)
    monkeypatch.setattr(main, "_note_admin_ip", lambda *_: None)
    archive = tmp_path / "autoscript-backup-20261211-120000.tar.gz"
    archive.write_bytes(b"archive bytes")
    app = FastAPI()
    app.middleware("http")(main._strip_api_and_call)
    app.add_api_route("/backups/{bid}/download", main.backups_download)
    client = TestClient(app, base_url="https://panel.example")
    endpoint = f"/api/backups/{archive.name}/download"

    assert client.get(endpoint).status_code == 401
    token = jwt.encode(
        {"sub": "admin", "exp": datetime.now(timezone.utc) + timedelta(minutes=5)},
        main.JWT_SECRET,
        algorithm=main.JWT_ALG,
    )
    client.cookies.set("token", token)
    response = client.get(endpoint)
    assert response.status_code == 200
    assert response.content == archive.read_bytes()
    assert response.headers["content-disposition"] == f'attachment; filename="{archive.name}"'
    assert response.headers["cache-control"] == "private, no-store"
    missing = client.get("/api/backups/autoscript-backup-missing.tar.gz/download")
    assert missing.status_code == 404


def test_backup_resolver_only_accepts_archive_names(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "_BACKUP_DIR", tmp_path)
    for name in ("agent.env", "../autoscript-backup-old.tar.gz", "autoscript-backup-/.tar.gz"):
        with pytest.raises(HTTPException, match="Backup not found"):
            main._local_backup(name)


def test_create_lists_and_serves_only_successful_archives(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "_BACKUP_DIR", tmp_path)
    monkeypatch.setattr(main, "_BACKUP_SOURCES", (str(tmp_path),))

    def tar(command, **kwargs):
        Path(command[command.index("-czf") + 1]).write_bytes(b"archive bytes")
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(main.subprocess, "run", tar)
    path = Path(main._create_backup_file())
    assert main.backups_list("admin")[0]["id"] == path.name
    assert main._local_backup(path.name) == path

    def fail(command, **kwargs):
        Path(command[command.index("-czf") + 1]).write_bytes(b"partial archive")
        return SimpleNamespace(returncode=1)

    monkeypatch.setattr(main.subprocess, "run", fail)
    with pytest.raises(HTTPException, match="complete backup"):
        main._create_backup_file()
    assert list(tmp_path.iterdir()) == [path]


def test_local_backup_does_not_attempt_external_delivery(monkeypatch, tmp_path):
    archive = tmp_path / "autoscript-backup-20261211-120000.tar.gz"
    archive.write_bytes(b"archive bytes")
    calls = []
    monkeypatch.setattr(main, "_create_backup_file", lambda: str(archive))
    monkeypatch.setattr(main, "_send_manual_backup", lambda *_: calls.append("telegram") or True)
    monkeypatch.setattr(main, "_remote_upload_backup", lambda *_: calls.append("remote") or {"ok": True})
    monkeypatch.setattr(main, "log", lambda *_a, **_kw: None)

    result = main.backups_create(main.BackupIn(destination="local"), "admin")
    assert result["id"] == archive.name and result["sizeBytes"] == len(b"archive bytes")
    assert calls == []
    result = main.backups_create(main.BackupIn(destination="telegram"), "admin")
    assert result["telegramDelivered"] is True and calls == ["telegram"]
