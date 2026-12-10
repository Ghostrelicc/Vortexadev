# Security & integrity

- Admin credentials are generated at install and stored root-only in
  `/etc/autoscript/agent.env`
- The panel API listens on **loopback only**; nginx terminates TLS on :443
- Node heartbeats are signed with a shared secret; panel API calls are authenticated
- SSH panel accounts are tunnel-only — no shell, no sftp, no remote commands
- Fail2ban and a secret panel path are configured by default
- The CLI is the only update path

## Official-build check

Vortexa has one source, and it is private: <https://github.com/Ghostrelicc/Vortexadev>
Cloning and updating require a GitHub access token with read access, entered during
install and stored root-only in `/etc/autoscript/agent.env`.

The repository URL, brand identity and SSH banner attribution are hardcoded and cannot
be changed from Settings, the CLI or the installer. On every start and update the panel
verifies the install still tracks that repository. Installs that fail the check are
marked **Unofficial installation**, warned about in the CLI, and refused updates.
