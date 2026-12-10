from pathlib import Path


INSTALLER = Path(__file__).resolve().parents[1] / "install.sh"


def test_ssh_hashlimit_only_filters_new_non_loopback_connections():
    text = INSTALLER.read_text()
    assert "GRVPN_SSH_RATE" in text
    assert "--dport 22 -m conntrack --ctstate NEW -j GRVPN_SSH_RATE" in text
    assert "! -i lo -p tcp --dport 22" in text
    assert "--hashlimit-upto 20/minute" in text
    assert "--hashlimit-burst 10" in text
    assert "--hashlimit-mode srcip" in text
    # The SSH chain sees only NEW packets; existing sessions and loopback do
    # not enter it and therefore cannot be dropped by its final DROP rule.
    assert "--ctstate ESTABLISHED,RELATED -j GRVPN_SSH_RATE" not in text
    ssh_rules = [line.strip() for line in text.splitlines() if "--dport 22" in line and "GRVPN_SSH_RATE" in line]
    assert all(not line.startswith("-i lo ") for line in ssh_rules)
