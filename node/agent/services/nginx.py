import subprocess


def is_up() -> bool:
    r = subprocess.run(["systemctl", "is-active", "nginx"], capture_output=True, text=True)
    return r.stdout.strip() == "active"


def restart() -> None:
    checked = subprocess.run(["nginx", "-t"], check=False)
    if checked.returncode != 0:
        return
    # A plain reload cannot revive an inactive/failed unit. All node recovery
    # paths use this helper, so reload a healthy service without disruption and
    # start it again when it was stopped during an update or service failure.
    subprocess.run(["systemctl", "reload-or-restart", "nginx"], check=False)
