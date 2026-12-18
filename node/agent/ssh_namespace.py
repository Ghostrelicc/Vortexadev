import json
from pathlib import Path

_namespace = json.loads(Path(__file__).with_name("ssh-namespace.json").read_text(encoding="utf-8"))
LOGIN_PREFIX = _namespace["loginPrefix"]
PREVIOUS_LOGIN_PREFIX = _namespace["previousPrefix"]
_legacy_raw = [PREVIOUS_LOGIN_PREFIX, *_namespace.get("legacyPrefixes", []), "grvpn-"]
LEGACY_LOGIN_PREFIXES = tuple(
    dict.fromkeys(p for p in _legacy_raw if isinstance(p, str) and p and p != LOGIN_PREFIX)
)
ALL_LOGIN_PREFIXES = (LOGIN_PREFIX, *LEGACY_LOGIN_PREFIXES)
