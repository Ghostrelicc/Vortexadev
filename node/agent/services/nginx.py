import os
import pathlib
import re
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager


PROFILES = pathlib.Path("/etc/nginx/snippets/grvpn-custom-profiles.conf")
MANAGED_VHOST = pathlib.Path("/etc/nginx/conf.d/grvpn-node.conf")
_profile_lock = threading.RLock()
_listen = re.compile(r"^(\s*)listen\s+(?:\[::\]:)?(\d+)\b[^;]*;\s*$")
_saved_listen = re.compile(r"^(\s*)# reignovax-disabled-listen (listen .+;)\s*$")
_temporary = re.compile(r"^\s*listen unix:/run/reignovax-nginx-retired-\d+\.sock;\s*$")


def profile_routes(profiles: list[dict]) -> str:
    paths: dict[str, list[dict]] = {}
    for profile in profiles:
        if profile.get("nginxShared"):
            paths.setdefault(profile["path"], []).append(profile)
    locations = ['location @grvpn_profile_ssh { proxy_pass http://127.0.0.1:10080; include /etc/nginx/snippets/grvpn-ws.conf; }'] if paths else []
    for path, rules in sorted(paths.items()):
        if not re.fullmatch(r"/[a-zA-Z0-9._/-]{1,200}", path):
            raise ValueError("Invalid Nginx profile path")
        kind = {rule["transport"] == "xhttp" for rule in rules}
        if len(kind) != 1:
            raise ValueError(f"Nginx path {path} cannot be shared between xHTTP and WebSocket profiles")
        xhttp = kind.pop()
        lines = [f"location {'^~' if xhttp else '='} {path} {{", '    set $grvpn_profile_target "";']
        for rule in sorted(rules, key=lambda entry: entry["port"]):
            port, listen = rule["port"], rule["listenPort"]
            if type(port) is not int or type(listen) is not int or not (1 <= port <= 65535 and 1 <= listen <= 65535):
                raise ValueError("Invalid Nginx forwarding port")
            lines.append(f'    if ($server_port = {port}) {{ set $grvpn_profile_target 127.0.0.1:{listen}; }}')
        snippet = "xh" if xhttp else "ws"
        lines.extend(['    error_page 418 = @grvpn_profile_ssh;', '    if ($grvpn_profile_target = "") { return 418; }',
                      "    proxy_pass http://$grvpn_profile_target;",
                      f"    include /etc/nginx/snippets/grvpn-{snippet}.conf;", "}"])
        locations.append("\n".join(lines))
    return "\n".join(locations) + "\n" if locations else ""


def _write_routes(text: str, path: pathlib.Path = PROFILES) -> None:
    name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as file:
            name = pathlib.Path(file.name)
            file.write(text)
        name.chmod(0o644)
        os.replace(name, path)
    finally:
        if name is not None:
            name.unlink(missing_ok=True)


def managed_port_text(text: str, ports: set[int]) -> str:
    found = set()
    result = []
    for line in text.splitlines():
        if _temporary.fullmatch(line):
            continue
        saved = _saved_listen.fullmatch(line)
        if saved:
            line = saved[1] + saved[2]
        match = _listen.fullmatch(line)
        if not match or int(match[2]) not in ports:
            result.append(line)
            continue
        port = int(match[2])
        result.append(match[1] + "# reignovax-disabled-listen " + line.strip())
        if port not in found:
            result.append(match[1] + f"listen unix:/run/reignovax-nginx-retired-{port}.sock;")
        found.add(port)
    if found != ports:
        raise ValueError("Nginx has no managed listener for " + ", ".join(map(str, sorted(ports - found))))
    return "\n".join(result) + "\n"


def check_managed_ports(ports: set[int]) -> None:
    if not ports:
        return
    managed_port_text(MANAGED_VHOST.read_text(encoding="utf-8"), ports)
    dump = subprocess.run(["nginx", "-T"], capture_output=True, text=True, timeout=12, check=False)
    if dump.returncode:
        raise ValueError("Cannot verify ownership because Nginx configuration is invalid")
    source = ""
    for line in dump.stdout.splitlines():
        if line.startswith("# configuration file ") and line.endswith(":"):
            source = line[len("# configuration file "):-1]
        listener = re.match(r"\s*listen\s+([^;\s]+)", line)
        if not listener or pathlib.Path(source) == MANAGED_VHOST:
            continue
        port = listener[1].rsplit(":", 1)[-1]
        if port.isdecimal() and int(port) in ports:
            raise ValueError(f"Port {port} also belongs to a different Nginx virtual host")


def _reload_managed() -> None:
    result = subprocess.run(["systemctl", "reload-or-restart", "nginx"], capture_output=True, text=True, timeout=20, check=False)
    if result.returncode != 0:
        raise ValueError("Nginx could not switch the managed ports")


@contextmanager
def stage_managed_ports(profiles: list[dict], port_owner, validate_xray):
    wanted = {profile["port"] for profile in profiles if profile.get("directFrontend")}
    with _profile_lock:
        if not MANAGED_VHOST.is_file():
            if wanted:
                raise ValueError("This node has no managed Nginx virtual host")
            yield False
            return
        original = MANAGED_VHOST.read_text(encoding="utf-8")
        prior = {int(match[2]) for line in original.splitlines() if (saved := _saved_listen.fullmatch(line))
                 and (match := _listen.fullmatch(saved[1] + saved[2]))}
        if prior == wanted:
            yield False
            return
        check_managed_ports(wanted)
        validate_xray()
        interim = managed_port_text(original, prior | wanted)
        final = managed_port_text(original, wanted)
        entered = False
        switched = False
        try:
            if interim != original:
                _write_routes(interim, MANAGED_VHOST)
                valid, detail = config_valid()
                if not valid:
                    raise ValueError("Nginx could not release the selected ports: " + detail)
                switched = True
                _reload_managed()
                for _ in range(25):
                    if all(not port_owner(port) for port in wanted - prior):
                        break
                    time.sleep(0.2)
                else:
                    raise ValueError("The selected port is still occupied after releasing Nginx")
            entered = True
            yield True
            if final != interim:
                _write_routes(final, MANAGED_VHOST)
                valid, detail = config_valid()
                if not valid:
                    raise ValueError("Nginx could not restore the released ports: " + detail)
                _reload_managed()
        except BaseException:
            _write_routes(original, MANAGED_VHOST)
            if switched and not entered:
                _reload_managed()
            raise


@contextmanager
def stage_profile_routes(profiles: list[dict]):
    wanted = profile_routes(profiles)
    with _profile_lock:
        prior = PROFILES.read_text(encoding="utf-8") if PROFILES.is_file() else ""
        if wanted == prior:
            yield False
            return
        if not MANAGED_VHOST.is_file() or str(PROFILES) not in MANAGED_VHOST.read_text(encoding="utf-8"):
            raise ValueError("Rebuild this node’s managed Nginx config before enabling profile forwarding")
        _write_routes(wanted)
        reload_attempted = False
        try:
            valid, detail = config_valid()
            if not valid:
                raise ValueError("Nginx rejected the profile routes: " + detail)
            yield True
            reload_attempted = True
            result = subprocess.run(["systemctl", "reload-or-restart", "nginx"], capture_output=True, text=True, timeout=20, check=False)
            if result.returncode != 0:
                raise ValueError("Nginx could not reload the profile routes")
        except BaseException:
            _write_routes(prior)
            if reload_attempted:
                restart()
            raise


def config_valid() -> tuple[bool, str]:
    try:
        result = subprocess.run(["nginx", "-t"], capture_output=True, text=True, timeout=12, check=False)
        return result.returncode == 0, (result.stderr or result.stdout).strip()[-700:]
    except (OSError, subprocess.SubprocessError) as error:
        return False, str(error)


def is_up() -> bool:
    r = subprocess.run(["systemctl", "is-active", "nginx"], capture_output=True, text=True)
    return r.stdout.strip() == "active"


def restart() -> None:
    if not config_valid()[0]:
        return
    # A plain reload cannot revive an inactive/failed unit. All node recovery
    # paths use this helper, so reload a healthy service without disruption and
    # start it again when it was stopped during an update or service failure.
    subprocess.run(["systemctl", "reload-or-restart", "nginx"], check=False)
