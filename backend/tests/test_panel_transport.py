import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_http_panel_routes_reject_credentials_and_keep_vpn_tunnel():
    template = (ROOT / "backend/nginx/panel.conf.tpl").read_text()
    plain = template.split("__PLAIN_LISTENS__", 1)[1].split("__TLS_LISTENS__", 1)[0]
    assert "location ^~ /api/ { return 403; }" in plain
    assert "return 302 https://__SERVER_NAMES_REDIRECT__" in plain
    assert "proxy_pass http://grvpn_panel_web/api/" not in plain
    assert "proxy_pass         http://127.0.0.1:10000;" in plain


def test_backup_fails_closed_and_is_private_under_permissive_umask(tmp_path):
    source = (ROOT / "backend/cli.sh").read_text()
    function = re.search(r"backup_now\(\) \{[\s\S]*?\n\}", source).group()
    function = function.replace('/root/autoscript-backup-', str(tmp_path / 'backup-'))
    common = 'ok(){ :; }; warn(){ :; }; CONF_DIR=/unused;\n' + function
    fake = 'tar(){ printf "fictional" > "$2"; };\n'
    subprocess.run(["bash", "-c", common + '\numask 022\n' + fake + 'backup_now'], check=True)
    archives = list(tmp_path.glob('backup-*.tar.gz'))
    assert len(archives) == 1
    assert archives[0].stat().st_mode & 0o777 == 0o600
    result = subprocess.run(["bash", "-c", common + '\ntar(){ return 1; }; backup_now'])
    assert result.returncode == 1
    assert list(tmp_path.glob('backup-*.tar.gz')) == []

def _cli_function(name):
    source = (ROOT / "backend/cli.sh").read_text()
    one_line = re.search(rf"^{name}\(\) \{{[^\n]*\}}$", source, re.M)
    if one_line:
        return one_line.group()
    return re.search(rf"^{name}\(\) \{{[\s\S]*?\n\}}", source, re.M).group()


def test_panel_port_change_rerenders_web_routing_and_keeps_dash_url(tmp_path):
    calls = tmp_path / "calls"
    script = "\n".join([
        "set -euo pipefail",
        f"CALLS={calls}",
        "PANEL_DOMAIN=panel.example.com PANEL_PORT=41000 WEB_INTERNAL_PORT=42000",
        "CF_PORTS_ALL='443 80'",
        "ask(){ printf -v \"$2\" '%s' 43000; }",
        "die(){ echo \"die:$*\"; exit 9; }; warn(){ :; }; ok(){ echo \"$*\"; }",
        "set_env(){ echo \"env:$1=$2\" >>\"$CALLS\"; }",
        "set_setting(){ echo \"setting:$1=$2\" >>\"$CALLS\"; }",
        "ss(){ :; }; ufw(){ :; }",
        "sync_panel_web(){ echo sync:$PANEL_PORT >>\"$CALLS\"; }",
        _cli_function("panel_url"),
        _cli_function("change_panel_port"),
        "change_panel_port",
    ])
    result = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True)
    assert calls.read_text().splitlines() == [
        "env:PANEL_PORT=43000", "setting:panel.port=43000", "sync:43000",
    ]
    assert "https://panel.example.com/dash/" in result.stdout
    assert ":43000/" not in result.stdout


def test_panel_port_change_rejects_web_service_port(tmp_path):
    script = "\n".join([
        "PANEL_PORT=41000 WEB_INTERNAL_PORT=42000 CF_PORTS_ALL='443'",
        "ask(){ printf -v \"$2\" '%s' 42000; }",
        "die(){ echo \"die:$*\"; exit 9; }; set_env(){ exit 3; }",
        _cli_function("change_panel_port"),
        "change_panel_port",
    ])
    result = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    assert result.returncode == 9
    assert "web service" in result.stdout
