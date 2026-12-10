"""The FastAPI -> TanStack hop must only vouch for logged-in callers.

It used to add the internal token to EVERY proxied request, so TanStack's
admin gate accepted anonymous internet requests and /api/v2/panel-state
answered without a login."""
import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


class _JWTError(Exception):
    pass


class _FakeJwt:
    @staticmethod
    def decode(token, secret, algorithms):
        if token == "good":
            return {"sub": "admin"}
        raise _JWTError("bad")


class _Req:
    def __init__(self, cookies=None, headers=None):
        self.cookies = cookies or {}
        self.headers = headers or {}


def _fn():
    tree = ast.parse(MAIN.read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_proxy_caller_is_admin"]
    ns = {
        "Request": object, "jwt": _FakeJwt, "JWT_SECRET": "s", "JWT_ALG": "HS256",
        "internal_token_ok": lambda t: t == "internal",
    }
    exec(compile(ast.Module(body=keep, type_ignores=[]), str(MAIN), "exec"), ns)
    return ns["_proxy_caller_is_admin"]


def test_anonymous_request_gets_no_internal_token():
    assert _fn()(_Req()) is False


def test_bad_session_gets_no_internal_token():
    assert _fn()(_Req(cookies={"token": "forged"})) is False


def test_logged_in_admin_is_vouched_for():
    assert _fn()(_Req(cookies={"token": "good"})) is True
    assert _fn()(_Req(headers={"authorization": "Bearer good"})) is True


def test_proxy_only_adds_token_after_the_check():
    src = MAIN.read_text()
    assert 'headers.pop("x-internal-token", None)' in src
    assert "and _proxy_caller_is_admin(request):" in src
