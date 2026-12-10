import json
from pathlib import Path

_namespace = json.loads(Path(__file__).with_name("ssh-namespace.json").read_text(encoding="utf-8"))
LOGIN_PREFIX = _namespace["loginPrefix"]
PREVIOUS_LOGIN_PREFIX = _namespace["previousPrefix"]
