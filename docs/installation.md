# Installation

## 1. Point DNS at the panel VPS

Create an `A` record for your panel hostname (e.g. `dash.example.com`) pointing at the
panel VPS IP. Cloudflare-proxied (orange cloud) is supported — set **SSL/TLS → Full
(strict)**. DNS-only (grey cloud) works too.

## 2. Run the installer as root

```bash
# The repository is private — export a GitHub token with read access first.
export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx
bash <(curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh)
```

It asks only four things:

| Step | Question |
|---|---|
| 1 | GitHub access token for the private repository (skipped if `GITHUB_TOKEN` is set) |
| 2 | Panel hostname + admin username / password |
| 3 | Whether this VPS should also serve VPN traffic |
| 4 | Telegram bot token and admin chat ID (both optional) |

Everything else — port, path, TLS, firewall, secrets — is chosen automatically.

## 3. What the installer does

- Detects distro, package manager, architecture and hypervisor
- Installs Nginx, Python + venv, Node.js 22, Xray, stunnel, Fail2ban, acme.sh
- Checks out the latest **commit on `main`** of the official private repo
- Builds the web console bundle
- Issues TLS certificates and writes the nginx vhosts
- Creates the `autoscript-agent` systemd service (uvicorn on loopback)
- Installs the `reignovax` admin CLI
- Optionally installs a local node on the same VPS
- Prints the panel URL and credentials, and saves them to
  `/etc/autoscript/panel-credentials.txt` (root-only)

## 4. Updating

There are no releases or channels — the panel always tracks commits on `main`:

```bash
reignovax update       # fast-forward to the newest commit on main
reignovax version      # installed commit vs latest commit
reignovax set-token    # replace the stored GitHub access token
```

If the token is missing or has lost access, the update stops instead of guessing and
nothing on the server is changed.

## 5. Scaling out (optional)

The default install is a single process: in-memory maps mirrored to sqlite, heartbeats
processed inline. That comfortably serves a small fleet. For **1000+ dashboards and
10000+ nodes with every API response under 300 ms**, install the scale stack in one run:

```bash
PANEL_PROFILE=scale bash <(curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://raw.githubusercontent.com/Ghostrelicc/Vortexadev/main/backend/install.sh)
# equivalently, when running a checkout: ./install.sh --profile scale
```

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

### Prove < 300 ms at the target load

On the panel box (or any box that can reach it), with the node shared secret from
`/etc/autoscript/agent.env` and an admin JWT:

```bash
NODE_SHARED_SECRET=... node scripts/loadtest.mjs --mode scale \
  --url https://dash.example.com --token "$ADMIN_JWT" --duration 120
```

This drives **10000 nodes beating** at real cadence plus **1000 dashboards polling the live
feed**, asserts **p95 < 300 ms** with zero errors, and refuses to report a green run unless
the box is actually on the scale stack (postgres + redis + a consuming worker + a web tier
serving the shared snapshot, with the queue drained within budget at the end). Exit code
`0` = pass, `1` = budget/invariant failed, `2` = the box isn't wired for scale.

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

ReignovaX updates to the latest commit on the configured branch of the official repository.

```bash
reignovax version      # compare the installed and latest commits
reignovax update       # back up and upgrade to the latest commit
reignovax update-nodes # push the matching update across the fleet
```

Semver: `patch` = fixes, `minor` = new behaviour, `major` = breaking panel↔node
contract. Node agents carry their own version (`node/VERSION`).

## Uninstall

```bash
reignovax backup      # take a backup first
reignovax uninstall
```
