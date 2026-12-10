"""The panel agent runs as ``uvicorn main:app`` from backend/agent, so ``main``
has no parent package. A bare ``from .x import y`` there raises ImportError at
request time; that made /public/node-handshake answer HTTP 500 and nodes never
enrolled their panel client certificate. Every relative import must sit in a
``try`` that first imports the sibling as a top-level module."""
import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / "agent" / "main.py"


def _relative_imports_outside_fallback(tree: ast.AST) -> list[int]:
    guarded: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Try):
            for handler in node.handlers:
                for inner in ast.walk(handler):
                    guarded.add(id(inner))
    return [
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.level > 0 and id(node) not in guarded
    ]


def test_main_has_no_unguarded_relative_imports():
    tree = ast.parse(MAIN.read_text())
    assert _relative_imports_outside_fallback(tree) == []


def test_handshake_uses_sibling_loader_for_mtls_identity():
    source = MAIN.read_text()
    assert '_agent_sibling("node_mtls").panel_client_identity' in source
    assert source.count('_agent_sibling("node_mtls").configure_client_identity') == 2
