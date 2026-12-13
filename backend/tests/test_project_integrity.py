import ast
import json
import re
import time
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize(("origin", "official"), [
    ("https://github.com/Ghostrelicc/Vortexadev.git", True),
    ("https://x-access-token:example_token@github.com/Ghostrelicc/Vortexadev.git", True),
    ("git@github.com:Ghostrelicc/Vortexadev.git", True),
    ("https://x-access-token:example_token@github.com/fork/panel.git", False),
    ("", False),
])
def test_reignovax_integrity_never_returns_origin_credentials(origin, official):
    main = Path(__file__).resolve().parents[1] / "agent/main.py"
    tree = ast.parse(main.read_text(encoding="utf-8"))
    names = {"_brand_banner", "_normalise_repo", "project_integrity"}
    functions = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    scope = {
        "BRAND_NAME": "ReignovaX VPN",
        "BANNER_ATTRIBUTION": "Powered by ReignovaX VPN",
        "INSTALL_ROOT": "/opt/autoscript",
        "OFFICIAL_REPO_URL": "https://github.com/Ghostrelicc/Vortexadev",
        "_INTEGRITY_CACHE": {"at": 0.0, "data": None},
        "kv_get": lambda *_: "Powered by GRVPN Vortexa",
        "re": re,
        "time": time,
        "subprocess": SimpleNamespace(check_output=lambda *a, **kw: origin, DEVNULL=None),
    }
    exec(compile(ast.Module(body=functions, type_ignores=[]), str(main), "exec"), scope)

    result = scope["project_integrity"]()

    assert result["official"] is official
    assert result["bannerAttributionOk"] is True
    assert "example_token" not in json.dumps(result)
