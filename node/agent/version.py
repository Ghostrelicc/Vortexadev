"""Node agent version.

Semantic versioning, current release 3.17.0: Provision ZiVPN with the official zahidbd2/udp-zivpn installer on fresh installs and converge existing nodes during updates, keeping the configured port and panel-managed passwords, retiring the legacy grvpn-zivpn unit and NAT chain, and matching the official service unit, certificate and buffers. Previous release 3.16.0: Open and redirect the ZiVPN app's 6000-19999 UDP port range to the configured listener, report missing/invalid ZiVPN configs as not ready, and keep the built-in Salamander obfs without restarting live clients on settings changes. Previous release 3.15.0: Extended 3x-ui transport parity (FinalMask shared/outbound masks with client-only mask projection, QUIC hop parameters, externalProxy fronting fan-out, ECH socket/server options, HTTP/2 and xHTTP uplink tuning, new socket-option strategies and system/network selectors) plus per-profile VLESS/TLS/REALITY/sockopt controls. Previous release 3.14.0: Apply panel-wide Xray protocol settings (sniffing, VLESS Vision/testseed/disableFlow, TLS and REALITY security, socket options with custom sockopt) and per-profile controls to built-in and custom inbounds, with matching flow suppression in generated links. Previous release 3.13.3: Drop legacy ZiVPN resolver/outbound config fields that stopped the bundled daemon from starting, repair existing configs, and clear failed systemd state on restart. Previous release 3.13.2: Validate the requested encryption settings when keys are changed or cleared. Previous release 3.13.0: Report installed TLS certificate health and renewal results. Previous release 3.12.0: Verify and repair ZiVPN UDP listeners, support port hopping and apply managed fleet OBFS settings. Previous release 3.11.0: Stage and verify HTTP certificate challenges and manage protocol updates. Previous release 3.10.0: Apply managed WebSocket heartbeat and xHTTP listener tuning. Previous release 3.9.0: Preflight Xray routes, synchronize rule files, and coordinate managed Nginx port forwarding and release. Previous release 3.8.0: Sync scoped GeoIP and GeoSite rules, validate candidates before publishing, and extend managed VLESS reverse connections. Previous release 3.7.0: Validate and serve dedicated TCP FinalMask profiles and loopback-only VLESS reverse proxies. Previous release 3.6.0: Configure advanced TLS and socket options, managed fallbacks, and custom VMess and Trojan REALITY. Previous release 3.5.0: Validate advanced Xray transport objects. Previous release 3.4.0: Generate managed ECH and ML-DSA keys, enforce mTLS for RPC, and support additional inbound options. Previous release 3.2.0: Xray version installs validate the config and restart, rolling back to the previous binary when a new build fails; custom configs support VLESS encryption/decryption, xHTTP mode, host header override, gRPC multiMode toggle, XTLS Vision over TCP+TLS, inbound sniffing/sockopt/allocation and client mux/XHTTP XMUX settings. Previously 3.1.0: SSH logins accept the ReignovaX namespace and legacy prefixes, and session reports resolve prefixed or bare logins. Previously 3.0.14: ReignovaX VPN node and SSH banner branding. Previously 3.0.13: separate direct TCP TLS and TCP REALITY from web listeners. Previously 3.0.12: confirm working protocols separately and open dedicated TCP TLS during node updates. Previously 3.0.11: advertise direct TCP endpoints and repair ZiVPN account delivery. Previously 3.0.10: scope device restrictions and preserve TCP REALITY connections. Previously 3.0.9: run certificate issuance as a tracked node job. Previously 3.0.8: preserve VPN routing during certificate issuance. Previously 3.0.7: retry failed Xray delivery and preserve working REALITY settings. Previously 3.0.6: preserve TCP half-close traffic, normalize REALITY inbound Vision, and shape WARP accounts on directly reachable client addresses. Previously 3.0.5: install Telegram MTProto automatically on new local nodes. Previously 3.0.4: preserve custom Xray apply confirmations across agent restarts. Previously 3.0.3: report Xray TCP ports and use the available REALITY listener. Previously 3.0.2: harden node installation and enrollment. Previously 3.0.1: repair Xray fallback routing and verify session disconnects. Previously 3.0.0: adopt the new SSH login namespace. Previously 2.49.6: fix invalid speed-limit class IDs. Previously 2.49.5: failed SSH WARP routes are reported and retried. Previously 2.49.4: SSH WARP loads a valid isolated WireGuard profile and reloads rotated identities. Previously 2.49.3: a disconnected account goes offline within about a minute (WireGuard/AmneziaWG need received keepalive bytes in the last 40 s, not just a handshake from the last 3 minutes; Xray presence window 30 s). Previously 2.49.2: on the server that also hosts the panel, a device-limit strike only cuts that account's connections and never firewall-blocks the address, so testing a VPN from the admin's own PC can no longer lock the panel out. Previously 2.49.1: with several devices on one account, a device that disconnects drops off the connected-address list within about two minutes even while the other devices stay online (traffic on the account only keeps recently proven addresses listed). Previously 2.49.0: the panel can install, reinstall, uninstall, turn on, turn off and restart each protocol (Xray, ZIVPN, WireGuard, AmneziaWG, Telegram proxy; SSH repair/restart only) on an installed server, and a protocol the admin turned off is never started again by the agent or by updates. Previously 2.48.1: each WireGuard/AmneziaWG server checks every minute that its UDP accept rule is the FIRST INPUT rule (a cloud image REJECT above it is moved below), re-checks IPv6 and firewalld openings, starts a stopped interface again and restores its peers, and never treats a failed restart as applied; a disconnected Xray customer goes offline even while another connection from the same address (such as the admin's open panel tab) stays open. Previously 2.48.0: each server reports its own public address with its WireGuard, AmneziaWG and Telegram proxy facts, so their configs dial the server itself instead of the Cloudflare address the heartbeat arrived from (connected but no handshake). Previously 2.47.3: a customer connected straight to the server stays online through a long download even when the device sends nothing (its own open connection proves it is there). Previously 2.47.2: a customer behind a CDN goes offline within about a minute of disconnecting, because download bytes the CDN keeps pulling into a dead stream no longer count as online (they are still billed). Previously 2.47.1: XHTTP/WS/gRPC over Cloudflare pass the customer's real address (CF-Connecting-IP, trusted only from Cloudflare ranges) as one clean X-Forwarded-For value, so the panel no longer shows the Cloudflare or a double address. Previously 2.46.1: a device-limit ban that is already in place on an address the panel marks never-ban (the admin's own address) is lifted on the next heartbeat, so testing an account from the same connection as the panel no longer cuts the panel off. Previously 2.46.0: WireGuard and AmneziaWG keep their own firewall rules at the top of INPUT, FORWARD and NAT (UDP listen ports open, tunnel traffic forwarded and shared to the internet, IP forwarding on) and re-check them every minute, so a ufw reset, a cloud image REJECT rule or a rule-file restore can no longer leave customers "connected" with no handshake or no internet. Previously 2.45.1: the SSH account cleanup no longer deletes the Telegram proxy's own system user (grvpn-mtproto) or any system account, and the agent and updater recreate that user when it is missing, so the proxy no longer fails to start with 217/USER. Previously 2.45.0: Telegram proxy accounts are limited to the number of distinct client IPs set on the account (new IPs beyond the limit are refused), and an installed proxy that is not running is started again automatically on the next heartbeat, even before any proxy account exists. Previously 2.44.1: the Telegram proxy service repairs install-folder permissions before starting, so updates no longer leave it unable to run. Previously 2.44.0: local node installs WireGuard and AmneziaWG automatically without prompts; customer protocol and node selection remain in the web panel. Previously 2.43.1: fresh installs no longer stop silently at the WireGuard step when no previous node settings file exists. Previously 2.43.0: Telegram MTProto proxy — the installer asks per server whether to set it up; every proxy account is its own user with its own secret, usage and online state are measured per account, expiry/quota/suspend drop the account at once, the device limit caps connections, and the port, fake-TLS domain and sponsored-channel ad tag follow the panel on every heartbeat. Previously 2.42.0: WireGuard and AmneziaWG are separate account types (each account is a peer on its own flavour only) and the listen ports, interface MTU and AmneziaWG obfuscation values follow the panel Settings on every heartbeat — the node rewrites its config, opens the new UDP port in the firewall and restarts the interface only when something changed. Previously 2.41.0: WireGuard and AmneziaWG accounts — the installer asks per server whether to set up each one, the agent adds/removes peers live and reports per-account usage, online state, devices and the public server facts; expiry, quota, suspend and speed limits apply to them like Xray. Previously 2.40.1: a heartbeat the panel refuses (bad key, blocked, deleted, restarting) is now counted as a failure, retried with backoff and logged with the reason, instead of being treated as delivered. Previously 2.40.0: torrent blocking follows the per-node switch the panel sends (node setting, else panel-wide setting, else allowed); accounts marked "Allow torrents" or "Unlock all" stay exempt on Xray. Previously 2.39.9: the SSH/ZiVPN policy chain skips the box's own server replies and loopback, so torrent blocking no longer cuts off panel pages that mention "torrent". Previously 2.39.8: the Xray usage counter read probes the stats API port first, gives the xray CLI its own deadline inside a wider process timeout and backs off 30 s after a hang, so heartbeats no longer stall on "xray statsquery timed out after 3s". Previously 2.39.7: the agent no longer exits (and restart-loops every service) when panel enrollment fails; it keeps heartbeating and retries enrollment with backoff. Previously 2.39.6: distribution stunnel service fallbacks are removed and masked on reinstall/update; only dedicated services are started. Previously 2.39.5: on the panel server the local node updater recognises the panel's own autoscript-stunnel service as the 445 owner and no longer falls back to starting stunnel4. Previously 2.39.4: updates and fresh installs retire the distribution's duplicate stunnel service before restarting the node-owned TLS listener, so port 445 is no longer reported as already in use. Previously 2.39.3: when Xray refuses the node's generated configuration, the node starts the core managed inbounds (so /stream, /media and every built-in client path keep listening) instead of restoring a stale layout, and path repair rebuilds from the last saved policy snapshot after validating with Xray. Previously 2.39.2: installer handles AWS, Google Cloud, Oracle, Azure and RHEL-family images (EPEL, SELinux, iptables persisted on boot, provider firewall hints). Previously 2.39.1: net.probe always answers JSON (bad targets or errors no longer return HTTP 500). Previously 2.39.0: update_safe answers health/backup errors instead of HTTP 500 and the updater restarts every installed service and reports any that fail; the panel never runs the benchmark on the node — after install (and when the operator asks via the heartbeat reply) the node downloads from several servers ~20 s each (~2 min total) and reports pending/running/result in the heartbeat. Previously 2.38.0: the node benchmarks itself after install and reports it in the heartbeat; installer firewall save no longer prints missing-file errors. Previously 2.37.1: benchmark fallback servers replaced (speed.hetzner.de and speedtest.tele2.net are gone). Previously 2.37.0: HTTPS-only first enrollment and downloads; RSA-4096/SHA-512 certificates compatible with gRPC, no legacy REALITY decryption; mandatory enrolled mutual TLS, node-only REALITY private keys, sealed-only heartbeat credentials and public camouflage updates; dual SHA-512 signatures, AES-256-GCM sealed account lists, stronger new certificate keys and 256-bit SSH/TLS policies. Previously 2.33.2: SSH accounts the OS refuses are reported per account and retried locally, so every other pushed account is confirmed; plain SSH payloads reach the bridge on any path. Previously 2.33.1: fragmented SSH payload methods are read completely and coalesced WebSocket frames stay in the framed relay. Previously 2.33.0: real client IPs reach every inbound through PROXY protocol and trusted proxy headers; live sockets and measured traffic keep connected users online until they disconnect. Previously 2.29.0: shared-key REALITY dispatches XHTTP after one TLS termination; explicit camouflage destinations use matching SNI and exclude HTTP port 80. Previously 2.28.3: SSH presence refreshes within the live window; per-IP usage uses account-specific socket counters. Previously 2.28.1: REALITY TCP preserves the selected Vision UDP443 flow; XHTTP Stream One remains flow-free. Previously 2.27.3: REALITY :443 chain always ends at the local TLS front (custom dest no longer breaks TCP-TLS/gRPC). Previously 2.27.0:
  - Shared fleet REALITY keys: the panel owns one key set and ships it in the
    heartbeat reply sealed with the node's HMAC secret. The node writes it to
    /etc/default/autoscript-node-reality (0600), reports `realityRev`, and
    rebuilds Xray. Blank server name = the node's own VPN domain.

Previous release 2.25.0:
  - REALITY works out of the box: on first use the agent generates both
    REALITY key pairs with `xray x25519` (old and Xray 25+ output formats) into
    /etc/default/autoscript-node-reality (0600, never rotated once complete;
    values in /etc/default/autoscript-node override it).
  - The heartbeat reports `reality: {tcp, xhttp}` with PUBLIC values only
    (publicKey, shortId, serverName, fingerprint) so the panel can build links.
  - REALITY-TCP users always get server flow xtls-rprx-vision; TLS-TCP users
    keep their flow; WS / gRPC / xHTTP / REALITY-xHTTP users never carry flow.

Previous release 2.24.0:
  - Expiry / quota / daily-quota cutoffs are re-checked on a timer (every beat)
    instead of only when the panel pushes a new user set, and the last pushed
    set is persisted, so an expired or over-quota account stops being served
    even while the panel is unreachable or after an agent restart.
  - Live Xray removals now use the accountId the config meters (they were keyed
    by username and matched nothing), and an account that becomes servable
    again forces one reload, so it can no longer stay dead on a single node
    while working on the others.

Previous release 2.22.0:
  - Client-leg byte accounting now excludes every NODE-LOCAL hop, not just
    loopback: chained local listeners (nginx -> stunnel -> xray) often talk over
    the node's own public address, so each customer byte was counted two or
    three times and the Xray reconciliation released ~3x the real transfer
    (34 MB download shown as ~98 MB). Existing chains are rebuilt automatically.

Previous release 2.21.1:
  - Installer: answering "yes" to "serve VPN traffic on the same domain" now
    accepts the node panel domain instead of re-asking for a hostname, so the
    domain wizard no longer appears to loop over the same two questions.
  - Installer: when the issued certificate covers the node panel domain (which
    is always the case when the VPN and panel hostnames are the same), only the
    LEAF certificate is promoted onto the agent RPC listener. Promoting the full
    chain produced a pin the panel could never reproduce, so every RPC failed
    with a fingerprint mismatch and the node never completed a handshake or
    heartbeat.

Previous release 2.20.1:
  - The admin-selected VLESS flow is now actually applied: it is stamped on the
    raw-TCP and REALITY-TCP client buckets (REALITY-TCP still defaults to XTLS
    Vision) and left empty on WS / xHTTP / gRPC, where Xray rejects a flow.


Previous release 2.19.0:
  - Node Xray can safely opt into chained VLESS REALITY TCP/xHTTP fronts on 443; invalid REALITY environment values fail open to the existing TLS listener.
  - A speed-capped WARP user now keeps the valid WireGuard outbound instead of
    receiving an unsupported TCP ``streamSettings`` block that made Xray reject
    the whole config. SSH now uses one normal password prompt rather than a
    failing keyboard-interactive attempt followed by a second password prompt.

Previous release 2.18.9:
  - Xray validates every generated policy before restart and restores the last
    working config if an outbound (including WARP) is invalid; restarts clear
    a stale systemd start-limit latch before recovery.

Previous release 2.18.5:
  - Adding a TLS hostname now preserves the node's existing SAN names,
    persists the merged set, and re-renders nginx so both the old/root and
    new domains remain served after a heartbeat or update.

Previous release 2.18.4:
  - Opt-in Oracle/free-tier mitigation adds a per-source NEW SSH handshake
    hashlimit and caps/requires spacing for netbench only when enabled.

Previous release 2.18.3:
  - SSH Linux logins are now ONLY `vortexa-<username>`: the legacy `grvpn-`
    prefix, the id-derived login spelling and the rename-in-place migration
    are gone. Leftover `grvpn-*` accounts are deleted by the reconcile sweep
    instead of renamed, and the panel derives the same `vortexa-` name, so a
    pushed account can never appear as a plain unprefixed Linux user again.

Previous release 2.17.2:
  - Explicitly empty Xray front-port lists now remain disabled instead of
    falling back to public defaults and stealing nginx's listeners on a
    co-located panel/node installation.

Previous release 2.17.1:
  - Xray now fronts pathless VLESS/Trojan TCP on every supported Cloudflare
    TLS/plain port, honours selected account ports, and falls HTTP traffic back
    to nginx without mixing TCP with WS/xHTTP routes. gRPC now has matching
    service names and HTTP/2 routing across panel, subscriptions and nodes.
  - Installer/update state preserves the node VPN domain and front-port map;
    private/LAN addresses are never published when a VPN hostname is available.

Previous release 2.16.2:
  - Per-account download/upload is now credited from the MEASURED Xray/ZIVPN
    per-direction counters, snapshotted before the SSH plane is folded in. SSH
    is billed by its own cumulative channel, so it can no longer shift bytes into
    the VPN download via the old proportional split (which is what reported a
    61.5 MiB download as ~93 MiB). No estimation, aggregation or cross-plane
    blending remains on either direction.
  - 2.16.1: per-account usage is no longer inflated on a node without kernel
    accounting
  - Per-account usage is no longer inflated on a node without kernel accounting
    chains: instead of billing Xray's raw stream bytes (loopback proxy hops +
    TLS/WS framing, ~2-3x reality, which is how a 32 MB download read as 90 MB),
    reconciliation falls back to half the physical NIC delta as the client-leg
    budget. Draining banked bytes requires the wire to be COMPLETELY silent, so
    the CDN inflation can never be credited.
  - Usage never freezes again. Bytes Xray measured are credited even when the
    kernel's client-leg counters go quiet (PENDING_STALE_SEC), the IP-limit
    DROP chain no longer sits above the accounting chains, so a blocked device
    is still counted before being dropped, and the beat samples `ss` and the
    SSH session list in parallel with the Xray stats query so one slow
    subprocess can no longer stall the whole heartbeat.

Previous release 2.14.0:
  - Per-user usage can no longer stay stuck at 0. The agent repairs an on-disk
    xray config that is missing `stats: {}`, the StatsService api block, the
    loopback `api-in` inbound/route, or
    policy.levels."0"/"1".statsUserUplink/statsUserDownlink — on every boot and
    again (rate-limited) whenever the stats API answers with no user counters.
    Panel-triggered updates also purge stale bytecode so removed code cannot
    keep running, and refresh the updater script itself.

Previous release 2.13.1 (panel-side):
  - Accounts ticked for a node really get pushed there. Scope lookup and
    targeted push now resolve an account through the SAME identity set
    (account UUID, credential UUID, protocol row id), so a scope saved under
    one identifier and a push issued with another no longer disagree. The
    symptom this fixes: the node's Xray inbound had no client for the user,
    so the client got `failed to read response version > websocket: close
    1000 (normal)` right after a successful TLS/WS handshake.

Previous release 2.13.0:
  - Client paths self-heal on every node. The heartbeat watchdog runs the
    path audit and, when a path is structurally missing (no nginx location,
    no resolvable upstream, or a dead Xray inbound), re-renders the managed
    nginx + Xray config and reloads both, rate-limited to one repair per 15
    minutes. New `net.paths.heal` RPC does the same on demand. This is what
    keeps older nodes on the SAME xHTTP/WS/httpupgrade path table the panel
    and the local node use.

Previous release 2.12.6:
  - Account-level speed limits are enforced as a shared ceiling. The single
    identity/mark HTB class is now sized at exactly the account limit, and
    per-IP u32 classes are suppressed for mark-shaped accounts so multiple
    simultaneous connections cannot exceed the configured limit.

Previous release 2.12.5:
  - Xray can no longer stay dead: installer and agent unmask xray.service,
    recreate /etc/systemd/system/xray.service when the binary exists but the
    unit is missing, `enable --now` instead of a bare restart, and a heartbeat
    watchdog revives the service if a beat ever finds it down.


Previous release 2.12.4:
  - Speed limits are PER CONNECTED IP, not a shared account bucket. A 200 Mbps
    plan now means every device/IP on that account gets its own 200 Mbps class:
    each on-path client IP is shaped individually (u32, prio 1) and the
    identity/mark class that catches CDN-fronted or off-path traffic is scaled
    by the number of active IPs so it can never become the aggregate ceiling.

Previous release 2.12.0:

  - The node vhost never serves the panel/RPC hostname: render-config.sh drops
    PANEL_DOMAIN from SAN_DOMAINS and falls back to VPN_HOST, so the node
    answers on the VPN domain given at install time with its own certificate.

  - Client path audit fixed: ws/httpupgrade paths (/live, /events, /channel) are
    probed with a real Upgrade handshake instead of a plain GET (xray answered
    the plain GET with its own error page, which the audit mis-reported as CDN
    fallthrough), and the audit now defaults to the node's own VPN_HOST from
    /etc/default/autoscript-node rather than the panel/RPC hostname.

  - Local-node installs no longer fall back to the panel hostname for the VPN
    domain or TLS certificate: the wildcard VPN host is derived inside the VPN
    zone, the cert never uses PANEL_DOMAIN, and the installer persists
    VPN_DOMAIN/VPN_HOST/SAN_DOMAINS/cert paths into /etc/default/autoscript-node
    so panel-triggered config resyncs render the same names and cert.
  - nginx duplicate default server on 0.0.0.0:80 fixed: both installer and
    render-config detect any existing default_server vhost on the box (not just
    the panel file) and re-render without the flag if nginx still reports a
    duplicate, so a node sharing nginx with the panel starts cleanly.

Previous release 2.10.0:
  - New /rpc/net.paths audit: the agent checks every client-facing path the
    panel can generate (ws, httpupgrade and all four xHTTP modes) against this
    box's live nginx - location present, upstream resolvable and listening,
    and the path not falling through to an HTML error page. That fall-through
    is what produced "unexpected response version. Expecting 0 but actually
    111" on xHTTP clients; the panel can now see the drift instead of waiting
    for a customer to fail.

Previous release 2.6.0:
  - Added panel-triggered node config resync. Nodes can re-render managed nginx
    front paths and Xray inbounds from the shared node config script, validate
    nginx before reload, and restart Xray without package installs or cert work.

Previous release 2.5.0:
  - Heartbeats now persist cumulative download and upload independently, so a
    disconnect or retried beat cannot move upload bytes into download history.
    Installer RPC and VPN domains are mandatory independent values and are
    never silently replaced with one another.

Previous release 2.4.5:
  - Panel-side release: account config delivery no longer wedges on a stale
    "node not paired" status. The push path always calls /api/public/node-rpc
    (which owns the authoritative pin and its own resolver) instead of
    short-circuiting on the worker process's local in-memory pin table, so a
    genuinely paired node is no longer queued forever; the unpaired-node
    pairing check now does one indexed pin lookup per node (rate-limited per
    node) instead of a full synchronous multi-table hydrate that starved the
    RPC reply deadline; and an account ticked for a node by UUID is now
    counted as explicitly scoped (not just by label), so it stops falling
    back to the node's stale `protocols` list and getting filtered out as
    "0 accounts scoped to this node". No node-side behaviour change.

Previous release 2.4.4:
  - Panel-side release: a heartbeat without cumulative user totals is now
    presence-only (a retried delta beat can no longer bill the same bytes
    twice, and the node is flagged "needs update" instead of drifting),
    unresolved SSH usage keys are parked and merged once their identity
    resolves (plus a reconciliation pass that folds existing username-keyed
    rows into the canonical account), node usage charts no longer synthesise a
    bucket from the lifetime counter, and usage stores refresh on any push
    message. No node-side behaviour change.

Previous release 2.4.3:
  - Panel-side release: node RPC deadlines are now shared with the panel so
    long jobs (agent.update, node.rebuild, backup.restore_latest) no longer
    abort client-side after ~16 s, per-account usage series stop double
    counting alias keys, unresolvable SSH usage keys are dropped instead of
    creating permanent username-keyed rows, and config-push status reports
    "applied on node" separately from "saved on panel". No node-side behaviour
    change; bumped so every installed node reports the current fleet version.

Previous release 2.4.2:
  - Per-account usage no longer grows while nobody is connected: a cumulative
    SSH report whose node-side baseline was lost (agent restart / reinstall /
    node update) is adopted WITHOUT re-crediting the already-billed lifetime.
  - Account "usage by period" cards are reconciled to the authoritative
    cumulative counter, so they can never drift above "Data used".

Previous release 2.4.1:
  - ZIVPN can no longer block a node update. `agent.update_safe` treats the
    ZIVPN plane as optional: if its unit exists but fails to come back up the
    update continues and reports a warning instead of aborting with
    "health failed: zivpn". A leftover /etc/zivpn/config.json without a
    systemd unit no longer counts as "installed".
  - Service logs never time out again. The `logs` RPC now reads each journal
    unit with a 2.5 s per-unit timeout and a 5 s total budget, and always
    answers with whatever finished (partial beats an error). The panel pairs
    this with a 45 s RPC deadline and a single-unit retry, so even a node still
    running an older agent (sequential 6 s reads) returns a body instead of
    "TimeoutError: timed out".
Previously 2.2.0:
  - Idle nodes no longer accrue phantom "VPN traffic". The client-leg iptables
    chains match 80/443/8443, which also carry the panel UI, agent RPC, ACME
    and health probes, so a node with zero accounts credited control-plane
    bytes to the Xray plane. Each plane now requires evidence of a real
    customer session (pushed users + a live socket/probe) before any byte is
    credited; baselines still advance, so those bytes are dropped, not queued.
  - `logs` RPC answers within the panel's deadline: shorter per-unit journal
    tail timeout and a hard fan-out budget, so the Service logs card no longer
    shows "TimeoutError: timed out".

Previously 2.1.0:

  - Nodes now carry a STABLE uuid (/var/lib/autoscript-node/node-uuid), minted
    by the installer or adopted from the panel's node.config push, and echo it
    on every handshake/heartbeat/RPC reply. `NODE_ID` becomes a renameable
    label only, so renaming a node no longer detaches its ledger and reusing a
    deleted node's label no longer inherits its traffic, pin or user set.
Previously 2.0.0 (BREAKING — reinstall required):
  - Legacy support removed fleet-wide. Identity is the account UUID and
    nothing else: no username/row-id ledger fallbacks, no one-time key
    migrations, no plain-username SSH login alias, no legacy handshake
    `clientFingerprint` field. The username survives only as the SSH login
    (`grvpn-<username>`) and as an admin-facing label. Panel and nodes must be
    reinstalled onto this architecture; old state is not migrated.
Previously 1.16.0:
  - Account identity is consistent end to end. Xray meters per-user traffic
    under the client `email`, which this agent sets to the panel's account
    UUID, but the (accountId -> username) map lived only in memory: after an
    agent restart, or before the first push landed, session rows reported the
    raw UUID as the account name and telemetry keyed by username could not be
    folded onto the UUID ledger, so a connected account showed 0 B. The map is
    now persisted to /var/lib/autoscript-node/account-identity.json, merged
    across pushes, and cumulative per-user totals are re-keyed onto the
    canonical UUID before they are reported. An account whose pushed username
    equals its accountId is logged as a warning instead of silently masking it.
Previously 1.14.0:
  - gRPC control plane for the heavy panel calls. The agent now serves the SAME
    RPC surface on AGENT_PORT+1 over HTTP/2 with gzip on the message frames,
    forwarded in-process into the existing FastAPI app so bearer + HMAC checks,
    handlers and response signing are literally the same code. The panel routes
    only bulk methods there (users.apply/users.push, logs, backups, config and
    cert exports, health) and silently falls back to HTTPS/1.1 when the port is
    closed or grpcio is missing, so nothing breaks on an un-updated node. New
    `agent.cert` RPC returns the PUBLIC agent certificate so the panel can pin
    the gRPC channel to the exact cert it already trusts.
Previously 1.13.1:
  - Policy + control-plane firewall are dual-stack. Every rule the agent built
    lived only in `iptables`, while the node enables IPv6 forwarding: an SSH or
    ZIVPN client that preferred AAAA records bypassed blocked ports, blocked
    domains, torrent blocking and the forced resolver, and the panel allowlist
    left the agent control port world-reachable over IPv6. All chains are now
    mirrored into `ip6tables` (v6 DoH resolvers included, ICMPv6 reject type,
    port 53 rejected on the family the forced resolver does not live on), and
    the control chain ends in a DROP on both stacks with loopback preserved.
Previously 1.12.0:
  - Per-user speed caps actually apply now. The generated Xray routing rules
    matched on the panel USERNAME while Xray matches routing `user` against the
    client EMAIL (the account UUID the agent writes into every inbound client),
    so no capped user was ever steered into its SO_MARK-stamped outbound and
    `tc` had nothing to shape: a 5 Mbps account ran at full line rate in both
    directions. Rules now emit the account identity, restoring separate
    download/upload shaping.
Previously 1.11.0:
  - New `cert.export` RPC returns the node's public fullchain certificate so
    the panel can show it to an admin for CDN origin configuration. The
    private key is never read or transmitted.
"""

import re
from pathlib import Path


FALLBACK_VERSION = "3.17.0"


_CANDIDATES = (
    Path("/opt/autoscript-node/VERSION"),
    Path(__file__).resolve().parent.parent / "VERSION",
)

_SEMVER = re.compile(r"^\d+\.\d+\.\d+([-+].+)?$")


def _read() -> str:
    for p in _CANDIDATES:
        try:
            v = p.read_text(encoding="utf-8").strip()
        except Exception:  # noqa: BLE001 — missing/unreadable is normal
            continue
        v = v.lstrip("vV")
        if _SEMVER.match(v):
            return v
    return FALLBACK_VERSION


AGENT_VERSION = _read()


def current() -> str:
    """Re-read from disk - used after a self-update so the next heartbeat
    reports the freshly installed version without a process restart."""
    return _read()
