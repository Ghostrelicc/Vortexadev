// Phase 1 — PostgreSQL as the durable store.
//
// `PostgresDriver` implements exactly the same `Driver` shape that
// panel-store.server.ts already defines for memory / sqlite / json, so it is
// a drop-in third option selected by `PANEL_DB=postgres` + `PANEL_PG_URL`.
// Nothing else in the app changes.
//
// The Driver contract is synchronous while node-postgres is asynchronous, so
// this driver is a WRITE-BEHIND buffer:
//
//   • every save*/delete* call mutates an in-memory op buffer and returns
//     immediately (never blocks the heartbeat path),
//   • a flusher drains the buffer into Postgres every FLUSH_MS inside one
//     transaction, coalescing repeated writes to the same key,
//   • checkpoint()/close() force a drain, and SIGTERM already calls both.
//
// Reads that must be synchronous (getKv, readUsageEvents) are served from
// mirrors loaded at boot and kept in step with every write — the same data
// the in-process Maps already hold, just backed by Postgres instead of a file.
//
// If `pg` is not installed or the server is unreachable, construction throws
// and panel-store falls back to sqlite/json exactly like today.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { optionalModule, loadRepoModule } from "@/lib/optional-module.server";
import { SCHEMA_VERSION } from "@/lib/runtime-flags.server";

const FLUSH_MS = 300;
// How often the kv mirror is re-read from Postgres. web and worker are separate
// processes, so a value written by one is otherwise invisible to the other
// forever (the mirror is only populated at boot and by this process's writes).
const KV_REFRESH_MS = 3_000;
/** How many journal rows we keep mirrored in memory for sync reads. */
const JOURNAL_MIRROR_CAP = 50_000;
const JOURNAL_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;

interface Op {
  sql: string;
  args: unknown[];
}

export interface PgHealth {
  configured: boolean;
  connected: boolean;
  hydrated: boolean;
  pendingWrites: number;
  lastError: string | null;
  lastFlushMs: number;
  schemaVersion: number;
}

const health: PgHealth = {
  configured: false,
  connected: false,
  hydrated: false,
  pendingWrites: 0,
  lastError: null,
  lastFlushMs: 0,
  schemaVersion: SCHEMA_VERSION,
};

export function pgHealth(): PgHealth {
  return { ...health };
}

export class PostgresDriver {
  readonly name = "postgres";
  private pool: any;
  private ready: Promise<void>;
  private ops = new Map<string, Op>();
  private appends: Op[] = [];
  private seq = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private kvTimer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;
  private kvMirror = new Map<string, unknown>();
  private journal: any[] = [];
  private journalIds = new Set<string>();
  /** Sync-readable mirror of the pins table. The Driver contract's readPin is
   *  synchronous, so without this the Postgres driver could never answer
   *  "is this node paired?" and a node paired by the web process stayed
   *  invisible to the worker forever ("queued for first heartbeat"). */
  private pinMirror = new Map<string, any>();
  private sink: any = null;

  constructor(url: string) {
    const pg = optionalModule<any>("pg");
    if (!pg?.Pool) throw new Error("`pg` is not installed");
    health.configured = true;
    this.pool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.PANEL_PG_POOL || 8),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
    });
    this.pool.on?.("error", (e: Error) => {
      health.connected = false;
      health.lastError = e.message;
    });
    this.ready = this.init();
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    (this.timer as any).unref?.();
    this.kvTimer = setInterval(() => void this.refreshKvMirror(), KV_REFRESH_MS);
    (this.kvTimer as any).unref?.();
  }

  /** Resolves once the schema exists and the sync mirrors are warm. */
  whenReady(): Promise<void> {
    return this.ready;
  }

  private async init(): Promise<void> {
    const schema = await loadRepoModule<any>("scripts/pg-schema.mjs");
    if (!schema?.ensurePanelSchema) {
      throw new Error("scripts/pg-schema.mjs not found next to the install root");
    }
    const client = await this.pool.connect();
    try {
      await schema.ensurePanelSchema(client);
      health.connected = true;
      health.lastError = null;
      // Warm the mirrors that back the synchronous read surface.
      const kv = await client.query("SELECT key, json FROM kv");
      for (const r of kv.rows) this.kvMirror.set(String(r.key), r.json ?? null);
      const j = await client.query(
        `SELECT id, ts, node_id, username, account_id, down, up, xray, ssh, zivpn
         FROM usage_events ORDER BY ts DESC LIMIT ${JOURNAL_MIRROR_CAP}`,
      );
      this.journal = j.rows.map(rowToUsageEvent).reverse();
      for (const r of this.journal) this.journalIds.add(r.id);
    } finally {
      client.release();
    }
  }

  // ── write-behind plumbing ───────────────────────────────────────────────

  /** Coalesced write: a later write to the same key replaces the earlier one. */
  private put(key: string, sql: string, args: unknown[]): void {
    this.ops.set(key, { sql, args });
    health.pendingWrites = this.ops.size + this.appends.length;
  }

  /** Ordered write that must not be collapsed (inserts, deletes). */
  private push(sql: string, args: unknown[]): void {
    this.appends.push({ sql, args });
    if (this.appends.length > 200_000) this.appends.splice(0, this.appends.length - 200_000);
    health.pendingWrites = this.ops.size + this.appends.length;
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    if (!this.ops.size && !this.appends.length) return;
    this.flushing = true;
    const ops = [...this.appends, ...this.ops.values()];
    this.appends = [];
    this.ops.clear();
    const t0 = Date.now();
    let client: any = null;
    try {
      await this.ready;
      client = await this.pool.connect();
      await client.query("BEGIN");
      for (const op of ops) await client.query(op.sql, op.args);
      await client.query("COMMIT");
      health.connected = true;
      health.lastError = null;
    } catch (e) {
      try {
        await client?.query("ROLLBACK");
      } catch {
        /* connection already gone */
      }
      health.connected = false;
      health.lastError = (e as Error).message;
      // Never drop measured usage because Postgres blipped: put the batch
      // back at the front of the append list and retry on the next tick.
      this.appends = ops.concat(this.appends);
      console.warn(`[panel-pg] flush failed (${(e as Error).message}); ${ops.length} writes requeued.`);
    } finally {
      client?.release?.();
      health.lastFlushMs = Date.now() - t0;
      health.pendingWrites = this.ops.size + this.appends.length;
      this.flushing = false;
    }
  }

  // ── hydration ───────────────────────────────────────────────────────────

  /** Async by nature: the sink is replayed as soon as the first query set
   *  returns (a few hundred ms after boot). The sink setters are idempotent
   *  replace-writes, so a late replay is safe — the very first heartbeats
   *  simply land before the historical rows, exactly as they do today on a
   *  cold sqlite boot. */
  hydrate(sink: any): void {
    this.sink = sink;
    void this.hydrateAsync(sink);
  }

  private async hydrateAsync(sink: any): Promise<void> {
    try {
      await this.ready;
      const q = (sql: string) => this.pool.query(sql);
      for (const r of (await q("SELECT node_id, json FROM beats")).rows) sink.beat(r.node_id, r.json);

      const byNode = new Map<string, Record<string, number>>();
      for (const r of (await q("SELECT node_id, username, bytes FROM user_totals")).rows) {
        const b = byNode.get(r.node_id) ?? {};
        b[r.username] = Number(r.bytes) || 0;
        byNode.set(r.node_id, b);
      }
      for (const [n, l] of byNode) sink.userTotals(n, l);

      const byProto = new Map<string, Record<string, any>>();
      for (const r of (await q("SELECT node_id, username, xray, ssh, zivpn FROM user_totals_by_proto")).rows) {
        const b = byProto.get(r.node_id) ?? {};
        b[r.username] = { xray: Number(r.xray) || 0, ssh: Number(r.ssh) || 0, zivpn: Number(r.zivpn) || 0 };
        byProto.set(r.node_id, b);
      }
      for (const [n, l] of byProto) sink.userTotalsByProto(n, l);

      const arc = (await q("SELECT total, xray, ssh, zivpn FROM archived WHERE id = 1")).rows[0];
      if (arc) {
        sink.archived({
          total: Number(arc.total) || 0,
          xray: Number(arc.xray) || 0,
          ssh: Number(arc.ssh) || 0,
          zivpn: Number(arc.zivpn) || 0,
        });
      }
      for (const r of (await q("SELECT node_id, fingerprint, agent_port, paired_at, updated_at, version FROM pins")).rows) {
        this.pinMirror.set(String(r.node_id), {
          fingerprint: String(r.fingerprint),
          agentPort: Number(r.agent_port) || 0,
          pairedAt: Number(r.paired_at) || 0,
          updatedAt: Number(r.updated_at) || 0,
          version: String(r.version ?? ""),
        });
        sink.pin(r.node_id, {
          fingerprint: String(r.fingerprint),
          agentPort: Number(r.agent_port) || 0,
          pairedAt: Number(r.paired_at) || 0,
          updatedAt: Number(r.updated_at) || 0,
          version: String(r.version ?? ""),
        });
      }
      for (const r of (await q("SELECT node_id, rev, users_json, at FROM user_sets")).rows) {
        sink.userSet(r.node_id, { rev: String(r.rev), users: r.users_json, at: Number(r.at) || 0 });
      }
      for (const r of (await q("SELECT username, json FROM user_series")).rows) sink.userSeries(r.username, r.json);
      for (const r of (await q("SELECT node_id, hour_key, json FROM node_hourly")).rows) {
        sink.nodeHourly(r.node_id, r.hour_key, r.json);
      }
      for (const r of (await q("SELECT node_id, json FROM last_counters")).rows) sink.lastCounters(r.node_id, r.json);
      for (const r of (await q("SELECT hour_key, json FROM retired_hourly")).rows) sink.retiredHourly(r.json);
      for (const r of (await q("SELECT username, ip, at, nodes_json FROM fleet_ips")).rows) {
        sink.fleetIp(r.username, r.ip, { at: Number(r.at) || 0, nodes: r.nodes_json ?? {} });
      }
      for (const r of (await q(
        "SELECT id, node_id, kind, ts, username, service, reason FROM events ORDER BY ts DESC LIMIT 300",
      )).rows) {
        const e: any = { id: r.id, nodeId: r.node_id, kind: r.kind, ts: Number(r.ts) || 0 };
        if (r.username) e.user = r.username;
        if (r.service) e.service = r.service;
        if (r.reason) e.reason = r.reason;
        sink.event(e);
      }
      for (const r of (await q("SELECT username, day, down, up FROM user_daily")).rows) {
        sink.userDaily(r.username, r.day, { down: Number(r.down) || 0, up: Number(r.up) || 0 });
      }
      const mb = (await q("SELECT usage_json, at FROM master_baseline WHERE id = 1")).rows[0];
      if (mb) sink.masterBaseline({ usage: mb.usage_json ?? {}, at: Number(mb.at) || 0 });

      health.hydrated = true;
      console.info("[panel-pg] hydrated fleet state from Postgres.");
    } catch (e) {
      health.lastError = (e as Error).message;
      console.warn(`[panel-pg] hydrate failed: ${(e as Error).message}`);
    }
  }

  // ── Driver surface ──────────────────────────────────────────────────────

  saveBeat(nodeId: string, entry: unknown): void {
    this.put(`beat:${nodeId}`,
      `INSERT INTO beats (node_id, json, at) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (node_id) DO UPDATE SET json = excluded.json, at = excluded.at`,
      [nodeId, JSON.stringify(entry ?? null), Date.now()]);
  }

  saveUserTotals(nodeId: string, ledger: Record<string, number>): void {
    // One statement per node ledger: delete + bulk re-insert via unnest so a
    // 1000-user node is a single round trip, not 1000.
    const users = Object.keys(ledger);
    const bytes = users.map((u) => Math.round(Number(ledger[u]) || 0));
    this.put(`totals:${nodeId}`,
      `WITH del AS (DELETE FROM user_totals WHERE node_id = $1)
       INSERT INTO user_totals (node_id, username, bytes)
       SELECT $1, u, b FROM unnest($2::text[], $3::bigint[]) AS t(u, b)
       ON CONFLICT (node_id, username) DO UPDATE SET bytes = excluded.bytes`,
      [nodeId, users, bytes]);
  }

  saveUserTotalsByProto(nodeId: string, ledger: Record<string, any>): void {
    const users = Object.keys(ledger);
    const xray = users.map((u) => Math.round(Number(ledger[u]?.xray) || 0));
    const ssh = users.map((u) => Math.round(Number(ledger[u]?.ssh) || 0));
    const zivpn = users.map((u) => Math.round(Number(ledger[u]?.zivpn) || 0));
    this.put(`proto:${nodeId}`,
      `WITH del AS (DELETE FROM user_totals_by_proto WHERE node_id = $1)
       INSERT INTO user_totals_by_proto (node_id, username, xray, ssh, zivpn)
       SELECT $1, u, x, s, z FROM unnest($2::text[], $3::bigint[], $4::bigint[], $5::bigint[]) AS t(u, x, s, z)
       ON CONFLICT (node_id, username) DO UPDATE
         SET xray = excluded.xray, ssh = excluded.ssh, zivpn = excluded.zivpn`,
      [nodeId, users, xray, ssh, zivpn]);
  }

  saveArchived(a: any): void {
    this.put("archived",
      `INSERT INTO archived (id, total, xray, ssh, zivpn) VALUES (1, $1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET total = excluded.total, xray = excluded.xray,
         ssh = excluded.ssh, zivpn = excluded.zivpn`,
      [Math.round(a?.total || 0), Math.round(a?.xray || 0), Math.round(a?.ssh || 0), Math.round(a?.zivpn || 0)]);
  }

  savePin(nodeId: string, e: any): void {
    this.pinMirror.set(String(nodeId), { ...e });
    this.put(`pin:${nodeId}`,
      `INSERT INTO pins (node_id, fingerprint, agent_port, paired_at, updated_at, version)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (node_id) DO UPDATE SET fingerprint = excluded.fingerprint,
         agent_port = excluded.agent_port, paired_at = excluded.paired_at,
         updated_at = excluded.updated_at, version = excluded.version`,
      [nodeId, e.fingerprint, e.agentPort || 0, e.pairedAt || 0, e.updatedAt || 0, e.version || ""]);
  }

  deletePin(nodeId: string): void {
    this.pinMirror.delete(String(nodeId));
    this.ops.delete(`pin:${nodeId}`);
    this.push("DELETE FROM pins WHERE node_id = $1", [nodeId]);
  }

  /** Sync pin lookup served from the mirror (boot snapshot + every local
   *  write). Misses fall through to readPinAsync. */
  readPin(nodeId: string): any | null {
    return this.pinMirror.get(String(nodeId)) ?? null;
  }

  /** Authoritative single-row pin lookup, straight from Postgres, so a pin
   *  written by a SIBLING process after this one booted is still found. */
  async readPinAsync(nodeId: string): Promise<any | null> {
    await this.ready;
    const r = (await this.pool.query(
      "SELECT fingerprint, agent_port, paired_at, updated_at, version FROM pins WHERE node_id = $1",
      [nodeId],
    )).rows[0];
    if (!r) return null;
    const row = {
      fingerprint: String(r.fingerprint),
      agentPort: Number(r.agent_port) || 0,
      pairedAt: Number(r.paired_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
      version: String(r.version ?? ""),
    };
    this.pinMirror.set(String(nodeId), row);
    return row;
  }

  saveUserSet(nodeId: string, e: any): void {
    this.put(`userset:${nodeId}`,
      `INSERT INTO user_sets (node_id, rev, users_json, at) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (node_id) DO UPDATE SET rev = excluded.rev,
         users_json = excluded.users_json, at = excluded.at`,
      [nodeId, e.rev, JSON.stringify(e.users ?? null), e.at || Date.now()]);
  }

  saveUserSeries(user: string, s: unknown): void {
    this.put(`series:${user}`,
      `INSERT INTO user_series (username, json) VALUES ($1, $2::jsonb)
       ON CONFLICT (username) DO UPDATE SET json = excluded.json`,
      [user, JSON.stringify(s ?? null)]);
  }

  saveNodeHourly(nodeId: string, key: string, bucket: unknown): void {
    this.put(`hourly:${nodeId}:${key}`,
      `INSERT INTO node_hourly (node_id, hour_key, json) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (node_id, hour_key) DO UPDATE SET json = excluded.json`,
      [nodeId, key, JSON.stringify(bucket ?? null)]);
  }

  deleteNodeHourly(nodeId: string): void {
    for (const k of [...this.ops.keys()]) if (k.startsWith(`hourly:${nodeId}:`)) this.ops.delete(k);
    this.push("DELETE FROM node_hourly WHERE node_id = $1", [nodeId]);
  }

  saveLastCounters(nodeId: string, snap: unknown): void {
    this.put(`counters:${nodeId}`,
      `INSERT INTO last_counters (node_id, json) VALUES ($1, $2::jsonb)
       ON CONFLICT (node_id) DO UPDATE SET json = excluded.json`,
      [nodeId, JSON.stringify(snap ?? null)]);
  }

  addRetiredHourly(row: any): void {
    // Additive across deleted nodes — merged in SQL so two panels/workers
    // retiring nodes at the same hour cannot clobber each other.
    this.push(
      `INSERT INTO retired_hourly (hour_key, json) VALUES ($1, $2::jsonb)
       ON CONFLICT (hour_key) DO UPDATE SET json = (
         SELECT jsonb_object_agg(k, CASE WHEN k = 't' THEN retired_hourly.json -> 't'
                                         ELSE to_jsonb(COALESCE((retired_hourly.json ->> k)::bigint, 0)
                                                     + COALESCE((excluded.json ->> k)::bigint, 0)) END)
         FROM (SELECT DISTINCT jsonb_object_keys(retired_hourly.json || excluded.json) AS k) keys
       )`,
      [row.t, JSON.stringify(row)]);
  }

  saveFleetIp(user: string, ip: string, row: any): void {
    this.put(`fleetip:${user}:${ip}`,
      `INSERT INTO fleet_ips (username, ip, at, nodes_json) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (username, ip) DO UPDATE SET at = excluded.at, nodes_json = excluded.nodes_json`,
      [user, ip, row.at || 0, JSON.stringify(row.nodes ?? {})]);
  }

  deleteFleetIp(user: string, ip: string): void {
    this.ops.delete(`fleetip:${user}:${ip}`);
    this.push("DELETE FROM fleet_ips WHERE username = $1 AND ip = $2", [user, ip]);
  }

  pushEvent(e: any): void {
    this.push(
      `INSERT INTO events (id, node_id, kind, ts, username, service, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET ts = excluded.ts`,
      [e.id, e.nodeId, e.kind, e.ts, e.user ?? null, e.service ?? null, e.reason ?? null]);
    this.push(
      "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY ts DESC LIMIT 300)", []);
  }

  saveMasterBaseline(b: any): void {
    this.put("baseline",
      `INSERT INTO master_baseline (id, usage_json, at) VALUES (1, $1::jsonb, $2)
       ON CONFLICT (id) DO UPDATE SET usage_json = excluded.usage_json, at = excluded.at`,
      [JSON.stringify(b?.usage ?? {}), b?.at || Date.now()]);
  }

  saveUserDaily(user: string, day: string, row: any): void {
    this.put(`daily:${user}:${day}`,
      `INSERT INTO user_daily (username, day, down, up) VALUES ($1, $2, $3, $4)
       ON CONFLICT (username, day) DO UPDATE SET down = excluded.down, up = excluded.up`,
      [user, day, Math.round(row?.down || 0), Math.round(row?.up || 0)]);
  }

  appendUsageEvent(row: any): void {
    if (this.journalIds.has(row.id)) return; // same guard the PK gives us
    this.journalIds.add(row.id);
    this.journal.push(row);
    if (this.journal.length > JOURNAL_MIRROR_CAP) {
      const dropped = this.journal.splice(0, this.journal.length - JOURNAL_MIRROR_CAP);
      for (const d of dropped) this.journalIds.delete(d.id);
    }
    this.push(
      `INSERT INTO usage_events (id, ts, node_id, username, account_id, down, up, xray, ssh, zivpn)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
      [row.id, row.ts, row.nodeId, row.user, row.accountId ?? null,
        Math.round(row.down || 0), Math.round(row.up || 0),
        Math.round(row.xray || 0), Math.round(row.ssh || 0), Math.round(row.zivpn || 0)]);
    this.journalWrites += 1;
    if (this.journalWrites % 500 === 0) {
      this.push("DELETE FROM usage_events WHERE ts < $1", [Date.now() - JOURNAL_MAX_AGE_MS]);
    }
  }

  private journalWrites = 0;

  readUsageEvents(opts: any = {}): any[] {
    const out = this.journal.filter((r) =>
      (opts.since == null || r.ts >= opts.since)
      && (opts.until == null || r.ts <= opts.until)
      && (!opts.user || r.user === opts.user)
      && (!opts.nodeId || r.nodeId === opts.nodeId));
    out.sort((a, b) => a.ts - b.ts);
    return opts.limit ? out.slice(0, opts.limit) : out;
  }

  deleteNode(nodeId: string): void {
    for (const k of [...this.ops.keys()]) {
      if (k.endsWith(`:${nodeId}`) || k.includes(`:${nodeId}:`)) this.ops.delete(k);
    }
    for (const t of ["beats", "user_totals", "user_totals_by_proto", "pins", "user_sets", "node_hourly", "last_counters"]) {
      this.push(`DELETE FROM ${t} WHERE node_id = $1`, [nodeId]);
    }
  }

  deleteUser(user: string): void {
    this.journal = this.journal.filter((r) => r.user !== user);
    this.journalIds = new Set(this.journal.map((r) => r.id));
    for (const t of ["user_totals", "user_totals_by_proto", "user_series", "user_daily", "fleet_ips", "usage_events"]) {
      this.push(`DELETE FROM ${t} WHERE username = $1`, [user]);
    }
    this.push("DELETE FROM events WHERE username = $1", [user]);
  }

  /** Re-read the whole kv table so writes made by other processes become
   *  visible to this one's synchronous getKv(). Pending local writes win. */
  private async refreshKvMirror(): Promise<void> {
    if (!health.connected) return;
    try {
      const res = await this.pool.query("SELECT key, json FROM kv");
      const seen = new Set<string>();
      for (const r of res.rows) {
        const key = String(r.key);
        seen.add(key);
        // Do not clobber a local write that has not been flushed yet.
        if (this.ops.has(`kv:${key}`)) continue;
        this.kvMirror.set(key, r.json ?? null);
      }
      for (const key of [...this.kvMirror.keys()]) {
        if (!seen.has(key) && !this.ops.has(`kv:${key}`)) this.kvMirror.delete(key);
      }
    } catch {
      /* transient: the next tick retries */
    }
  }

  getKv(key: string): unknown {
    return this.kvMirror.has(key) ? (this.kvMirror.get(key) ?? null) : null;
  }

  setKv(key: string, value: unknown): void {
    if (value === null || value === undefined) {
      this.kvMirror.delete(key);
      this.ops.delete(`kv:${key}`);
      this.push("DELETE FROM kv WHERE key = $1", [key]);
      return;
    }
    this.kvMirror.set(key, value);
    this.put(`kv:${key}`,
      `INSERT INTO kv (key, json) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET json = excluded.json`,
      [key, JSON.stringify(value)]);
  }

  checkpoint(): void {
    void this.flush();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.kvTimer) clearInterval(this.kvTimer);
    this.kvTimer = null;
    void this.flush().then(() => this.pool.end?.()).catch(() => undefined);
  }

  /** Shutdown path: wait until every buffered write is committed (or the
   *  deadline passes) BEFORE the process exits. `close()` alone only started
   *  the flush, and SIGTERM's process.exit() killed it mid-flight, so an
   *  update/restart dropped the last write-behind window of usage. */
  async drain(deadlineMs = 8_000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.kvTimer) clearInterval(this.kvTimer);
    this.kvTimer = null;
    const until = Date.now() + deadlineMs;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    while (Date.now() < until && (this.flushing || this.ops.size || this.appends.length)) {
      if (this.flushing) { await pause(25); continue; }
      await this.flush();
      if (this.ops.size || this.appends.length) await pause(200);
    }
    try { await this.pool.end?.(); } catch { /* already closed */ }
  }
}

function rowToUsageEvent(r: any) {
  return {
    id: String(r.id),
    ts: Number(r.ts) || 0,
    nodeId: String(r.node_id),
    user: String(r.username),
    accountId: r.account_id ? String(r.account_id) : undefined,
    down: Number(r.down) || 0,
    up: Number(r.up) || 0,
    xray: Number(r.xray) || 0,
    ssh: Number(r.ssh) || 0,
    zivpn: Number(r.zivpn) || 0,
  };
}