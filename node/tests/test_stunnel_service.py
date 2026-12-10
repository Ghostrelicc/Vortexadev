"""The node-owned TLS listener must not compete with the distro service."""
from pathlib import Path
import subprocess


NODE = Path(__file__).resolve().parents[1]


def test_update_disables_duplicate_before_restarting_managed_stunnel():
    script = (NODE / "scripts" / "node-update.sh").read_text()
    start = script.index("RESTART_FAILED=()")
    end = script.index("systemctl restart ssh", start)
    restart_logic = script[start:end]
    harness = r'''
set -e
CALLS="$(mktemp)"
log() { :; }
sleep() { :; }
systemctl() {
  printf '%s\n' "$*" >>"$CALLS"
  if [[ "$1" == cat ]]; then
    case "$2" in
      autoscript-node-stunnel.service|stunnel4.service|stunnel.service) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 0
}
''' + restart_logic + '\ncat "$CALLS"\n'
    result = subprocess.run(
        ["bash", "-c", harness], check=True, capture_output=True, text=True
    )
    calls = result.stdout.splitlines()

    assert "restart stunnel4.service" not in calls
    assert "restart stunnel.service" not in calls
    assert calls.index("stop stunnel4.service") < calls.index(
        "restart autoscript-node-stunnel.service"
    )
    assert "disable stunnel4.service" in calls
    assert "mask stunnel4.service" in calls


def test_fresh_install_retires_distro_stunnel_before_enabling_managed_unit():
    script = (NODE / "install.sh").read_text()
    retire = script.index('systemctl stop "$legacy_stunnel.service"')
    enable = script.index(
        "systemctl enable --now autoscript-node-ssh-ws.service "
        "autoscript-node-stunnel.service"
    )
    assert retire < enable
    assert 'systemctl disable "$legacy_stunnel.service"' in script


def test_panel_server_uses_panel_stunnel_instead_of_distro_service():
    """Panel box: autoscript-stunnel owns 445, no autoscript-node-stunnel."""
    script = (NODE / "scripts" / "node-update.sh").read_text()
    start = script.index("RESTART_FAILED=()")
    end = script.index("systemctl restart ssh", start)
    harness = r'''
set -e
CALLS="$(mktemp)"
log() { :; }
sleep() { :; }
systemctl() {
  printf '%s\n' "$*" >>"$CALLS"
  if [[ "$1" == cat ]]; then
    case "$2" in
      autoscript-stunnel.service|stunnel4.service) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 0
}
''' + script[start:end] + '\ncat "$CALLS"\n'
    calls = subprocess.run(
        ["bash", "-c", harness], check=True, capture_output=True, text=True
    ).stdout.splitlines()

    assert "restart stunnel4.service" not in calls
    assert "disable stunnel4.service" in calls
    assert calls.index("stop stunnel4.service") < calls.index(
        "restart autoscript-stunnel.service"
    )


def test_missing_managed_unit_never_starts_legacy_services():
    script = (NODE / "scripts" / "node-update.sh").read_text()
    start = script.index("RESTART_FAILED=()")
    end = script.index("systemctl restart ssh", start)
    harness = r'''
set -e
CALLS="$(mktemp)"
log() { :; }
sleep() { :; }
systemctl() {
  printf '%s\n' "$*" >>"$CALLS"
  if [[ "$1" == cat ]]; then
    case "$2" in
      stunnel4.service|stunnel.service) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 0
}
''' + script[start:end] + '\ncat "$CALLS"; rm "$CALLS"\nprintf "failure:%s\\n" "${RESTART_FAILED[@]}"\n'
    calls = subprocess.run(
        ["bash", "-c", harness], check=True, capture_output=True, text=True
    ).stdout.splitlines()
    assert "restart stunnel4.service" not in calls
    assert "restart stunnel.service" not in calls
    assert "mask stunnel4.service" in calls
    assert "mask stunnel.service" in calls
    assert "failure:managed-stunnel-missing" in calls


def test_panel_reinstall_masks_distribution_units_before_starting_listener():
    script = (NODE.parent / "backend/scripts/setup_stunnel.sh").read_text()
    start = script.index("for legacy_stunnel in stunnel4 stunnel;")
    harness = r'''
set -e
CALLS="$(mktemp)"
systemctl() { printf '%s\n' "$*" >>"$CALLS"; }
STUNNEL_PORT=445
''' + script[start:] + '\ncat "$CALLS"; rm "$CALLS"\n'
    calls = subprocess.run(
        ["bash", "-c", harness], check=True, capture_output=True, text=True
    ).stdout.splitlines()
    for unit in ("stunnel4.service", "stunnel.service"):
        assert calls.index(f"mask {unit}") < calls.index(
            "enable --now autoscript-stunnel.service"
        )
