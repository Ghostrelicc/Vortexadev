# Installation

## 1. Point DNS at the panel VPS

Create an `A` record for your panel hostname (e.g. `dash.example.com`) pointing at the
panel VPS IP. Cloudflare-proxied (orange cloud) is supported — set **SSL/TLS → Full
(strict)**. DNS-only (grey cloud) works too.

## 2. Run the installer as root

Follow the [ReignovaX VPN install commands](../README.md#install-the-panel) from an interactive root shell.

The installer selects the latest **stable GitHub Release** by default. Add `--dev` to install the latest `dev` branch code instead, or run `sudo bash backend/install.sh` from a repository checkout to install that working tree (uncommitted edits included).

It asks only four things:

| Step | Question |
|---|---|
| 1 | Panel hostname + admin username / password |
| 2 | Whether this VPS should also serve VPN traffic |
| 3 | Telegram bot token and admin chat ID (both optional) |
| 4 | GitHub read token, only when GitHub requires authentication and no token was supplied |

A public repository needs no token at all.

Everything else — port, path, TLS, firewall, secrets — is chosen automatically.

## 3. What the installer does

- Detects distro, package manager, architecture and hypervisor
- Installs Nginx, Python + venv, Node.js 22, Xray, stunnel, Fail2ban, acme.sh
- Installs the selected build: the latest **stable release** (default), the latest `dev` commit, or the local checkout when the script runs from one
- Builds the web console bundle
- Issues TLS certificates and writes the nginx vhosts
- Creates the `autoscript-agent` systemd service (uvicorn on loopback)
- Installs the `reignovax` admin CLI
- Optionally installs a local node on the same VPS
- Prints the panel URL and credentials, and saves them to
  `/etc/autoscript/panel-credentials.txt` (root-only)

## 4. Updating

Public panels track the **stable** channel: the latest published `vX.Y.Z` GitHub Release, cut from a tested `main` commit.

```bash
reignovax update          # latest stable release (default)
reignovax update --dev    # latest dev branch build (test VPS)
reignovax update --stable # switch back to the stable channel
reignovax version         # channel, installed build vs latest
reignovax set-token       # replace the saved GitHub token (only if needed)
```

The installer trusts a local checkout only when it is an unmodified clone of the official repository (origin, clean worktree and a published `HEAD`). A modified or non-official clone automatically installs the official release instead; maintainers testing unpublished edits can set `REIGNOVAX_ALLOW_LOCAL=1`. A panel installed from a verified local checkout stays on the `local` channel: it reports the installed commit and pulls nothing from GitHub until you switch to `--stable` or `--dev`. The updater saves local source changes and checks out the fetched build. If GitHub requires authentication and the saved token has lost access, use `reignovax set-token` and retry the update.

## Release workflow (maintainers)

1. Push changes to the `dev` branch and test a panel installed with `--dev`.
2. Merge the tested changes into `main` (keep it protected).
3. Publish a GitHub Release from the tested `main` commit with a `vX.Y.Z` tag.

Public installs and `reignovax update` only accept releases whose tag matches
`vX.Y.Z` and that are neither drafts nor pre-releases. Until the first release
exists, install with `--dev`.

Contributors test their own edits by installing from a clone (`sudo bash
backend/install.sh`). The installer only trusts an unmodified official
checkout; a modified or non-official clone installs the official release
instead (`REIGNOVAX_ALLOW_LOCAL=1` bypasses this for maintainers). Verified
checkouts run the `local` channel and only move to GitHub builds with an
explicit `reignovax update --dev` or `--stable`.

## 5. Scaling out (optional)

The default install is a single process: in-memory maps mirrored to sqlite, heartbeats
processed inline. For larger fleets, the scale profile provisions a shared data store and background workers:

After downloading the installer with the README commands, use `PANEL_PROFILE=scale bash ./reignovax-install.sh` as the install command.

`--profile scale` is pure sugar over the individual `PANEL_*` switches, so **omitting it
leaves the single-VPS install byte-for-byte unchanged.** With it, one run:

- Provisions and enables **Postgres** and **Redis** (per-install password, never hardcoded).
- Sets the durable driver to Postgres (`PANEL_DB=postgres`) and runs the schema migration.
- Turns on the **background queue** (`PANEL_QUEUE=1`) and installs the `autoscript-worker`
  service, so heavy heartbeat accounting leaves the web request loop entirely.
- Runs the web tier on **every core** (`WEB_CLUSTER=auto`) — independent processes, so one
  slow request can't head-of-line the others.
- Points the web tier at the worker's **shared feed snapshot** in Redis (a systemd drop-in
  sets `PANEL_ROLE=web` on the web unit only, never in the shared env file, so the worker
  stays the sole ingest owner). Every web process then serves identical, real fleet data.

Each process is independent and multi-core; the single worker owns ingest and publishes one
snapshot the whole web fleet reads. This is why adding web cores never divides the feed into
empty per-process views.

**Verify the stack is wired correctly** (all four should be `true` / `"shared"`):

```bash
source /etc/autoscript/agent.env
printf 'header = "X-Internal-Token: %s"\n' "$BOT_INTERNAL_TOKEN" |
  curl --fail --silent --show-error --config - "http://127.0.0.1:${WEB_INTERNAL_PORT}/api/status" |
  jq '.runtime | {postgres:.flags.postgres, redis:.redis.connected, queue:.queue.consuming, feed:.feed.source}'
```

**Multi-box** (documented, not automated by the profile): point `PANEL_PG_URL` and
`PANEL_REDIS_URL` at shared Postgres/Redis services, run one `PANEL_ROLE=worker` box, and add
web boxes with `PANEL_ROLE=web` behind your load balancer. They all read the same shared
snapshot — the same mechanism the single-box cluster uses.

### Adding nodes later

Nodes pair against the **running** panel — no panel reinstall, no downtime. In the panel:
**Nodes → Add node**, then copy the generated one-liner and run it as root on the fresh VPS:

```bash
curl -fsSL "https://dash.example.com/api/public/node-install/<id>?port=<port>" \
  | sudo NODE_ID=<id> MASTER=https://dash.example.com AGENT_PORT=<port> bash
```

The node installs its agent, presents its TLS fingerprint, and completes an HMAC-signed
handshake with the panel; within a few seconds it reports **online** and streams heartbeats
into the shared feed. Repeat for each new edge node.

## First run checklist

1. Open the panel URL and sign in with the printed credentials
2. Add a node and run the generated installer on that VPS
3. Wait for the node to report **online** on the Dashboard
4. *(Optional)* add a WARP outbound for that node and press **Install**
5. Create an account, tick the node, choose protocols and outbound, export the config

## Versions & updates

ReignovaX updates through release channels:

| Channel | Source |
| --- | --- |
| `stable` | Latest published `vX.Y.Z` GitHub Release, cut from `main` |
| `dev` | Latest commit on the `dev` branch (test VPSes) |
| `local` | The checkout the panel was installed from; no upstream |

```bash
reignovax version       # channel, installed build vs latest
reignovax update        # stable release
reignovax update --dev  # dev branch
reignovax update-nodes  # push the matching update across the fleet
```

Semver: `patch` = fixes, `minor` = new behaviour, `major` = breaking panel↔node
contract. Node agents carry their own version (`node/VERSION`).

## Uninstall

```bash
reignovax backup      # take a backup first
reignovax uninstall
```
