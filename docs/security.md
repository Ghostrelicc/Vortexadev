# Security & integrity

- Admin credentials are generated at install and stored root-only in
  `/etc/autoscript/agent.env`
- The panel API listens on **loopback only**; nginx terminates TLS on :443
- Node heartbeats are signed with a shared secret; panel API calls are authenticated
- SSH panel accounts are tunnel-only — no shell, no sftp, no remote commands
- Fail2ban and a secret panel path are configured by default
- The CLI is the only update path

## Source access and GitHub credentials

Use GitHub without credentials when `Ghostrelicc/Vortexadev` is publicly accessible. If the repository requires authentication, use a fine-grained token scoped to it with **Contents: Read-only**.

Authenticated Git operations require Git 2.31 or later. The token is stored in the root-only `/etc/autoscript/agent.env` file and kept out of the checkout URL. The installed panel checkout is root-only. If an older version put the token in the Git remote, update first and revoke the old token in GitHub. If you still need repository credentials, save a new token with `reignovax set-token`.

A VPS administrator with root access can copy the files installed on that VPS. Keep the panel on infrastructure you control if customers should have dashboard access without repository or server access.

## Official update source

Build Info reports whether the checkout tracks the official GitHub repository. The CLI fetches updates from that repository over HTTPS. The origin check identifies the configured repository. It does not verify that files on disk were unmodified.
