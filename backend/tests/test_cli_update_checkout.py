from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[2]


def test_update_adopts_fetched_source_and_keeps_local_work(tmp_path):
    def git(*args):
        return subprocess.run(["git", *args], cwd=tmp_path, check=True,
                              capture_output=True, text=True).stdout.strip()

    git("init", "-b", "main")
    git("config", "user.email", "qa@example.test")
    git("config", "user.name", "Update Test")
    source = tmp_path / "source.txt"
    note = tmp_path / "extra.txt"
    runtime = tmp_path / ".env"
    source.write_text("installed", encoding="utf-8")
    git("add", "source.txt")
    git("commit", "-m", "Installed")
    git("checkout", "-b", "official")
    source.write_text("upstream", encoding="utf-8")
    note.write_text("upstream extra", encoding="utf-8")
    git("add", ".")
    git("commit", "-m", "Fetched")
    target = git("rev-parse", "HEAD")
    git("checkout", "main")
    source.write_text("local commit", encoding="utf-8")
    git("commit", "-am", "Local commit")
    local_head = git("rev-parse", "HEAD")
    source.write_text("staged edit", encoding="utf-8")
    git("add", "source.txt")
    source.write_text("unstaged edit", encoding="utf-8")
    runtime.write_text("runtime data", encoding="utf-8")
    note.write_text("untracked edit", encoding="utf-8")

    cli = (ROOT / "backend/cli.sh").read_text(encoding="utf-8")
    checkout = "checkout_update() {" + cli.split("checkout_update() {", 1)[1].split("\nupdate_now()", 1)[0]
    script = 'set -euo pipefail\nREPO_BRANCH=main\ndie(){ printf "%s\\n" "$*" >&2; exit 1; }; ok(){ :; }\n'
    subprocess.run(["bash", "-c", script + checkout + '\ncheckout_update "$1"', "test", target],
                   cwd=tmp_path, check=True, capture_output=True, text=True)

    assert git("rev-parse", "HEAD") == target
    assert source.read_text(encoding="utf-8") == "upstream"
    assert note.read_text(encoding="utf-8") == "upstream extra"
    assert runtime.read_text(encoding="utf-8") == "runtime data"
    refs = git("for-each-ref", "--format=%(refname)", "refs/reignovax/updates").splitlines()
    head = next(ref for ref in refs if ref.endswith("/head"))
    stash = next(ref for ref in refs if ref.endswith("/worktree"))
    assert git("rev-parse", head) == local_head
    assert git("show", f"{stash}:source.txt") == "unstaged edit"
    assert git("show", f"{stash}^2:source.txt") == "staged edit"
    assert git("show", f"{stash}^3:extra.txt") == "untracked edit"
