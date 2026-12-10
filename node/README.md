# grvpn-node

Standalone **node agent** for the GRVPN multi-node control plane. This folder
is laid out as if it were its own GitHub repository (`grvpn-node`) so it can be
lifted out and published without dragging the panel/bot/db along with it.

The **master** (panel) never runs this agent — the master auto-registers
itself as `local-01` and is always online while the panel process is up.
Only *remote* worker boxes run the code in this folder.

```
node/
├─ README.md            ← you are here
├─ LICENSE
├─ install.sh           ← one-liner bootstrapper (curl | bash)
├─ Makefile             ← dev shortcuts (fmt, run, systemd)
├─ agent/
│  ├─ __init__.py
│  ├─ main.py           ← entrypoint: python -m agent --mode=node
│  ├─ config.py         ← env parsing + on-disk state
│  ├─ handshake.py      ← POST /api/public/node-handshake with mTLS
│  ├─ heartbeat.py      ← 15 s keepalive with CPU/RAM/NIC snapshot
│  ├─ rpc.py            ← mTLS HTTPS server the master calls into
│  └─ services/
│     ├─ xray.py        ← reload / status / user sync
│     ├─ nginx.py       ← cert + vhost apply
│     ├─ ssh.py         ← account provision / traffic scrape
│     └─ zivpn.py       ← users.json reconcile + service restart
├─ systemd/
│  └─ autoscript-node.service
└─ tests/
   └─ smoke_test.py
```

## Contract with the master

| Endpoint (on **master**)                    | Direction | Purpose                                 |
| ------------------------------------------- | --------- | --------------------------------------- |
| `POST /api/public/node-handshake`           | node → M  | first-boot enrolment, pins client cert  |
| `POST /api/public/node-heartbeat`           | node → M  | 15 s live telemetry                     |
| `POST /api/public/node-webhook`             | node → M  | async events (strike, cert renewal…)    |

| Endpoint (on **node**, mTLS+bearer)         | Direction | Purpose                                 |
| ------------------------------------------- | --------- | --------------------------------------- |
| `POST /rpc/users.apply`                     | M → node  | full/partial user set for xray/ssh/zi   |
| `POST /rpc/service.restart`                 | M → node  | restart xray / nginx / zivpn / self     |
| `POST /rpc/config.apply`                    | M → node  | push hosts matrix, ports, SNI overrides |
| `GET  /rpc/status`                          | M → node  | on-demand status (also used for probes) |

Every RPC requires **both**:

* a client TLS cert issued by the master's private CA (pinned at install), and
* `Authorization: Bearer <bearerSecret>` from the panel's Nodes page.

## Install (production)

Run once on a fresh Ubuntu 22.04+ box, replacing the URL / token with what the
panel shows under **Nodes → ⋯ → Install script**:

```bash
curl -fsSL https://panel.example.com/api/public/node-install/<token> \
  | sudo NODE_ID=nl-ams-01 MASTER=https://panel.example.com bash
```

The installer:

1. Installs `xray`, `nginx`, `zivpn`, `iptables`, `acme.sh`.
2. Drops the client cert + CA pin into `/etc/autoscript/mtls/`.
3. Locks the agent port to the panel's allow-listed IPs.
4. Enables `autoscript-node.service` and hands off to the master.

## Running on Oracle Cloud Free Tier

The installer applies a per-source limit of **20 new SSH handshakes per minute**
with a burst of **10**. It applies only to inbound `NEW` TCP packets on port 22;
loopback and `ESTABLISHED,RELATED` sessions are not touched. This reduces
connection-storm signatures without disconnecting an admin or tunnel session.
Containers skip this firewall addition cleanly.

Netbench throttling is opt-in and defaults to off. For abuse-prone instances,
set the following in `/etc/default/autoscript-node` and restart the agent:

```bash
NETBENCH_THROTTLE=1
NETBENCH_MAX_BYTES=5000000       # cap each download benchmark to 5 MB
NETBENCH_MIN_INTERVAL_SEC=900    # no more than one benchmark per 15 minutes
```

This repository cannot override Oracle's network fabric. Persistent blocks
still require an OCI-side review of Security Lists and DDoS/abuse protection.

## Local development

```bash
cd node
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
export NODE_ID=dev-01 MASTER=http://localhost:8080 BEARER=devsecret
python -m agent --mode=node --port=4001
```

## Publishing as its own repo

```bash
git subtree split --prefix=node -b node-repo
git push git@github.com:your-org/grvpn-node.git node-repo:main
```

The panel's install script points at whichever origin serves this repo's
`install.sh` — flip `INSTALL_ORIGIN` in the panel settings to hand out
either the local `/api/public/node-install/…` build or the public GitHub
release tarball.
