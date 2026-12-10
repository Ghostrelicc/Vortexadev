"""Regression checks for admin operations without starting the FastAPI server."""
import ast
import hashlib
import hmac
import io
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO
from unittest.mock import Mock, patch


AGENT = Path(__file__).resolve().parents[1] / "agent"


class HttpError(Exception):
    def __init__(self, status, detail):
        super().__init__(detail)
        self.status_code = status


def function(file, name, **values):
    path = AGENT / file
    tree = ast.parse(path.read_text(encoding="utf-8"))
    node = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == name)
    node.decorator_list = []
    context = dict(globals(), **values)
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), "exec"), context)
    return context[name]


class AdminRuntimeTests(unittest.TestCase):
    def test_backup_hashes_stream_and_uploads_same_bytes(self):
        put = Mock(return_value=types.SimpleNamespace(status_code=200, text=""))
        requests = types.ModuleType("requests")
        requests.put = put
        sign = function("main.py", "_s3_sign_and_put")
        archive = io.BytesIO(b"sample backup contents")
        archive.seek(7)
        with patch.dict(sys.modules, {"requests": requests}):
            self.assertEqual(sign({
                "endpoint": "https://storage.example",
                "bucket": "backups",
                "accessKeyId": "example-id",
                "secretAccessKey": "example-secret",
            }, "daily/example file.tgz", archive), (200, ""))
        args, options = put.call_args
        self.assertEqual(args[0], "https://storage.example/backups/daily/example%20file.tgz")
        self.assertIs(options["data"], archive)
        self.assertEqual(archive.tell(), 7)
        self.assertEqual(options["headers"]["x-amz-content-sha256"],
                         hashlib.sha256(b"backup contents").hexdigest())
        self.assertFalse(options["allow_redirects"])

    def test_xray_restart_failure_restores_previous_config(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "config.json"
            target.write_text('{"old": true}', encoding="utf-8")
            runner = Mock(side_effect=[
                types.SimpleNamespace(returncode=0, stderr="", stdout=""),
                types.SimpleNamespace(returncode=1, stderr="bad restart", stdout=""),
                types.SimpleNamespace(returncode=0, stderr="", stdout=""),
            ])
            logger = Mock()
            edit = function("main.py", "xray_config_put",
                            Depends=lambda _: None, require_auth=None, XrayConfigBody=object,
                            _XRAY_CFG=target, _XRAY_ADMIN_LOCK=threading.Lock(), json=json,
                            subprocess=types.SimpleNamespace(run=runner, TimeoutExpired=subprocess.TimeoutExpired),
                            HTTPException=HttpError, log=logger)
            with self.assertRaisesRegex(HttpError, "Previous configuration restored") as error:
                edit(types.SimpleNamespace(config={"new": True}), "operator")
            self.assertEqual(error.exception.status_code, 502)
            self.assertEqual(json.loads(target.read_text()), {"old": True})
            self.assertEqual(runner.call_count, 3)
            self.assertEqual(logger.call_args.kwargs["actor"], "operator")

    def test_xray_install_success_uses_audit_log(self):
        import os
        runner = Mock(return_value=types.SimpleNamespace(returncode=0, stdout="installed", stderr=""))
        logger = Mock()
        install = function("main.py", "xray_install",
                           Depends=lambda _: None, require_auth=None, XrayInstall=object,
                           _re_xray=re, os=os, _XRAY_ADMIN_LOCK=threading.Lock(),
                           subprocess=types.SimpleNamespace(run=runner, TimeoutExpired=subprocess.TimeoutExpired),
                           log=logger, _xray_bin_version=lambda: "v26.3.27",
                           __file__=str(AGENT / "main.py"), HTTPException=HttpError)
        self.assertEqual(install(types.SimpleNamespace(version="26.3.27"), "operator"),
                         {"ok": True, "version": "v26.3.27"})
        logger.assert_called_once_with("audit", "xray.install", "installed\n",
                                       actor="operator", target="v26.3.27", level="info")

    def test_usage_chart_formats_hour_and_day(self):
        display = function("bot.py", "_bucket_label")
        self.assertEqual(display("2026-12-10T15:23:00Z", "24h"), "15:00")
        self.assertEqual(display("2026-12-10T15:23:00Z", "30d"), "Dec 10")
