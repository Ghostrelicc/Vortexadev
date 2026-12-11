# Admin CLI

```bash
reignovax                 # interactive menu
reignovax status          # services, release, authenticity
reignovax version         # installed vs. latest commit
reignovax update          # back up and update to the latest official commit
reignovax update-nodes    # push the update to the whole fleet
reignovax restart         # restart the stack
reignovax repair          # re-apply services and nginx config
reignovax logs            # tail panel / agent logs
reignovax backup          # back up config + database
reignovax doctor          # check the panel without changing it
reignovax doctor --repair # check and repair the panel
reignovax node status     # show the panel and local node service status
reignovax node update ID  # update one node
reignovax account list 50 # list account metadata without credentials
reignovax account --help # show usage
reignovax set-domain      # change the panel hostname (re-issues TLS)
reignovax set-path        # change the secret panel path
reignovax reset-user      # change the admin username
reignovax reset-pass      # change / regenerate the admin password
reignovax maintenance on  # show the maintenance page
reignovax uninstall       # remove everything
```

The CLI is the only update path — updates cannot be triggered from the web UI.

`reignovax update` backs up panel data, saves any local source changes, and checks out the fetched commit. It prints the Git references for saved changes and any local commits that diverged from GitHub. To inspect them later, run `git -C /opt/autoscript for-each-ref refs/reignovax/updates`.

If the old `vortexa update` command stops because of local changes, run the new updater once from the official `main` branch after the fix is published. Run this as root on the VPS with its existing GitHub credentials.

```bash
(
  set -e
  cd /opt/autoscript
  git fetch origin main
  updater=$(mktemp /root/reignovax-update.XXXXXX)
  trap 'rm -f -- "$updater"' EXIT
  git show FETCH_HEAD:backend/cli.sh > "$updater"
  bash "$updater" update
)
```

Node agent 3.0.0 uses the SSH login format `newbarnd-username`. Update the panel first, then update every SSH node and redistribute SSH connection profiles. Existing profiles require the new login.
