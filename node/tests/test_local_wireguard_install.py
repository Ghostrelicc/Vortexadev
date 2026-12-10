"""Execute the installer's decision block without touching host services."""
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]
TEXT = (ROOT / "install.sh").read_text()
DECISIONS = TEXT.split("# Local installs also override", 1)[1].split("\n_wg_rand()", 1)[0]


def choices(**values):
    env = {key: value for key, value in os.environ.items()
           if key not in {"AUTOSCRIPT_LOCAL_NODE", "NODE_ID", "INSTALL_WIREGUARD", "INSTALL_AMNEZIAWG"}}
    env.update(values)
    script = """set -eu
_wg_has_tty() { return 1; }
_wg_ask() { echo unexpected-prompt >&2; exit 99; }
""" + "# Local installs also override" + DECISIONS + '\nprintf "%s %s" "$INSTALL_WIREGUARD" "$INSTALL_AMNEZIAWG"\n'
    return subprocess.run(["bash", "-c", script], env=env, check=True,
                          capture_output=True, text=True).stdout


def test_fresh_local_install_enables_both_without_a_terminal():
    assert choices(AUTOSCRIPT_LOCAL_NODE="1", NODE_ID="local-01") == "1 1"


def test_local_retry_overrides_saved_opt_outs():
    assert choices(AUTOSCRIPT_LOCAL_NODE="1", NODE_ID="local-01",
                   INSTALL_WIREGUARD="0", INSTALL_AMNEZIAWG="0") == "1 1"


def test_canonical_local_id_also_enables_both():
    assert choices(NODE_ID="local-01") == "1 1"


def test_local_marker_also_enables_both():
    assert choices(AUTOSCRIPT_LOCAL_NODE="1", NODE_ID="custom-local") == "1 1"


def test_remote_saved_choices_are_preserved():
    assert choices(NODE_ID="remote-01", INSTALL_WIREGUARD="0", INSTALL_AMNEZIAWG="1") == "0 1"


def test_unattended_remote_install_does_not_enable_new_services():
    assert choices(NODE_ID="remote-01") == "0 0"


def test_node_versions_match():
    import ast
    version = (ROOT / "VERSION").read_text().strip()
    for file, variable in [("agent/version.py", "FALLBACK_VERSION"), ("agent/__init__.py", "__version__")]:
        tree = ast.parse((ROOT / file).read_text())
        assigned = next(ast.literal_eval(statement.value) for statement in tree.body
                        if isinstance(statement, ast.Assign)
                        and any(isinstance(target, ast.Name) and target.id == variable for target in statement.targets))
        assert assigned == version