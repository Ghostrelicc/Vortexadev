# Security & integrity

- Admin credentials are generated at install and stored root-only in
  `/etc/autoscript/agent.env`
- The panel API listens on **loopback only**; nginx terminates TLS on :443
- Node heartbeats are signed with a shared secret; panel API calls are authenticated
- SSH panel accounts are tunnel-only — no shell, no sftp, no remote commands
- Fail2ban and a secret panel path are configured by default
- The CLI is the only update path

## Source access and GitHub credentials

Keep `Ghostrelicc/Vortexadev` private. Use a fine-grained GitHub token scoped to that repository with **Contents: Read-only**. Install and update the panel only on servers you control.

The installer and updater require Git 2.31 or later. They use the credential for GitHub requests without embedding it in the checkout URL. The token lives in the root-only `/etc/autoscript/agent.env` file. The installed panel checkout is root-only. If you installed an older version that put the token in the Git remote, update first, then revoke the old token in GitHub and configure a new one with `reignovax set-token`.

A VPS administrator with root access can copy the files installed on that VPS. Keep the panel on infrastructure you control if customers should have dashboard access without repository or server access.

## Official update source

Build Info reports whether the checkout tracks the official GitHub repository. The CLI fetches updates from that repository over HTTPS. The origin check identifies the configured repository. It does not verify that files on disk were unmodified.
