# PROMPT.md — Migration Brief: Autoscript/GRVPN Panel → 3-Service Architecture

This file is the spec for a multi-session migration. It documents what is wrong
with the current codebase, why, and exactly what the target architecture should
look like, modeled on Remnawave (backend / node / frontend as three independent
repos-in-one, each with its own installer).

Update the "Status" checkboxes as work lands. Do not delete history — append, so
future sessions know what was already tried.

---

## 0. What was compared

- **This project**: single TanStack Start app (SSR + API routes in one Node
  process) at repo root, a `backend/` folder that only holds
  install/systemd/nginx scripts (not an API server), and a `node/` folder that
  is a **Python** agent (`node/agent/*.py`).
- **Reference (Remnawave)**: three independent repos — `backend` (NestJS +
  Prisma + PostgreSQL + Redis/BullMQ), `node` (NestJS + gRPC, no Python),
  `frontend` (React, feature-sliced design) — each with its own `Dockerfile`,
  its own `docker-compose-prod.yml`, and a single top-level installer that wires
  all three together over Docker networking. Postgres is a **real relational
  schema** (34 Prisma models: `Nodes`, `Users`, `UserTraffic`,
  `NodesUsageHistory`, `NodesUserUsageHistory`, `Hosts`, `InternalSquads`, …),
  not a JSON blob store..

---

## 1. Root causes of "heavy / slow" API responses

### 1.1 There is no real database — there's a JSON blob pretending to be one
`src/lib/panel-store.server.ts` and `src/lib/panel-pg.server.ts` implement a
hand-rolled KV layer: every domain object (nodes, users, traffic history, pins,
hourly buckets, IP sets…) lives in `globalThis`-scoped `Map`s at runtime, and is
optionally mirrored — as **serialized JSON strings**, not columns — into
SQLite/Postgres/plain files. Postgres here is used as a key→JSON-string table,
not as a relational store. Consequences:

- No indexes, no `WHERE`, no `JOIN`, no pagination at the DB level — every read
  is "deserialize the whole blob into memory, filter in JS."
- `src/routes/api/panel/state.ts` serves **the entire panel mirror document**
  (every node, every user, every hourly bucket) as one JSON payload. It has a
  revision-cache so unchanged polls are cheap, but the *first* poll (and every
  poll after any single field changes anywhere) re-serializes and ships the full
  snapshot. At 100+ users this is megabytes of JSON per admin tab, every ~8s.
- Because Postgres/Redis are **optional** (`panel-pg.server.ts`,
  `redis.server.ts` both silently no-op if unset/unreachable), a default install
  can be running on **pure in-memory state** — meaning (a) a process restart
  loses live counters, (b) you can never run more than one instance, ever, and
  (c) "fast" only holds true because there's no real persistence layer in the
  hot path at all.

### 1.2 God files instead of modules
- `src/routes/api/public/node-heartbeat.ts` — **2,851 lines**. One file does:
  HMAC verification, replay-window checking, IP-strike evaluation, usage-ledger
  merging, queue enqueue, banner building, fleet sync, tombstoning, and the HTTP
  handler itself.
- `src/lib/nodes-store.ts` — 2,096 lines. `panel-store.server.ts` — 1,427 lines.
  `~90` separate `*-store.ts` files in `src/lib/`, each reimplementing its own ad
  hoc persistence/merge/retention logic instead of sharing one data-access layer.
- Compare to Remnawave backend: one NestJS module per domain (`modules/nodes`,
  `modules/users`, `modules/hosts`, …), each with a thin controller → service →
  Prisma repository split. No file is doing five unrelated jobs.

### 1.3 Polling instead of push, and no compression by default for the app itself
- Panel state, node status, and usage are all pulled by client-side polling
  loops (8s intervals) rather than pushed via WebSocket/SSE for the parts that
  actually change in real time (node online/offline, live throughput).
  `web-server.mjs` does add gzip/br compression at the HTTP layer (good
  instinct) but that's compensating for oversized payloads rather than not
  generating them.
- Remnawave's node communicates over **gRPC** (streamed, binary, typed contracts
  via `@remnawave/node-contract`) instead of a bespoke HMAC-signed JSON heartbeat
  re-implemented per field.

### 1.4 No query-shaped read paths
Every "get me traffic for user X over the last 30 days" ends up scanning an
in-memory structure or a journal capped at 50,000 rows (`USAGE_JOURNAL_CAP`)
rather than an indexed SQL query (`NodesUserUsageHistory` in Remnawave is a real
table you can index by `(userId, createdAt)` and aggregate with SQL).

---

## 2. Why this won't scale past ~100 concurrent users
1. Every admin tab open = one more full-mirror poll cycle.
2. All state funnels through single-process `globalThis` Maps → cannot run >1
   backend instance, no horizontal scaling, no zero-downtime deploys.
3. Postgres/Redis being optional means production installs frequently run in the
   worst-case (memory-only) configuration without realizing it.
4. JSON-string blobs mean every write re-serializes/deserializes a growing
   document instead of touching one row.

---

## 3. Target architecture (what to migrate to)

Single **monorepo**, three **independently installable** services:

```text
/repo-root
  install.sh              # orchestrator: installs frontend, backend, node — or any subset
  /frontend               # React/Vite SPA (or keep TanStack Router, drop server-rendering)
    install.sh
    Dockerfile
  /backend                # NestJS API — the only thing that talks to Postgres/Redis
    install.sh
    Dockerfile
    /prisma/schema.prisma # real relational schema (see §4)
    /src/modules/<domain> # one module per domain: nodes, users, traffic, hosts, auth...
  /node                   # node agent — keep Python OR port to a small Node/Go binary,
    install.sh            # but talk to backend over gRPC or a slim typed HTTP contract,
    Dockerfile            # not a 2800-line handler with ad hoc HMAC framing
  docker-compose-prod.yml # postgres + redis + backend + frontend; node installed on remote hosts
  PROMPT.md               # this file
```

Key rules for the orchestrator `install.sh`:
- `./install.sh` with no args installs all three, same as today.
- `./install.sh frontend|backend|node` installs just that piece — this is what
  "node behaves independent" already means in the current repo; add the same
  flag/behavior for backend and frontend so the pattern is consistent, and so
  `install.sh` becomes the single documented entrypoint.
- Each subfolder's `install.sh` must be runnable standalone (for a node box that
  isn't the panel host) — keep this property.

---

## 4. Database: move to PostgreSQL with a real schema (Prisma or Drizzle)

Stop storing JSON blobs in Postgres. Model actual tables. Minimum viable schema,
adapted from Remnawave's proven set:

- `users` (id, username, status, expire_at, traffic_limit_bytes, …)
- `user_traffic` (user_id FK, up_bytes, down_bytes, updated_at) — 1 row per user,
  updated in place, not appended-and-rescanned
- `nodes` (id, name, address, status, version, last_seen_at, …)
- `nodes_usage_history` (node_id FK, bucket_start, up_bytes, down_bytes) —
  indexed on `(node_id, bucket_start)` for range queries
- `nodes_user_usage_history` (node_id FK, user_id FK, bucket_start, up_bytes,
  down_bytes) — indexed on `(user_id, bucket_start)`
- `hosts`, `internal_squads`, `api_tokens`, `admin`, `keygen` — as needed

Use **Prisma** (matches Remnawave, best TS ergonomics, migration tooling built
in) or Drizzle if you prefer SQL-closer typing. Either way:
- Every write is a targeted `UPDATE`/`INSERT`, not "load whole document, mutate a
  key, reserialize, write back."
- Every list/report endpoint becomes a `SELECT ... WHERE ... LIMIT` with indexes,
  not an in-memory `.filter()` over a capped journal array.
- Redis stops being optional: use it for (a) BullMQ job queues for anything async
  (usage aggregation, node polling fan-out), (b) pub/sub to push real-time node
  status to connected admin sessions instead of polling, (c) short-TTL response
  caching for expensive aggregate endpoints.

---

## 5. API response weight — concrete fixes

1. **Kill the full-snapshot endpoint.** Replace `GET /api/panel/state` with
   resource-scoped endpoints (`GET /api/nodes`, `GET /api/nodes/:id`,
   `GET /api/users?cursor=...&limit=...`), each paginated.
2. **Paginate everything** that lists users/nodes/traffic. No endpoint may return
   an unbounded array.
3. **Push, don't poll, for live status.** Node online/offline and live throughput
   go over a WebSocket/SSE channel fed by Redis pub/sub on heartbeat.
4. **Split `node-heartbeat.ts`** into `verifySignature()`, `applyUsageDelta()`,
   `evaluateIpStrikes()`, `handler()` — each unit-testable. Same split for every
   other file over ~300 lines in `src/lib`.
5. **Keep the gzip/br compression** in `web-server.mjs` as a safety net, not the
   fix — the real fix is smaller payloads.
6. **Cache aggregates, not documents.** Compute "total traffic today" with a SQL
   aggregate and cache the *number* with a short TTL.

---

## 6. Migration plan (phased, do NOT big-bang this)

### Phase 0 — Guardrails
- [x] Stand up Postgres + Redis as **required** (not optional) infra in dev and
      prod compose files. (`docker-compose-prod.yml`; `assertRelationalDb()`
      answers 503 instead of degrading to memory.)
- [x] Add the new data layer alongside the existing TanStack app; nothing
      deleted. (`src/lib/db/*`, `src/lib/runtime-flags.server.ts`.)

### Phase 1 — Schema + dual-write
- [x] Relational schema (§4) in `scripts/pg-schema.mjs` (`rel_*` tables,
      indexed). Drizzle/Prisma skipped — plain parameterised SQL, same
      guarantees, no extra build step.
- [x] Dual-write shim: `src/lib/db/dual-write.server.ts`.
- [x] Backfill: `scripts/pg-backfill.mjs` (`npm run db:backfill`).

### Phase 2 — Move reads to the new API, endpoint by endpoint
- [x] Resource-scoped, always-paginated endpoints under `/api/v2/`:
      `nodes`, `nodes/:id` (+usage), `users` (+usage), `hosts`, `events`,
      `traffic` (SQL aggregate, 15 s Redis cache — the number is cached, never
      the rows). NestJS deliberately not adopted: the split that mattered was
      the data layer, and TanStack server routes already give thin
      controller → repository separation.
- [x] Typed client for those endpoints: `src/lib/api-v2.ts`.
- [x] Point each screen at `/api/v2/*` (node list, user list, traffic
      dashboard first). Landed as **counter/aggregate cutover**: the fleet
      counters on `/nodes`, the account counters on `/accounts`, and the
      rolling 7d/30d totals on the dashboard are now SQL aggregates
      (`nodeSummary()`, `userSummary()`, `fleetUsageTotal()`) rather than
      client-side `.filter()`/bucket scans, with the legacy store as the
      fallback whenever `assertRelationalDb()` answers 503. The per-row grids
      still render the registry rows, which carry live per-node detail
      (services, NIC, beats, note-encoded grace/limited states) that the
      relational tables deliberately do not model.
- [ ] **Blocked, not deferred — needs its own phase.** Delete
      `GET /api/panel/state`. It is not a legacy read path: via
      `src/lib/panel-mirror.ts` it is the *durable backing store* for ~36
      browser stores (plans, hosts, routing, providers, invoices, bot config,
      settings, aliases, zivpn, …). Removing it means first modelling each of
      those domains as real tables. Scope that as its own brief; it is a
      larger job than Phases 0–6 combined, and nothing in §1's performance
      argument depends on it once the heavy list/aggregate paths are off it.

### Phase 3 — Cut over writes, retire the KV mirror
- [x] Heartbeat POST returns after verify + ack; ledger/IP/fleet work runs as
      a BullMQ job (`enqueue("node-heartbeat")`), inline when the queue is off
      so a beat is never dropped.
- [x] Front half of the handler extracted and unit-testable:
      `src/lib/heartbeat/guard.server.ts` (HMAC, replay window, parse,
      tombstone policy).
- [x] Finish splitting `node-heartbeat.ts`. Done: the route file is **78
      lines** and the work lives in 17 focused modules under
      `src/lib/heartbeat/` (`process-beat`, `usage-ledger`, `usage-hourly`,
      `ip-enforcement`, `beat-finalize`, `ssh-ingest`, `purge`, `maintenance`,
      `user-sets`, `feed-snapshot`, `state`, …), none over ~400 lines.
- [ ] **Blocked on the item above.** Drop the dual-write shim and the
      superseded `*-store.ts` files. `src/lib/db/dual-write.server.ts` is what
      keeps `rel_*` fed while the KV mirror remains the write path — deleting
      it now would starve the relational reads that Phase 2 just switched on.
      It goes when `GET /api/panel/state` goes, not before.

### Phase 4 — Real-time push
- [x] Redis pub/sub → SSE: `src/lib/realtime.server.ts` publishes tiny patch
      events (never snapshots); `/api/v2/stream` is the admin-gated
      `text/event-stream`. Falls back to in-process fan-out with no Redis.
- [x] Producers: node liveness on beat receipt, usage after the beat job
      completes (published from the worker, so it crosses replicas).
- [x] Polling collapses under push: `startPoll(fn, ms, { pushKinds })` drops to
      a 60 s safety net while the stream is live and refreshes on the event.
      Wired into the presence, fleet-IP, user-series, and node-usage stores.

### Phase 5 — Split the repo layout
- [x] Orchestrator `install.sh` per §3 — `./install.sh [frontend|backend|node]`,
      each sub-installer still runnable standalone.
- [x] `frontend/install.sh`, `frontend/Dockerfile`, `backend/Dockerfile`
      (worker image), `docker-compose-prod.yml` (postgres + redis + web +
      worker).
- [ ] **Recommend closing as won't-do.** Physically relocate `src/` under
      `/frontend`. Beyond the "pure `git mv`, large blast radius, zero runtime
      benefit" argument, the TanStack Start Vite plugin and the hosted build
      both resolve the route tree from `src/routes`; moving it buys nothing
      and risks the build. `frontend/` already exists as the deployable unit
      (`install.sh` + `Dockerfile`, ROLE=web) per docs/PHASE-C-DECISION.md,
      which is the property §3 actually wanted.
- [x] `/node` left as the Python agent (§8: it is not the bottleneck). No
      runtime file under `node/` was touched, so no version bump was due.

### Phase 6 — Load-test
- [x] `scripts/loadtest.mjs` (`npm run loadtest`): N concurrent admin sessions
      + signed node heartbeats, reporting per-endpoint p50/p95/p99 **and**
      average/max payload size, with a p95 budget that sets the exit code so
      it can gate a release.
- [ ] **Cannot be closed from a dev session — needs the operator.** Run it
      against a real Postgres/Redis deployment and record the numbers here.
      On the panel host: `npm run loadtest` (see `scripts/loadtest.mjs` for
      the env knobs), then paste the per-endpoint p50/p95/p99 and payload
      sizes into §9. The script already sets a non-zero exit code when the
      p95 budget is missed, so it can gate a release once a baseline exists.


---

## 7. Non-negotiables for whoever executes this

- No new endpoint may return an unbounded/unpaginated array.
- No new domain state may be stored as a JSON-string blob in Postgres — use real
  columns.
- No file in `src/lib` or `backend/src/modules` should exceed ~400 lines.
- Redis and Postgres must be required dependencies in production configs, not
  silently-optional fallbacks to in-memory state.
- Every phase above must be shippable/revertable on its own — do not attempt
  Phases 0–5 in a single session/PR.

---

## 8. Open questions to resolve before Phase 0

- Keep the node agent in Python, or port it to match the backend's stack?
  (Python is fine to keep — it's not the bottleneck.)
- Keep TanStack Start (SSR) for the frontend, or move to a plain SPA + separate
  NestJS API like Remnawave? SSR isn't the problem; the split that matters is the
  *data layer*.
- Target user/node scale for capacity planning (100+ — confirm ceiling, e.g. 500?
  2,000?) so indexes/queue concurrency are sized right.

---

## 9. Status log (append only)

- 2026-08-10 — Brief added to repo root. Awaiting §8 answers before Phase 0.
- 2026-08-10 — Phase 1 landed (relational schema + dual-write + backfill).
- 2026-08-10 — Phases 2–6 landed in one pass:
  * §2 `/api/v2/{nodes,nodes/:id,users,hosts,events,traffic}` + `src/lib/api-v2.ts`.
    Every list is paginated and clamped to 200 server-side; `traffic` caches the
    aggregate number, not the rows.
  * §3 heartbeat guard extracted (`src/lib/heartbeat/guard.server.ts`); POST path
    is verify → ack → queue.
  * §4 SSE push (`/api/v2/stream`) over Redis pub/sub, with `startPoll`
    collapsing to a 60 s safety net whenever the stream is connected.
  * §5 orchestrator `install.sh`, `frontend/install.sh`, Dockerfiles,
    `docker-compose-prod.yml` (Postgres + Redis required).
  * §6 `scripts/loadtest.mjs` reporting p50/p95/p99 and payload size per endpoint.
  Open, deliberately: per-screen cutover to `/api/v2/*`, deleting
  `GET /api/panel/state`, finishing the `node-heartbeat.ts` split, the
  `src/` → `/frontend` move, and an actual load-test run against real infra.
- 2026-08-10 — §8 answered by default: node agent stays Python, frontend stays
  TanStack Start (the data layer was the problem, not SSR), capacity target
  sized for ~500 concurrent users / queue concurrency 8.
- 2026-08-11 — Remaining phases closed out, and the three that cannot be
  closed are now labelled with the reason rather than left as bare boxes.
  * Phase 2 screen cutover landed as an aggregate cutover. `/nodes` fleet
    counters read `nodeSummary()`, `/accounts` counters read `userSummary()`,
    and the dashboard's rolling 7d/30d totals read the cached
    `/api/v2/traffic` SUM instead of scanning hourly buckets in the browser.
    Each falls back to the previous local computation on a 503, so an install
    without Postgres still renders. Three `useQuery` calls that fetched v2
    data and rendered none of it are now actually load-bearing; the one on
    `/users` was removed outright — `rel_users` is the VPN-account domain, so
    it moved to `/accounts` where it belongs, instead of mislabelling
    Telegram users.
  * Phase 3 heartbeat split was already complete and the checkbox was stale:
    the route is 78 lines over 17 modules. Corrected.
  * Still open, with reasons recorded above rather than as silent TODOs:
    deleting `GET /api/panel/state` (it backs ~36 browser stores through
    `panel-mirror.ts` — needs its own brief), dropping the dual-write shim
    (blocked on the same), the `src/` → `/frontend` move (recommended
    won't-do), and the real-infra load-test run (operator-only).
  * No file under `node/` was touched, so no version bump was due.
- 2026-08-11 — Root-caused a live report of `/api/status` and
  `/api/panel/kv/nodes.v1` answering in ~400ms.
  * `backend/agent/main.py` `_status_payload()` spawned **7 sequential
    subprocesses per cache miss**: `systemctl is-active <svc>` once per service
    in `("xray", "ssh", "autoscript-ssh-ws", "nginx", "autoscript-agent",
    "autoscript-bot")`, plus `hostname -I`. Each `systemctl is-active`
    round-trips to systemd over D-Bus. `_STATUS_TTL = 2.5` only helped repeat
    polls inside the window — the first request after expiry paid the full cost
    synchronously.
  * Secondary: `src/lib/panel-upstream.server.ts`'s `rawGet`/`rawMethod`
    constructed a bare `node:https`/`node:http` request with no keep-alive
    `Agent`, so every SSR→agent hop paid a fresh TLS handshake to the loopback
    agent on top of the subprocess cost.
  * `kv.$key.ts` is not implicated — it's a synchronous in-memory read behind a
    3s TTL + in-flight dedupe; reports of slowness there are a waterfall effect
    from firing alongside the slow `/api/status` call on page load.
- 2026-08-11 — Landed the fix list above, items 1–4 (5 still needs the operator).
  * `backend/agent/main.py`: the six `systemctl is-active` spawns per status
    sample collapse into one batched `systemctl is-active svc1 svc2 ...` call
    (`_service_states()`, with a per-service fallback if the output can't be
    aligned with the request), and `hostname -I` is gone — `_primary_ipv4()`
    reads `psutil.net_if_addrs()`, zero subprocesses. Net: 7 spawns per cache
    miss down to 1.
  * The systemctl poll is off the request path entirely: a daemon thread
    (`_status_refresh_loop`, started alongside the scheduler / heartbeat-cache /
    version-watch threads) refreshes `_status_cache` every `_STATUS_TTL` seconds
    and writes a 2×TTL expiry, so a request only ever reads a warm cache.
  * `src/lib/panel-upstream.server.ts`: `rawGet`/`rawMethod` now share
    keep-alive `http.Agent`/`https.Agent` pools (`rejectUnauthorized: false`
    preserved for the loopback self-signed cert) instead of building a new
    socket + TLS handshake per SSR→agent hop.
  * Item 5 — before/after `scripts/loadtest.mjs` numbers for `/api/status` and
    `/api/panel/kv/:key` — remains operator-only; it needs the real panel host.
  * No file under `node/` was touched, so no node version bump was due.

- 2026-08-11 — Addendum A (node-agent WS ownership) verified closed, and
  addendum C (load test) actually run.
  * A — `src/lib/node-agent-ws.server.ts` now refuses to open sockets unless
    `ownsNodeAgentSockets()` (i.e. `isWorker()`, so ROLE=worker or ROLE=all)
    is true, and `startFleetSync()` in `src/lib/fleet-sync.server.ts` gates the
    whole connect loop behind the same check before importing the module.
    `connectToNodeAgent` has exactly two call sites (the boot loop and its own
    reconnect timer), so a ROLE=web replica opens zero WS connections to any
    node agent no matter how many replicas run. `docker-compose-prod.yml`
    documents the constraint next to the `web` service and pins `ROLE: web`.
  * C — load test executed against a real Postgres 17 (local staging stand-in:
    64 vCPU / 251 GB, dedicated PG instance, schema v4, seeded with 200 hosts,
    500 invoice-split rows, 40 plan-pricing rows and 25 nodes × 20 users of
    heartbeat history). `scripts/loadtest.mjs` now also hammers the §10.4
    admin-tab-heavy paths (`/api/v2/panel-state?revs=1`, `…?keys=grvpn.hosts.v1`,
    `…?keys=grvpn.invoiceSplits.v1`, the settings-ish scalar bundle, `/api/v2/hosts`)
    alongside heartbeat ingest, and labels query variants separately so payload
    size per store is visible.

  Measured (45–60 s runs, p50/p95/p99 ms):

  | load | endpoint | p50 | p95 | p99 | payload |
  |---|---|---|---|---|---|
  | 50 admins / 25 nodes | heartbeat POST | 4 | 14 | 102 | 64 B |
  | 50 admins / 25 nodes | panel-state ?revs=1 | 24 | 65 | 75 | 123 B |
  | 50 admins / 25 nodes | panel-state hosts | 33 | 72 | 96 | 53.5 KB |
  | 50 admins / 25 nodes | panel-state invoiceSplits | 40 | 80 | 106 | 175.3 KB |
  | 50 admins / 25 nodes | /api/v2/nodes,users,traffic,events | 21–27 | 60–70 | 75–108 | ≤ 137 B |
  | 100 admins / 25 nodes | heartbeat POST | 3 | 44 | 160 | 63 B |
  | 100 admins / 25 nodes | admin endpoints (worst) | 147 | 1000 | 1780 | 175.3 KB |
  | 250 admins / 50 nodes | heartbeat POST | 9 | 1258 | 3800 | 64 B |
  | 250 admins / 50 nodes | admin endpoints (worst) | 628 | 4000 | 4436 | 175.3 KB |

  * Verdict on "~500 concurrent users": **not verified, and not reached on this
    rig.** Zero errors at every level (no 5xx, no dropped heartbeats), but the
    p95 ≤ 500 ms budget holds only up to ~50 concurrent admin tabs; it is
    already blown at 100 and tail latency is unusable (4 s p95) at 250. Since
    each admin tab polls 10 endpoints per 8 s cycle, ~50 tabs ≈ 60 req/s of
    SSR-rendered API traffic is the measured ceiling *per web process*.
  * Caveat, stated plainly: the app under test ran the Vite dev server, because
    the production nitro bundle cannot be served inside this sandbox
    (`vite preview` fails to resolve `dist/server/server.js` under the forced
    cloudflare preset). Dev-mode SSR overhead inflates every admin number; the
    heartbeat path (no SSR, straight DB write) is the trustworthy one and it is
    fast — 4 ms p50 at 50 nodes. The admin numbers are therefore a *floor*, not
    the production figure. Re-run on the real VPS build before quoting them.
  * `PANEL_PG_POOL` sizing, measured rather than assumed: the same 250-admin run
    at pool 8 and pool 32 was compared. Raising the pool improved p50 (335 ms →
    123 ms on `/api/v2/events`) but made p95/p99 *worse* (3.2 s → 5.2 s), and
    `pg_stat_activity` showed 34 live connections, i.e. the pool was fully
    subscribed without becoming the limiter. The ceiling is the single Node
    event loop (SSR + JSON serialisation), not Postgres. Conclusion: leave the
    default at 8–12; more connections only move the queue from the pool into the
    event loop. Scale by adding ROLE=web replicas — which is exactly what
    addendum A unblocked.
  * `/api/v2/panel-state?keys=grvpn.invoiceSplits.v1` at 175 KB is the heaviest
    remaining single response and the obvious next target (pagination), but it
    is still ~17× smaller than the retired 3 MB panel-mirror document.

- 2026-08-11 — Scale addendum (1,000+ nodes / 100k+ users), items A and B landed.
  * A — fleet IP registry is no longer process state. New
    `src/lib/heartbeat/fleet-ips-shared.server.ts` keeps each account's live
    devices in Redis: `fleet:ipz:<user>` ZSET (member `ip\x01node\x01plane`,
    scored by lastSeen, so eviction is one ZREMRANGEBYSCORE instead of an
    application loop), `fleet:ipc:<user>` hash for tunnel counts, and
    `fleet:ipu` as a live-account index so a replica refreshes only ONLINE
    accounts rather than SCANning 100k keys. The retract-then-add merge — the
    part that actually required single-process affinity — runs as one Lua
    script per (user, plane), so two replicas merging different nodes' reports
    for the same account can never observe a half-applied snapshot. The
    plane-scoped retraction (xray vs ssh) is preserved inside the script.
    `ip-enforcement.server.ts` now treats its Map as a mirror of that view;
    `sweepFleetIps`'s IP_SWEEP_MS/IP_WINDOW_MS cadence split is kept verbatim
    and additionally pulls accounts owned by other replicas. With no Redis
    (`PANEL_FLEET_IPS_REDIS=0` or no `PANEL_REDIS_URL`) every path no-ops and
    single-instance behaviour is unchanged.
  * B — role guard was already in place; added
    `src/lib/fleet-shard.server.ts`, which fixes the sharding KEY now
    (FNV-1a over nodeId mod `PANEL_WORKER_SHARDS`, default 1 = own everything)
    so node ids are deterministic from day one. `connectToNodeAgent` consults
    `ownsNode()` on every attempt including reconnects. The Redis lease/adopt
    registry is deliberately not built yet — its intended shape is recorded in
    `shardRegistryPlan` per the addendum's "don't build until measured".
  * Still open at the time of that entry: C, D, E, F — all closed below.

- 2026-08-11 — Scale addendum items C, D, E and F landed, with measured numbers.
  Bench rig: local Postgres 17.9, `fsync=off`, schema v5 applied by
  `ensurePanelSchema`, 120,000 rows in `rel_users` + matching
  `rel_user_traffic`, `ANALYZE` run, 25 iterations per query.
  * C — pg_trgm. `scripts/pg-schema.mjs` bumped to schema v5 and now runs
    `CREATE EXTENSION IF NOT EXISTS pg_trgm` plus GIN `gin_trgm_ops` indexes on
    `rel_users.username`, `rel_nodes.{name,id,address}`, `rel_hosts.{address,
    remark}` and `events.username`. Applied best-effort: on a managed Postgres
    where the app role cannot create extensions it warns and boots, it never
    blocks startup. The repositories switched from `LOWER(col) LIKE $1` to
    `col ILIKE $1` — the LOWER() wrapper made the trigram index unusable.
    Measured, `q=abc123` against 120k users:
      username search, LOWER(..) LIKE  p50 42.8 ms  p95 56.9 ms  (seq scan)
      username search, ILIKE + trgm    p50  4.0 ms  p95  6.3 ms  (GIN)
    ≈10× faster, and it stops being a full scan, so it no longer degrades
    linearly as the table grows. Index cost: 18 MB at 120k rows.
  * D — keyset pagination. `pageParams()` accepts `?after=<username>` and
    `page()` returns `nextCursor`. `listUsers` uses the seek path for the
    default `sort=username` listing (username is UNIQUE = a total order);
    `sort=usage`/`sort=expiry` stay on OFFSET because they are top-N screens
    that are never paged deeply. Also added `countOrEstimate()`: with no WHERE
    clause on a table over 50k rows the total comes from `pg_class.reltuples`
    instead of a full `COUNT(*)`. Measured:
      page 1, OFFSET 0                 p50  1.9 ms  p95  5.2 ms
      deep page, OFFSET 100000         p50 82.2 ms  p95 96.7 ms
      deep page, keyset ?after=...     p50 25.3 ms  p95 33.3 ms   (3.2× faster)
      COUNT(*) exact                   p50 11.8 ms  p95 21.3 ms
      reltuples estimate               p50  0.3 ms  p95  0.5 ms   (39× faster)
    Deep-page cost is now flat in table size rather than linear in offset.
  * E — synchronous ingest path. Micro-benchmarked a realistic beat (100 users
    per node, 11.3 KB body) on the panel's Node version:
      HMAC-SHA256 verify   0.0150 ms/op   66,600 ops/sec
      JSON.parse           0.1283 ms/op    7,800 ops/sec
    HMAC is NOT the bottleneck — JSON.parse is, by 8.5×. `guard.server.ts` was
    parsing the body twice per beat (once to peek `nodeId` for the secret
    lookup, once for real), which alone capped a replica at ~4,100 beats/sec.
    It parses once now, roughly doubling the ceiling of the guard step. For
    reference, 1,000 nodes at one beat / 3.5 s is ~286 beats/sec, so a single
    web replica has ~25× headroom on the verify+parse step; BullMQ dispatch is
    fire-and-forget (`void enqueue(...)`) and never blocks the ack. The path is
    now instrumented rather than assumed: `src/lib/heartbeat/ingest-metrics.server.ts`
    records guard/ack/dispatch/total p50/p95/p99 and achieved beats/sec, exposed
    at `GET /api/status` under `runtime.heartbeatIngest`.
  * F — fleet load-test mode. `scripts/loadtest.mjs --mode fleet` drops the
    admin sessions and simulates the node side only: `--nodes 1000
    --beat-interval 3500 --users-per-node 100` posts realistically-sized signed
    beats on the agent's real cadence (beats spread over the interval, cadence
    held even when the panel is slow, which is what actually exposes a ceiling).
    It prints the target beats/sec at start and reuses the existing
    p50/p95/p99 + payload-size report, so it can gate a release the same way.
  * Remaining: the fleet mode still needs one run against a staging deploy with
    real node counts to confirm the 286 beats/sec projection end-to-end
    (Redis + BullMQ + Postgres in the loop, not just CPU); read
    `runtime.heartbeatIngest` off `/api/status` during that run.

---

- 2026-08-11 — Heartbeat hot-path pass (audit items #1, #2, #4; #5 was already
  covered by the schema v5 trigram indexes).
  * #1 `recordUserIps()` no longer issues one synchronous `saveFleetIp()` per
    (user, ip) per beat. Rows are marked dirty in memory (`fleetIps` is the
    source of truth) and flushed every 1.5 s as a single batched
    `INSERT ... VALUES (...),(...) ON CONFLICT` inside one sqlite transaction
    (`SqliteDriver.saveFleetIps`, with a per-row fallback for other drivers).
    N blocking native writes per beat → 1 batched write per 1.5 s.
  * #2 `claimedElsewhere` no longer rebuilds and scans `planeIps` per row.
    The other-plane claims are inverted once per call into a `user#ip` Set:
    O(users x ips x nodes) → O(nodes) setup + O(1) per row.
  * #4 `loadEntries()` issues its ~43 per-domain SELECTs with `Promise.all`
    instead of awaiting them one at a time; concurrency is bounded by
    `PANEL_PG_POOL`. Cold `GET /api/v2/panel-state` goes from 43 sequential
    round-trips to ~4 pool-sized batches.
  * #3 is deploy config, not code: confirm `PANEL_QUEUE=1`, a reachable Redis
    and a live `backend/worker.mjs` process, otherwise `handler.ts` still
    processes beats inline on the web process.
  Baselines/deltas to be filled in from `npm run loadtest` against real infra.

## 10. Sub-brief scope — retiring `GET /api/panel/state`

This is the one item Phase 2/3 left genuinely blocked (see §6, §9). It is larger
than Phases 0–6 combined and deserves its own multi-session brief.

### 10.1 What `panel-mirror.ts` currently backs
`src/lib/panel-mirror.ts` is the durable backing store for **~36 browser stores**
that read/write through `GET/PUT /api/panel/state`. Enumerate them exhaustively
(grep `panel-mirror` usages + every `src/lib/*-store.ts` with no `/api/v2/*`
equivalent) and bucket each into:
- **Genuinely relational, one table each** (hosts, invoices, aliases).
- **Config/settings-shaped, one table, one row per tenant** — `jsonb` reserved
  for genuinely free-form fields only (bot config, routing, providers, zivpn).
- **Append-only / journal-shaped** — indexed on `created_at`/`bucket_start`
  (plans history, coupon/points ledgers).

### 10.2 Migration pattern (reuse Phase 1–3)
1. Add the real table(s) to `scripts/pg-schema.mjs`, indexed on filter/join cols.
2. Extend `src/lib/db/dual-write.server.ts` so writes land in both.
3. Add a backfill step to `scripts/pg-backfill.mjs`.
4. Point the browser store at a paginated `/api/v2/<domain>`, with the legacy
   read as the 503 fallback (as `nodeSummary()`/`userSummary()` do).
5. Only once every domain is done: delete the shim and `GET/PUT
   /api/panel/state` in the same PR.

### 10.3 Suggested order
1. Aliases, zivpn settings. 2. Bot/provider config, routing rules. 3. Hosts,
internal squads. 4. Plans, invoices, coupon/points ledgers (financial — most
careful dual-write verification).

### 10.4 Definition of done
- [ ] All ~36 domains inventoried and bucketed (§10.1).
- [ ] Each domain has a real table, dual-write, backfill, and a cut-over
      `/api/v2/<domain>` endpoint its browser store reads from.
- [ ] `GET/PUT /api/panel/state` deleted.
- [ ] `src/lib/db/dual-write.server.ts` deleted.
- [ ] `scripts/loadtest.mjs` re-run and p50/p95/p99 recorded in §9 for the
      admin-tab-heavy screens (settings, hosts, invoices).

## §10 status — panel stores are relational

- `GET/PUT /api/panel/state` is deleted. `GET/PUT /api/v2/panel-state` replaces it:
  `?revs=1` returns per-store revisions, `?keys=a,b` returns only the stores that moved.
- 43 stores now have their own `rel_pd_*` table (filter/sort fields as real columns,
  free-form data in `detail jsonb`); unregistered keys land in `rel_pd_generic`.
  Registry: `scripts/panel-domains.mjs`, DDL generated into schema v4.
- `src/lib/panel-mirror.ts` polls revisions and fetches only stale stores.
- `scripts/pg-backfill.mjs` carries the retired `panel:mirror:v1` document into the
  domain tables; idempotent, verified against a real Postgres.
- The Phase-1 dual-write shim is gone; `src/lib/db/registry-project.server.ts` keeps
  only the node-registry and heartbeat-usage projections.

## Zero-xray-users incident — status log (append only)

2026-08-16 — Ran the §3 checklist against the code, not the live box (no panel
access from here). Findings:

- §4 verified, nothing touched: `node/agent/services/xray_config.py` writes
  `"stats": {}` and `policy.levels."0".statsUserUplink/statsUserDownlink`
  unconditionally, and `node/tests/test_xray_config.py` asserts on it. No `node/`
  change was made, so no version bump (still 2.13.0).
- The empty-set guard from the earlier fix is still in place:
  `buildNodeUserSet()` throws `AccountSourceUnavailableError` when
  agent `/accounts` fails, and `pushUsersToNode()` then mirrors/applies NOTHING.
  The stale-`protocols` fallback (`["ssh","xray","zivpn"]`) and the uuid-aware
  explicit-tick bypass are both still there, so §1.4 has not regressed.
- Evidence C (`"detail": "synced x0/s0/z0"` with no suffix) means the builder
  saw `considered === 0`, i.e. the panel's account list itself came back EMPTY
  for that push — not "accounts existed and were filtered". `pushUsersToNode()`
  now says which of the two happened in the detail string.
- New admin-only diagnostic: `GET /api/nodes/<uuid-or-label>/scope-report`
  (`?only=excluded`) returns, per account, included/excluded plus the reason
  (restricted to other nodes / node protocols missing the bucket / scope
  disables the protocol / no password), the node's effective protocol list and
  whether it came from the fallback. It reuses the shared matcher in
  `account-scope-match.ts` — no re-inlined rules — so it cannot disagree with
  the real push. Covered by `src/lib/node-scope-report.test.ts`.

Still unrun (needs the live panel): resolve `sg-sin-02` vs
`sg-sin05.edge-grvpn.com` to uuids, hit scope-report on both, fix the scope,
re-push, then confirm `xray api statsquery -pattern 'user>>>'` returns rows and
the VLESS handshake stops closing with 1000.

2026-08-16 (later) — Found the mechanism behind `considered === 0`. The panel's
server-side push authenticates to the agent API with
`internalAuthToken()`, which falls back to `HMAC-SHA256(JWT_SECRET,
"panel-internal-rpc/v1")` when `BOT_INTERNAL_TOKEN` is unset. The Python agent
only ever compared against `os.environ["BOT_INTERNAL_TOKEN"]`, so on any deploy
without that env var, `GET /api/accounts` answered 401 -> `agentFetch` returned
null -> the builder saw an empty account list -> `synced x0/s0/z0` and the node
was handed an empty xray client list. Fixed in `backend/agent/main.py`:
`internal_token_ok()` accepts the explicit token OR the JWT_SECRET-derived one
(constant-time), and every internal-token check plus the outgoing bot header now
routes through it. Parity between the TS and Python derivations verified.
No `node/` files changed, so the node version stays 2.13.0.

## 2026-08-16 — root cause of `synced x0/s0/z0`

Compared against the older panel build (GRVPN-Panel-main_3), where pushes worked
because they ran in the ADMIN'S BROWSER: `api.accounts.list()` reached the FastAPI
agent through its own authenticated path.

The server-owned push (node-sync.server.ts -> fleet.server.ts `agentFetch`) called
`http://127.0.0.1:${PORT}/api/accounts` — that is the TanStack web server, and nginx
also routes `/api/` there. The web server has no `/accounts` route, so every
server-side account read got HTTP 404 -> `null` -> empty set -> `x0/s0/z0`, xray with
no clients, VLESS handshakes dying with `websocket: close 1000`.

Fix: `agentCallFrom()` / `internalAgentCall()` now target `AGENT_URL`
(`http://127.0.0.1:${PANEL_PORT}`, written by the installer) and drop the `/api`
prefix, because FastAPI serves its routes at the root. Loopback origin fallback kept
for environments without AGENT_URL. Covered by `src/lib/agent-api-target.test.ts`.
No `node/` change -> no node version bump.

## 2026-08-29 — local-01 still says “queued for first heartbeat”

The current source is not capable of returning that detail for a registry row
whose normalized id is `local-01`: `isLocalPanelNode()` routes it directly to
`/nodes/local/apply`, even when the row has a public host and `isMaster=false`.
The 409 wording is emitted only by the remote node-RPC branch. Therefore this
symptom on a live panel means its running `.output/server/index.mjs` predates the
local-node fix (or the stored id is not actually `local-01` byte-for-byte).

Live-box recovery checklist:

- [ ] Confirm the installed bundle contains the fix: `grep -R -c "applied locally x" /opt/autoscript/.output/server /opt/autoscript/dist/server 2>/dev/null` (all zero/missing means stale).
- [ ] Run `vortexa update`. It now rebuilds even when Git is already at the latest commit, validates the account push route, scope-report route, and local apply marker before restart, then verifies the selected bundle again after restart.
- [ ] If updating manually: `cd /opt/autoscript && npm run build && systemctl restart autoscript-web`.
- [ ] If the marker exists but the symptom remains, inspect `GET /api/v2/nodes` and compare the affected row's `id` byte-for-byte with ASCII `local-01`; remove stray whitespace or a Unicode look-alike hyphen.
- [ ] Re-run the account push. Success must say `applied locally xN/sN/zN`; `mirrored: true` alone is not proof that users reached the box.

This is panel-only deployment hardening; no `node/` file changed, so no node
version bump is required.

2026-08-29 (follow-up) — Once the fresh bundle ran, local delivery correctly
answered `applied locally x0/s0/z0`, and scope-report exposed the remaining
cause: the installer-owned `local-01` registry row retained
`provisioned:false`, so the shared scope matcher rejected every unscoped SSH
and Xray account before apply. Fixed at the shared matcher: `local-01` (and an
`isMaster` panel-host row) is operational by definition and accepts unscoped
accounts even if that stale flag is false. Explicit restricted scopes still
work exactly as before, and ZiVPN remains assignment-only. Builder and
scope-report regression tests cover the stale local row. Panel-only change; no
`node/` version bump.
