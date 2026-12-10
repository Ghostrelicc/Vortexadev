<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Shared page mastheads render titles and actions without explanatory descriptions; retain the optional description prop for compatibility with existing pages.
- SectionCard renders a framed card with a tinted header band, PageSection headings carry an accent bar and divider, and PageHeader closes with an accent rule; visual hierarchy lives in these shared primitives so every page gets it without per-page styling.
- Define border contrast in shared CSS tokens and shared controls rather than page-specific overrides; this keeps card and field boundaries consistent throughout the panel.
- Sidebar selection must match full path segments, and utility pages must have distinct breadcrumb labels, so similarly named pages do not activate the wrong navigation item.
- REALITY link validation shares a browser-safe module; panel and node TCP flows must agree, while XHTTP Stream One never carries Vision flow, to keep generated links compatible with actual inbounds.
- Shared-key REALITY terminates TLS once and dispatches decrypted XHTTP through VLESS fallback; retain the legacy two-hop chain only for distinct keys, avoiding repeated authentication of the same ClientHello.
- Destination presets and validation live in a browser-safe settings module; HTTP port 80 is never selected as a REALITY TLS camouflage target, and external forwarding remains explicit to preserve existing TLS services.
- Presence confirmation preserves its first observation across pending polls; session/IP joins use accountId before display names, so canonical telemetry stays visible after updates.
- Per-IP bytes are session display telemetry, passed through the heartbeat registry without accruing them into account quota ledgers.
- Heartbeat IP reports are classified by canonical account service, and silent-node IP/presence expiry shares one window so SSH snapshots cannot erase Xray clients or collapse multi-IP lists.
- Node acks list per-account failures; confirm all others.
- SSH banner/message + switches persist via their own save endpoint.
- Per-IP usage must use account-specific client socket measurements, never whole-IP packet-filter counters that mix NAT accounts; per-node measurements travel through shared storage before grouping devices.

## Panel reinstall invariant
Restoring panel data must preserve restored `agent.env` secrets because remote nodes are paired with `NODE_SHARED_SECRET`.

## Node versioning rule (MANDATORY for every AI/dev change under `node/`)

Any change to anything the nodes run — `node/install.sh`, `node/agent/**`,
`node/**` templates, systemd units, nginx/stunnel/sshd/xray config the installer
writes — MUST bump the node version in the SAME change:

1. `node/VERSION` — the authoritative value the updater reports back to the panel.
2. `node/agent/version.py` -> `FALLBACK_VERSION` (and the docstring line).
3. `node/agent/__init__.py` -> `__version__`.

Keep all three identical. Semver: patch = fix/tuning, minor = new or changed
behaviour, major = breaking panel<->node contract.

The panel uses this version to expose updates; an unbumped `node/` change never reaches installed nodes.

Current node version: **2.49.6** (install valid account speed-limit classes and preserve outbound selection). Previously:
2.12.2 speed limits became PER CONNECTED IP (each on-path client IP gets its
own full-rate class, the mark class is scaled by active IP count).
Previously: 2.12.1 (SSH accounts are TUNNEL-ONLY: the
`/usr/local/sbin/grvpn-motd` login shell no longer execs a real shell and ignores
remote commands / sftp — it prints the banner and parks the session so port
forwarding stays alive, so a client app can route internet traffic but nobody can
operate the VPS. Panel side: an account explicitly ticked for a node now pushes there
even if the node row's advertised `protocols` list lags, which is what made SSH user
assignment stick to a single node.) Previously: 1.3.3 direct SSH password auth fixed — passwords are hashed
with `crypt()` instead of `openssl passwd -6 <pw>`, which mis-parsed passwords starting
with `-`, plus a `chpasswd` fallback; panel accounts now get the
`/usr/local/sbin/grvpn-motd` login shell, which prints the node banner and then `exec`s
the real login shell, and parks non-PTY injector sessions instead of exiting so the
tunnel no longer dies right after connecting). Previously: 1.3.2 agent gained
CAP_NET_BIND_SERVICE so `nginx -t` no longer fails with "bind() to 0.0.0.0:80 failed (Permission denied)". Previously: (SSH accounts now really get created on nodes:
the agent unit no longer sandboxes `/etc` and `/home` read-only, `useradd`
failures are logged instead of swallowed, and passwords are pre-hashed and
applied with `usermod -p` so PAM cracklib can't reject them. Previously
`useradd` failed silently and every push logged "user grvpn-<x> does not exist
in /etc/passwd". Also: self-update runs in its own transient
systemd unit via `systemd-run`, so it escapes the agent's sandbox and cgroup and
is no longer killed by the restart step — the fix for "Update" never changing the
reported version; agent sandbox also allows nginx/stunnel log+cache paths so
`nginx -t` stops failing with "Read-only file system". Plus: SSH on 22 + all
Cloudflare TLS/non-TLS ports,
stunnel on every node, SSH-WS bridge restored to the proven multi-node
implementation: socket tuning, half-close EOF propagation, both directions
piped to completion, 200 OK for non-upgrade injector payloads and RFC6455
framing only when Sec-WebSocket-Key is present; server-line banner).
- REALITY keys are owned by the panel (one fleet-wide set in panel KV) and delivered to nodes in the heartbeat reply, sealed with the node's HMAC secret; nodes only self-generate as a fallback before the first delivery. Why: every node must share keys so one client link works everywhere, and the private key must never cross the wire in plaintext.

- Never name a source folder `logs`: the root .gitignore ignores any `logs` path, so its files are silently dropped from the project (Logs page parts live in src/components/activity-log).
- Each node owns a unique random auth key (minted per install, stored in node-secrets.json, 0600); once a node has a learned key the fleet NODE_SHARED_SECRET is no longer accepted for it, and rotation retires the old key only after the node answers with the new one. Why: a leaked key must never unlock other nodes.
- REALITY private keys are generated and kept on each node; the panel only sees public values via heartbeat or reality.* RPCs. Why: private keys must never leave the node.
- Named per-node configs are first-class records (panel KV nodeConfigs.v1 + accountConfigs.v1, mirrored to the subscription service); accounts store exact config IDs and nodes build one cfg-{id} inbound per enabled config. Why: renames never break accounts and every subscription link matches a real listener.
- Panel update cleanup preserves node-owned systemd units and runtime data; cross-driver recovery reads SQLite KV independently of telemetry tables so upgrades retain domains, quotas and install identity.
- Built-in config listings derive from node Xray transports and shared public-port rules, not NodeProtocol names; existing listeners remain distinct from custom config records.
- Node health reports installed-but-stopped core services as Offline; service badges read fresh heartbeat service values without local intent fallbacks, so one stopped plane cannot falsely mark another running or hide the cause.
- Config editors preserve hidden REALITY keys and short IDs; main camouflage settings retain their existing fleet scope and per-node connection fields stay separate, so editing connection settings cannot rotate credentials.
- Built-in path displays derive from the canonical client-path tables, and REALITY editor saves omit spiderX; this avoids changing listener paths or overwriting stored camouflage paths during unrelated edits.
- Account-to-node delivery badges compare protocol-qualified accounts against the newest acknowledged node set; earnings keep a durable per-account node history so moved or multi-node customers are counted once as shared and never credited to one node.
- Domain TLS checks use a raw SNI handshake and certificate-name match, never an HTTP request, because port 443 may front proxies that reject plain page loads; new domains must resolve to the node (or a CDN) before they are saved, and re-issuing always includes every existing TLS domain since the node serves one shared certificate.
- Single-account saves mirror that account's node scope to the subscription service with merge semantics, and the mirror route forwards named configs; why: a full-replace or stripped payload hid newly assigned nodes and configs from the public link.
- Panel and subscription CDN generators interpret the stored security flag as an exclusive mode; why: generating both modes contradicts the CDN editor's selection.
- Delivery reports merge web and installed-panel confirmations by newest acknowledgement; signed revision echoes, not heartbeat timestamps, establish applied account sets.
- Config stores refresh from the panel on focus and periodically, protect in-flight local writes, and notify account views without replacing unsaved selections; why: later assignments must appear without losing edits.
- Successful local user-set application records a durable delivery confirmation in the installed-panel report; why: the panel box has no remote heartbeat to acknowledge its set.
- SSH template initialization seeds only absent values and never replaces saved messages on version changes; why: reloads and upgrades must preserve admin edits.
- Both SSH bridges read through the HTTP delimiter without consuming relay frames and assemble fragmented method tokens; why: TCP packet boundaries cannot determine the payload protocol.
- MTProto proxy: own node service + own `mtproto` user-set plane billed to the Xray ledger by accountId. Why: isolated from Xray, shared enforcement.

<!-- AGENT-MEMORY:BEGIN -->
<!-- AGENT-MEMORY:END -->
