// Server-side persistence side-loop for the panel's fleet state.
//
// Design goal: the existing `globalThis`-scoped Maps in node-heartbeat.ts and
// node-handshake.ts keep working unchanged — they remain the fast in-process
// read path. This module adds a durability layer *around* them:
//
//   1. On boot, hydrate() reads the on-disk store back into those Maps so a
//      panel restart resumes from where it left off (userTotals, archived,
//      pins, hourly buckets, retired history, per-user series, master beat
//      baseline).
//   2. Every mutation site in the heartbeat/handshake routes calls one of the
//      persist.* helpers below to mirror the change to disk.
//
// Two drivers ship in this file:
//
//   • MemoryDriver — the default. No-op writes. Preview / Cloudflare Workers
//     / any environment where a real disk isn't available keeps working
//     exactly like today.
//   • SqliteDriver — activated when *both* `PANEL_DB_PATH` env is set AND
//     `better-sqlite3` resolves at require time. Writes are synchronous
//     (better-sqlite3 is a native sync API) which is fine because each write
//     is one small UPSERT; a background WAL checkpoint keeps the file lean.
//
// If better-sqlite3 isn't installed the module logs one line at boot and
// silently falls back to memory — nothing breaks.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from "node:module";

import { isNotDurableKey, trimMirrorValue } from "@/lib/panel-retention";
import { recordTiming, startTimingReporter } from "@/lib/panel-timing.server";
import { PostgresDriver } from "@/lib/panel-pg.server";
import { postgresEnabled, postgresUrl } from "@/lib/runtime-flags.server";
import type { NodeHourlyBucket, ArchivedUsage } from "@/routes/api/public/node-heartbeat";

const req = typeof require !== "undefined"
  ? require
  : createRequire(import.meta.url);

// ─────────────────────────────────────────────────────────────────────────
// Driver interface. Keep methods small and additive so a Postgres/Redis
// driver would be a straightforward drop-in later.

interface Driver {
  readonly name: string;
  hydrate(sink: HydrationSink): void;

  saveBeat(nodeId: string, entry: unknown): void;
  saveUserTotals(nodeId: string, ledger: Record<string, number>): void;
  saveUserTotalsByProto(nodeId: string, ledger: Record<string, ProtoBytes>): void;
  saveArchived(archived: ArchivedUsage): void;
  savePin(nodeId: string, entry: PinRow): void;
  deletePin(nodeId: string): void;
  /** Targeted single-row pin lookup for the hot pairing path. Optional so a
   *  driver that cannot answer synchronously simply falls through to null. */
  readPin?(nodeId: string): PinRow | null;
  /** Authoritative (possibly remote) single-row pin lookup. Drivers backed by
   *  a shared database implement this so one process can see a pin another
   *  process wrote after boot. */
  readPinAsync?(nodeId: string): Promise<PinRow | null>;
  saveUserSet(nodeId: string, entry: UserSetRow): void;
  /** Targeted single-row user-set lookup. Drivers backed by shared storage
   *  implement this so a process that did NOT write the set (e.g. the process
   *  serving heartbeats) still hands the node its newest users. */
  readUserSet?(nodeId: string): UserSetRow | null;
  saveUserSeries(user: string, series: UserSeriesRow): void;
  saveNodeHourly(nodeId: string, key: string, bucket: NodeHourlyBucket): void;
  deleteNodeHourly(nodeId: string): void;
  saveLastCounters(nodeId: string, snap: CounterSnapRow): void;
  addRetiredHourly(row: NodeHourlyBucket): void;
  saveFleetIp(user: string, ip: string, row: FleetIpRow): void;
  deleteFleetIp(user: string, ip: string): void;
  /** Optional bulk upsert: one statement (or one transaction) for N rows.
   *  Drivers that don't implement it fall back to the per-row path. */
  saveFleetIps?(rows: Array<{ user: string; ip: string; row: FleetIpRow }>): void;
  pushEvent(evt: NodeEventRow): void;
  saveMasterBaseline(baseline: MasterBaseline): void;
  saveUserDaily(user: string, day: string, row: UserDailyRow): void;
  /** Append-only usage journal: one row per measured delta, never rewritten. */
  appendUsageEvent(row: UsageEventRow): void;
  readUsageEvents(opts?: UsageEventQuery): UsageEventRow[];


  deleteNode(nodeId: string): void;
  /** Erase every trace of a username from the durable store. */
  deleteUser(user: string): void;

  getKv?(key: string): unknown;
  setKv?(key: string, value: unknown): void;

  /** Force everything buffered to hit disk right now (periodic checkpoint
   *  + pre-restart save) without closing the driver. */
  checkpoint(): void;
  close(): void;
  /** Optional async shutdown: resolves once buffered writes are committed. */
  drain?(): Promise<void>;
}

export interface ProtoBytes { xray: number; ssh: number; zivpn: number }
/** One calendar day of traffic for one user (UTC day key `YYYY-MM-DD`). */
export interface UserDailyRow { down: number; up: number }

/** One immutable line of the usage journal: "node N credited user U these
 *  bytes at time T". Totals are derived state and can be rebuilt from these
 *  rows, which is what makes a panel migration lossless — copy the store and
 *  the whole billing history comes with it. */
export interface UsageEventRow {
  /** Deterministic per (node, user, beat) so a retry cannot double-count. */
  id: string;
  ts: number;
  nodeId: string;
  /** Login used on the node at measurement time. */
  user: string;
  /** Permanent account UUID when the panel knows it — survives renames. */
  accountId?: string;
  down: number;
  up: number;
  xray: number;
  ssh: number;
  zivpn: number;
}

export interface UsageEventQuery {
  since?: number;
  until?: number;
  user?: string;
  nodeId?: string;
  limit?: number;
}

/** JSON-driver journal bound: ~a month of beats for a small fleet. */
const USAGE_JOURNAL_CAP = 50_000;
/** Sqlite journal retention. Rows older than this are pruned on write. */
const USAGE_JOURNAL_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // ~13 months

function filterUsageEvents(rows: UsageEventRow[], opts: UsageEventQuery): UsageEventRow[] {
  const out = rows.filter((r) =>
    (opts.since == null || r.ts >= opts.since)
    && (opts.until == null || r.ts <= opts.until)
    && (!opts.user || r.user === opts.user)
    && (!opts.nodeId || r.nodeId === opts.nodeId));
  out.sort((a, b) => a.ts - b.ts);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/** Union two journals by id (rows are immutable, so no value merge needed). */
function mergeUsageEvents(a?: UsageEventRow[], b?: UsageEventRow[]): UsageEventRow[] {
  const byId = new Map<string, UsageEventRow>();
  for (const r of b ?? []) byId.set(r.id, r);
  for (const r of a ?? []) byId.set(r.id, r);
  const out = [...byId.values()].sort((x, y) => x.ts - y.ts);
  return out.length > USAGE_JOURNAL_CAP ? out.slice(-USAGE_JOURNAL_CAP) : out;
}

export interface PinRow { fingerprint: string; agentPort: number; pairedAt: number; updatedAt: number; version: string }
export interface UserSetRow { rev: string; users: any; at: number }
export interface UserSeriesRow { m: Record<number, [number, number, number?]>; h: Record<number, [number, number, number?]> }
export interface CounterSnapRow {
  rx: number; tx: number;
  xrayRx: number; xrayTx: number;
  sshRx: number; sshTx: number;
  zivpnRx: number; zivpnTx: number;
  /** Cumulative physical NIC counters (wire bytes), separate from VPN totals. */
  vpsRx?: number; vpsTx?: number;
  at: number;
}
export interface FleetIpRow { at: number; nodes: Record<string, number> }
export interface NodeEventRow {
  id: string; nodeId: string; kind: string; ts: number;
  user?: string; service?: string; reason?: string;
}
export interface MasterBaseline {
  usage: Record<string, number>;
  at: number;
}

/** Sink receiving state loaded from disk. hydrate() calls these to warm the
 *  in-memory Maps that the heartbeat route already reads from. */
export interface HydrationSink {
  beat(nodeId: string, entry: any): void;
  userTotals(nodeId: string, ledger: Record<string, number>): void;
  userTotalsByProto(nodeId: string, ledger: Record<string, ProtoBytes>): void;
  archived(archived: ArchivedUsage): void;
  pin(nodeId: string, entry: PinRow): void;
  userSet(nodeId: string, entry: UserSetRow): void;
  userSeries(user: string, series: UserSeriesRow): void;
  nodeHourly(nodeId: string, key: string, bucket: NodeHourlyBucket): void;
  lastCounters(nodeId: string, snap: CounterSnapRow): void;
  retiredHourly(row: NodeHourlyBucket): void;
  fleetIp(user: string, ip: string, row: FleetIpRow): void;
  event(evt: NodeEventRow): void;
  masterBaseline(baseline: MasterBaseline): void;
  userDaily(user: string, day: string, row: UserDailyRow): void;
}

// ─────────────────────────────────────────────────────────────────────────
// MemoryDriver: no-op writer. Everything already lives in the module-level
// Maps that node-heartbeat.ts owns; this driver just doesn't persist.

class MemoryDriver implements Driver {
  readonly name = "memory";
  hydrate(_sink: HydrationSink): void { /* nothing on disk */ }
  saveBeat(): void {}
  saveUserTotals(): void {}
  saveUserTotalsByProto(): void {}
  saveArchived(): void {}
  savePin(): void {}
  deletePin(): void {}
  readPin(): PinRow | null { return null; }
  saveUserSet(): void {}
  readUserSet(): UserSetRow | null { return null; }
  saveUserSeries(): void {}
  saveNodeHourly(): void {}
  deleteNodeHourly(): void {}
  saveLastCounters(): void {}
  addRetiredHourly(): void {}
  saveFleetIp(): void {}
  deleteFleetIp(): void {}
  pushEvent(): void {}
  saveMasterBaseline(): void {}
  saveUserDaily(): void {}
  appendUsageEvent(): void {}
  readUsageEvents(): UsageEventRow[] { return []; }

  deleteNode(): void {}
  deleteUser(): void {}
  getKv(): unknown { return null; }
  setKv(): void {}
  checkpoint(): void {}
  close(): void {}
}

// ─────────────────────────────────────────────────────────────────────────
// SqliteDriver: durability on a self-hosted VPS.
//
// One .db file per panel process; better-sqlite3 in WAL mode gives us
// hundreds of small writes per second synchronously, which is comfortably
// above heartbeat load (one node beats every ~15s and touches ~a dozen
// rows). We compact the WAL on close.

/** Open a writable sqlite handle with a better-sqlite3-shaped API.
 *
 *  Order matters: the native `better-sqlite3` build is fastest when present,
 *  but a stock VPS never has it, which is why sqlite used to be unreachable
 *  and every install fell back to the JSON driver (rewrites the WHOLE state
 *  document on every flush — the thing that made an old panel feel slow).
 *  Node 22 ships `node:sqlite` in core, so the fast path now needs no native
 *  module at all. Statements are cached per SQL string: the heartbeat path
 *  runs the same dozen UPSERTs thousands of times an hour. */
function openSqliteWritable(path: string): any {
  try {
    const BS = req("better-sqlite3");
    return new BS(path);
  } catch { /* native module absent — use core sqlite */ }

  const { DatabaseSync } = req("node:sqlite");
  const db = new DatabaseSync(path);
  const cache = new Map<string, any>();
  const stmt = (sql: string) => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); cache.set(sql, s); }
    return s;
  };
  const norm = (v: any) =>
    v === undefined || v === null ? null
      : typeof v === "boolean" ? (v ? 1 : 0)
        : typeof v === "number" ? (Number.isFinite(v) ? v : 0)
          : typeof v === "object" ? JSON.stringify(v)
            : v;
  return {
    exec: (sql: string) => db.exec(sql),
    pragma: (p: string) => db.exec(`PRAGMA ${p};`),
    prepare: (sql: string) => ({
      run: (...a: any[]) => stmt(sql).run(...a.map(norm)),
      get: (...a: any[]) => stmt(sql).get(...a.map(norm)),
      all: (...a: any[]) => stmt(sql).all(...a.map(norm)),
    }),
    // better-sqlite3's transaction() returns a callable; mirror that so the
    // driver code below is identical for both backends.
    transaction: (fn: (...a: any[]) => void) => (...a: any[]) => {
      db.exec("BEGIN");
      try { fn(...a); db.exec("COMMIT"); }
      catch (e) { try { db.exec("ROLLBACK"); } catch { /* */ } throw e; }
    },
    close: () => db.close(),
  };
}

class SqliteDriver implements Driver {
  readonly name = "sqlite";
  private db: any;

  constructor(path: string) {
    this.db = openSqliteWritable(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.migrate();
  }


  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS beats (
        node_id TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_totals (
        node_id TEXT NOT NULL, username TEXT NOT NULL, bytes INTEGER NOT NULL,
        PRIMARY KEY (node_id, username)
      );
      CREATE TABLE IF NOT EXISTS user_totals_by_proto (
        node_id TEXT NOT NULL, username TEXT NOT NULL,
        xray INTEGER NOT NULL, ssh INTEGER NOT NULL, zivpn INTEGER NOT NULL,
        PRIMARY KEY (node_id, username)
      );
      CREATE TABLE IF NOT EXISTS archived (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        total INTEGER NOT NULL, xray INTEGER NOT NULL, ssh INTEGER NOT NULL, zivpn INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pins (
        node_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, agent_port INTEGER,
        paired_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version TEXT
      );
      CREATE TABLE IF NOT EXISTS user_sets (
        node_id TEXT PRIMARY KEY, rev TEXT NOT NULL, users_json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_series (
        username TEXT PRIMARY KEY, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS node_hourly (
        node_id TEXT NOT NULL, hour_key TEXT NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (node_id, hour_key)
      );
      CREATE TABLE IF NOT EXISTS last_counters (
        node_id TEXT PRIMARY KEY, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS retired_hourly (
        hour_key TEXT PRIMARY KEY, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fleet_ips (
        username TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, nodes_json TEXT NOT NULL,
        PRIMARY KEY (username, ip)
      );
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, node_id TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL,
        username TEXT, service TEXT, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS master_baseline (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        usage_json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_daily (
        username TEXT NOT NULL, day TEXT NOT NULL,
        down INTEGER NOT NULL, up INTEGER NOT NULL,
        PRIMARY KEY (username, day)
      );
      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY, ts INTEGER NOT NULL, node_id TEXT NOT NULL,
        username TEXT NOT NULL, account_id TEXT,
        down INTEGER NOT NULL, up INTEGER NOT NULL,
        xray INTEGER NOT NULL, ssh INTEGER NOT NULL, zivpn INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events(ts);
      CREATE INDEX IF NOT EXISTS idx_usage_events_user ON usage_events(username, ts);
      CREATE INDEX IF NOT EXISTS idx_usage_events_node ON usage_events(node_id, ts);
      CREATE TABLE IF NOT EXISTS kv (

        key TEXT PRIMARY KEY, json TEXT NOT NULL
      );
    `);
  }

  hydrate(sink: HydrationSink): void {
    for (const r of this.db.prepare("SELECT node_id, json FROM beats").all()) {
      try { sink.beat(r.node_id, JSON.parse(r.json)); } catch { /* corrupt row */ }
    }
    // Collapse rows-per-user back into { user: bytes } dict per node.
    const rows: any[] = this.db.prepare("SELECT node_id, username, bytes FROM user_totals").all();
    const byNode = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const b = byNode.get(r.node_id) ?? {};
      b[r.username] = Number(r.bytes) || 0;
      byNode.set(r.node_id, b);
    }
    for (const [nodeId, ledger] of byNode) sink.userTotals(nodeId, ledger);

    const protoRows: any[] = this.db.prepare("SELECT node_id, username, xray, ssh, zivpn FROM user_totals_by_proto").all();
    const byNodeProto = new Map<string, Record<string, ProtoBytes>>();
    for (const r of protoRows) {
      const b = byNodeProto.get(r.node_id) ?? {};
      b[r.username] = { xray: Number(r.xray) || 0, ssh: Number(r.ssh) || 0, zivpn: Number(r.zivpn) || 0 };
      byNodeProto.set(r.node_id, b);
    }
    for (const [nodeId, ledger] of byNodeProto) sink.userTotalsByProto(nodeId, ledger);

    const arc = this.db.prepare("SELECT total, xray, ssh, zivpn FROM archived WHERE id = 1").get();
    if (arc) sink.archived({ total: Number(arc.total) || 0, xray: Number(arc.xray) || 0, ssh: Number(arc.ssh) || 0, zivpn: Number(arc.zivpn) || 0 });

    for (const r of this.db.prepare("SELECT node_id, fingerprint, agent_port, paired_at, updated_at, version FROM pins").all()) {
      sink.pin(r.node_id, {
        fingerprint: String(r.fingerprint), agentPort: Number(r.agent_port) || 0,
        pairedAt: Number(r.paired_at) || 0, updatedAt: Number(r.updated_at) || 0,
        version: String(r.version ?? ""),
      });
    }
    for (const r of this.db.prepare("SELECT node_id, rev, users_json, at FROM user_sets").all()) {
      try { sink.userSet(r.node_id, { rev: r.rev, users: JSON.parse(r.users_json), at: Number(r.at) || 0 }); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT username, json FROM user_series").all()) {
      try { sink.userSeries(r.username, JSON.parse(r.json)); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT node_id, hour_key, json FROM node_hourly").all()) {
      try { sink.nodeHourly(r.node_id, r.hour_key, JSON.parse(r.json)); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT node_id, json FROM last_counters").all()) {
      try { sink.lastCounters(r.node_id, JSON.parse(r.json)); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT hour_key, json FROM retired_hourly").all()) {
      try { sink.retiredHourly(JSON.parse(r.json)); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT username, ip, at, nodes_json FROM fleet_ips").all()) {
      try { sink.fleetIp(r.username, r.ip, { at: Number(r.at) || 0, nodes: JSON.parse(r.nodes_json) }); } catch { /* corrupt */ }
    }
    for (const r of this.db.prepare("SELECT id, node_id, kind, ts, username, service, reason FROM events ORDER BY ts DESC LIMIT 300").all()) {
      const e: NodeEventRow = { id: r.id, nodeId: r.node_id, kind: r.kind, ts: Number(r.ts) || 0 };
      if (r.username) e.user = r.username;
      if (r.service) e.service = r.service;
      if (r.reason) e.reason = r.reason;
      sink.event(e);
    }
    for (const r of this.db.prepare("SELECT username, day, down, up FROM user_daily").all()) {
      sink.userDaily(r.username, r.day, { down: Number(r.down) || 0, up: Number(r.up) || 0 });
    }
    const mb = this.db.prepare("SELECT usage_json, at FROM master_baseline WHERE id = 1").get();
    if (mb) {
      try { sink.masterBaseline({ usage: JSON.parse(mb.usage_json), at: Number(mb.at) || 0 }); } catch { /* corrupt */ }
    }
  }

  saveBeat(nodeId: string, entry: unknown): void {
    this.db.prepare(
      "INSERT INTO beats (node_id, json, at) VALUES (?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET json=excluded.json, at=excluded.at"
    ).run(nodeId, JSON.stringify(entry), Date.now());
  }
  saveUserTotals(nodeId: string, ledger: Record<string, number>): void {
    // Replace the whole ledger for that node — cheap for realistic counts.
    const tx = this.db.transaction((rows: Array<[string, string, number]>) => {
      this.db.prepare("DELETE FROM user_totals WHERE node_id = ?").run(nodeId);
      const ins = this.db.prepare("INSERT INTO user_totals (node_id, username, bytes) VALUES (?, ?, ?)");
      for (const r of rows) ins.run(r[0], r[1], r[2]);
    });
    tx(Object.entries(ledger).map(([u, b]) => [nodeId, u, Number(b) || 0] as [string, string, number]));
  }
  saveUserTotalsByProto(nodeId: string, ledger: Record<string, ProtoBytes>): void {
    const tx = this.db.transaction((rows: Array<[string, string, number, number, number]>) => {
      this.db.prepare("DELETE FROM user_totals_by_proto WHERE node_id = ?").run(nodeId);
      const ins = this.db.prepare("INSERT INTO user_totals_by_proto (node_id, username, xray, ssh, zivpn) VALUES (?, ?, ?, ?, ?)");
      for (const r of rows) ins.run(r[0], r[1], r[2], r[3], r[4]);
    });
    tx(Object.entries(ledger).map(([u, p]) => [nodeId, u, p.xray || 0, p.ssh || 0, p.zivpn || 0] as [string, string, number, number, number]));
  }
  saveArchived(a: ArchivedUsage): void {
    this.db.prepare(
      "INSERT INTO archived (id, total, xray, ssh, zivpn) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET total=excluded.total, xray=excluded.xray, ssh=excluded.ssh, zivpn=excluded.zivpn"
    ).run(a.total || 0, a.xray || 0, a.ssh || 0, a.zivpn || 0);
  }
  savePin(nodeId: string, e: PinRow): void {
    this.db.prepare(
      "INSERT INTO pins (node_id, fingerprint, agent_port, paired_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET fingerprint=excluded.fingerprint, agent_port=excluded.agent_port, paired_at=excluded.paired_at, updated_at=excluded.updated_at, version=excluded.version"
    ).run(nodeId, e.fingerprint, e.agentPort || 0, e.pairedAt || 0, e.updatedAt || 0, e.version || "");
  }
  deletePin(nodeId: string): void {
    this.db.prepare("DELETE FROM pins WHERE node_id = ?").run(nodeId);
  }
  readPin(nodeId: string): PinRow | null {
    const r = this.db
      .prepare("SELECT fingerprint, agent_port, paired_at, updated_at, version FROM pins WHERE node_id = ?")
      .get(nodeId) as any;
    if (!r) return null;
    return {
      fingerprint: String(r.fingerprint),
      agentPort: Number(r.agent_port) || 0,
      pairedAt: Number(r.paired_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
      version: String(r.version ?? ""),
    };
  }
  saveUserSet(nodeId: string, e: UserSetRow): void {
    this.db.prepare(
      "INSERT INTO user_sets (node_id, rev, users_json, at) VALUES (?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET rev=excluded.rev, users_json=excluded.users_json, at=excluded.at"
    ).run(nodeId, e.rev, JSON.stringify(e.users), e.at || Date.now());
  }
  readUserSet(nodeId: string): UserSetRow | null {
    const r = this.db
      .prepare("SELECT rev, users_json, at FROM user_sets WHERE node_id = ?")
      .get(nodeId) as any;
    if (!r) return null;
    try {
      return { rev: String(r.rev), users: JSON.parse(r.users_json), at: Number(r.at) || 0 };
    } catch {
      return null;
    }
  }
  saveUserSeries(user: string, s: UserSeriesRow): void {
    this.db.prepare(
      "INSERT INTO user_series (username, json) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET json=excluded.json"
    ).run(user, JSON.stringify(s));
  }
  saveNodeHourly(nodeId: string, key: string, bucket: NodeHourlyBucket): void {
    this.db.prepare(
      "INSERT INTO node_hourly (node_id, hour_key, json) VALUES (?, ?, ?) ON CONFLICT(node_id, hour_key) DO UPDATE SET json=excluded.json"
    ).run(nodeId, key, JSON.stringify(bucket));
  }
  deleteNodeHourly(nodeId: string): void {
    this.db.prepare("DELETE FROM node_hourly WHERE node_id = ?").run(nodeId);
  }
  saveLastCounters(nodeId: string, snap: CounterSnapRow): void {
    this.db.prepare(
      "INSERT INTO last_counters (node_id, json) VALUES (?, ?) ON CONFLICT(node_id) DO UPDATE SET json=excluded.json"
    ).run(nodeId, JSON.stringify(snap));
  }
  addRetiredHourly(row: NodeHourlyBucket): void {
    // Retired hourly buckets are additive across every deleted node — merge on
    // conflict so two deletes at the same hour produce one combined row.
    const existing: any = this.db.prepare("SELECT json FROM retired_hourly WHERE hour_key = ?").get(row.t);
    let merged: NodeHourlyBucket = row;
    if (existing) {
      try {
        const prev = JSON.parse(existing.json) as NodeHourlyBucket;
        merged = {
          t: row.t,
          rxBytes: (prev.rxBytes || 0) + (row.rxBytes || 0),
          txBytes: (prev.txBytes || 0) + (row.txBytes || 0),
          xrayRxBytes: (prev.xrayRxBytes || 0) + (row.xrayRxBytes || 0),
          xrayTxBytes: (prev.xrayTxBytes || 0) + (row.xrayTxBytes || 0),
          sshRxBytes: (prev.sshRxBytes || 0) + (row.sshRxBytes || 0),
          sshTxBytes: (prev.sshTxBytes || 0) + (row.sshTxBytes || 0),
          zivpnRxBytes: (prev.zivpnRxBytes || 0) + (row.zivpnRxBytes || 0),
          zivpnTxBytes: (prev.zivpnTxBytes || 0) + (row.zivpnTxBytes || 0),
        };
      } catch { /* corrupt existing row → overwrite */ }
    }
    this.db.prepare(
      "INSERT INTO retired_hourly (hour_key, json) VALUES (?, ?) ON CONFLICT(hour_key) DO UPDATE SET json=excluded.json"
    ).run(row.t, JSON.stringify(merged));
  }
  saveFleetIp(user: string, ip: string, row: FleetIpRow): void {
    this.db.prepare(
      "INSERT INTO fleet_ips (username, ip, at, nodes_json) VALUES (?, ?, ?, ?) ON CONFLICT(username, ip) DO UPDATE SET at=excluded.at, nodes_json=excluded.nodes_json"
    ).run(user, ip, row.at || 0, JSON.stringify(row.nodes));
  }
  /** Bulk upsert — one multi-row INSERT per chunk inside a single
   *  transaction. better-sqlite3 is synchronous, so the per-row loop this
   *  replaces blocked the event loop once per (user, ip) on every heartbeat. */
  saveFleetIps(rows: Array<{ user: string; ip: string; row: FleetIpRow }>): void {
    if (!rows.length) return;
    const CHUNK = 200; // 4 bind params per row, well under SQLite's 999 limit
    const run = this.db.transaction((batch: Array<{ user: string; ip: string; row: FleetIpRow }>) => {
      for (let i = 0; i < batch.length; i += CHUNK) {
        const slice = batch.slice(i, i + CHUNK);
        const values = slice.map(() => "(?, ?, ?, ?)").join(", ");
        const args: unknown[] = [];
        for (const r of slice) args.push(r.user, r.ip, r.row.at || 0, JSON.stringify(r.row.nodes));
        this.db.prepare(
          `INSERT INTO fleet_ips (username, ip, at, nodes_json) VALUES ${values} ` +
          "ON CONFLICT(username, ip) DO UPDATE SET at=excluded.at, nodes_json=excluded.nodes_json"
        ).run(...args);
      }
    });
    run(rows);
  }
  deleteFleetIp(user: string, ip: string): void {
    this.db.prepare("DELETE FROM fleet_ips WHERE username = ? AND ip = ?").run(user, ip);
  }
  pushEvent(e: NodeEventRow): void {
    try {
      this.db.prepare(
        "INSERT OR REPLACE INTO events (id, node_id, kind, ts, username, service, reason) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(e.id, e.nodeId, e.kind, e.ts, e.user ?? null, e.service ?? null, e.reason ?? null);
      // Trim to last 300 rows so this table never grows unbounded.
      this.db.exec("DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY ts DESC LIMIT 300)");
    } catch { /* event storage is best-effort */ }
  }
  saveMasterBaseline(b: MasterBaseline): void {
    this.db.prepare(
      "INSERT INTO master_baseline (id, usage_json, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET usage_json=excluded.usage_json, at=excluded.at"
    ).run(JSON.stringify(b.usage), b.at || Date.now());
  }
  saveUserDaily(user: string, day: string, row: UserDailyRow): void {
    this.db.prepare(
      "INSERT INTO user_daily (username, day, down, up) VALUES (?, ?, ?, ?) ON CONFLICT(username, day) DO UPDATE SET down=excluded.down, up=excluded.up"
    ).run(user, day, Math.round(row.down || 0), Math.round(row.up || 0));
  }
  appendUsageEvent(row: UsageEventRow): void {
    // INSERT OR IGNORE: the id is deterministic per (node, user, beat), so a
    // retried heartbeat can never bill the same bytes twice.
    this.db.prepare(
      "INSERT OR IGNORE INTO usage_events (id, ts, node_id, username, account_id, down, up, xray, ssh, zivpn) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      row.id, row.ts, row.nodeId, row.user, row.accountId ?? null,
      Math.round(row.down || 0), Math.round(row.up || 0),
      Math.round(row.xray || 0), Math.round(row.ssh || 0), Math.round(row.zivpn || 0),
    );
    this.journalWrites += 1;
    if (this.journalWrites % 500 === 0) this.trimUsageEvents();
  }
  private journalWrites = 0;
  private trimUsageEvents(): void {
    try {
      this.db.prepare("DELETE FROM usage_events WHERE ts < ?")
        .run(Date.now() - USAGE_JOURNAL_MAX_AGE_MS);
    } catch { /* best effort */ }
  }
  readUsageEvents(opts: UsageEventQuery = {}): UsageEventRow[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.since != null) { where.push("ts >= ?"); args.push(opts.since); }
    if (opts.until != null) { where.push("ts <= ?"); args.push(opts.until); }
    if (opts.user) { where.push("username = ?"); args.push(opts.user); }
    if (opts.nodeId) { where.push("node_id = ?"); args.push(opts.nodeId); }
    const limit = Math.max(1, Math.min(opts.limit ?? 100_000, 1_000_000));
    const rows: any[] = this.db.prepare(
      `SELECT id, ts, node_id, username, account_id, down, up, xray, ssh, zivpn FROM usage_events`
      + (where.length ? ` WHERE ${where.join(" AND ")}` : "")
      + ` ORDER BY ts ASC LIMIT ${limit}`
    ).all(...args);
    return rows.map((r) => ({
      id: String(r.id), ts: Number(r.ts) || 0, nodeId: String(r.node_id),
      user: String(r.username), accountId: r.account_id ? String(r.account_id) : undefined,
      down: Number(r.down) || 0, up: Number(r.up) || 0,
      xray: Number(r.xray) || 0, ssh: Number(r.ssh) || 0, zivpn: Number(r.zivpn) || 0,
    }));
  }

  deleteUser(user: string): void {
    // A deleted account must leave nothing behind that could be inherited by
    // a new account created later with the same username.
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM user_totals WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM user_totals_by_proto WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM user_series WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM user_daily WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM fleet_ips WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM events WHERE username = ?").run(user);
      this.db.prepare("DELETE FROM usage_events WHERE username = ?").run(user);

    });
    tx();
  }
  deleteNode(nodeId: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM beats WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM user_totals WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM user_totals_by_proto WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM pins WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM user_sets WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM node_hourly WHERE node_id = ?").run(nodeId);
      this.db.prepare("DELETE FROM last_counters WHERE node_id = ?").run(nodeId);
    });
    tx();
  }
  getKv(key: string): unknown {
    const row = this.db.prepare("SELECT json FROM kv WHERE key = ?").get(key);
    if (!row) return null;
    try { return JSON.parse(String(row.json)); } catch { return null; }
  }
  setKv(key: string, value: unknown): void {
    if (value === null || value === undefined) {
      this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
      return;
    }
    this.db.prepare(
      "INSERT INTO kv (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json=excluded.json"
    ).run(key, JSON.stringify(value));
  }
  checkpoint(): void {
    try { this.db.pragma("wal_checkpoint(TRUNCATE)"); } catch { /* best effort */ }
  }
  close(): void {
    try { this.db.pragma("wal_checkpoint(TRUNCATE)"); } catch { /* best effort */ }
    try { this.db.close(); } catch { /* best effort */ }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// JsonFileDriver: durability with ZERO native dependencies.
//
// This is what actually keeps per-user usage alive across `systemctl restart
// autoscript-web`. Previously the panel only persisted when BOTH
// PANEL_DB_PATH was set AND better-sqlite3 was installed — neither is true on
// a stock install, so every restart silently reset every user's used bytes to
// zero. node:fs is always available on the self-hosted Node runtime, so this
// driver has no way to "not be installed".
//
// The whole fleet state is a few hundred KB at most (one row per node/user),
// so we hold it in memory and flush the full document atomically (tmp file +
// rename) on a short debounce. Heartbeats land every ~15s per node; the
// debounce collapses the dozen writes of one beat into a single fsync.

interface FileState {
  beats: Record<string, unknown>;
  userTotals: Record<string, Record<string, number>>;
  userTotalsByProto: Record<string, Record<string, ProtoBytes>>;
  archived: ArchivedUsage | null;
  pins: Record<string, PinRow>;
  userSets: Record<string, UserSetRow>;
  userSeries: Record<string, UserSeriesRow>;
  nodeHourly: Record<string, Record<string, NodeHourlyBucket>>;
  lastCounters: Record<string, CounterSnapRow>;
  retiredHourly: Record<string, NodeHourlyBucket>;
  fleetIps: Record<string, Record<string, FleetIpRow>>;
  events: NodeEventRow[];
  masterBaseline: MasterBaseline | null;
  /** Per-user daily usage log: username -> `YYYY-MM-DD` -> bytes. */
  userDaily: Record<string, Record<string, UserDailyRow>>;
  /** Append-only journal of every measured usage delta (see UsageEventRow). */
  usageEvents: UsageEventRow[];
  /** Bug 6 (browser-only node registry). Namespaced JSON blobs written by
   *  the admin panel via /api/panel/kv/:key — see routes/api/panel/kv.$key.ts.
   *  Phase-1 durability layer for the client node/scope stores; keeps the
   *  fleet visible across admins and browsers, and out of localStorage. */
  kv: Record<string, unknown>;
}

function emptyState(): FileState {
  return {
    beats: {}, userTotals: {}, userTotalsByProto: {}, archived: null,
    pins: {}, userSets: {}, userSeries: {}, nodeHourly: {}, lastCounters: {},
    retiredHourly: {}, fleetIps: {}, events: [], masterBaseline: null,
    userDaily: {},
    usageEvents: [],
    kv: {},
  };
}


// ─────────────────────────────────────────────────────────────────────────
// Cross-driver recovery.
//
// A stock VPS install sets BOTH `PANEL_DB_PATH` (sqlite) and
// `PANEL_STATE_PATH` (json). Which driver wins depends on whether
// `better-sqlite3` happens to resolve in the running build — and that can flip
// between restarts/upgrades. When it flipped, the panel started from the OTHER
// store, which was empty or stale, and every account's usage read 0 B.
//
// Fix: at boot we read EVERY store we can (sqlite + all json candidates),
// merge them (max bytes wins per user), and hand the merged document to
// whichever driver we end up writing through. No restart can lose the ledger
// again just because the driver changed.

/** Collects a hydration stream into a plain FileState document. */
function stateSink(target: FileState): HydrationSink {
  return {
    beat: (n, e) => { target.beats[n] = e; },
    userTotals: (n, l) => { target.userTotals[n] = l; },
    userTotalsByProto: (n, l) => { target.userTotalsByProto[n] = l; },
    archived: (a) => { target.archived = a; },
    pin: (n, e) => { target.pins[n] = e; },
    userSet: (n, e) => { target.userSets[n] = e; },
    userSeries: (u, s) => { target.userSeries[u] = s; },
    nodeHourly: (n, k, b) => { (target.nodeHourly[n] ??= {})[k] = b; },
    lastCounters: (n, s) => { target.lastCounters[n] = s; },
    retiredHourly: (r) => { target.retiredHourly[r.t] = r; },
    fleetIp: (u, ip, row) => { (target.fleetIps[u] ??= {})[ip] = row; },
    event: (e) => { target.events.push(e); },
    masterBaseline: (b) => { target.masterBaseline = b; },
    userDaily: (u, d, row) => { (target.userDaily[u] ??= {})[d] = row; },
  };
}

/** Open a sqlite file read-only through better-sqlite3 or node:sqlite. */
function openSqliteReadonly(path: string): any | null {
  try {
    const BS = req("better-sqlite3");
    return new BS(path, { readonly: true, fileMustExist: true });
  } catch { /* not installed / no file */ }
  try {
    const { DatabaseSync } = req("node:sqlite");
    const db = new DatabaseSync(path, { readOnly: true });
    return {
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        return { all: (...a: any[]) => st.all(...a), get: (...a: any[]) => st.get(...a) };
      },
      close: () => db.close(),
    };
  } catch { /* node < 22.5 or no file */ }
  return null;
}

/** Best-effort read of the panel tables inside a sqlite store. */
export function readSqliteState(path: string): FileState | null {
  const db = openSqliteReadonly(path);
  if (!db) return null;
  const out = emptyState();
  try {
    SqliteDriver.prototype.hydrate.call({ db } as any, stateSink(out));
  } catch { /* tables missing (fresh/foreign db) — partial read is fine */ }
  try {
    for (const row of db.prepare("SELECT key, json FROM kv").all()) {
      try { out.kv[String(row.key)] = JSON.parse(row.json); } catch { continue; }
    }
  } catch { }
  try {
    // The journal isn't part of hydrate() (it is read on demand), so pull it
    // explicitly or a sqlite → json handover would leave the history behind.
    out.usageEvents = SqliteDriver.prototype.readUsageEvents.call(
      { db } as any,
      { limit: USAGE_JOURNAL_CAP },
    );
  } catch { /* no usage_events table on an older store */ }

  try { db.close(); } catch { /* best effort */ }
  return out;
}

/** Merge two state documents. `a` wins on scalars; byte ledgers take the max
 *  so a stale store can never shrink a fresher one. */
function mergeStates(a: FileState, b: FileState): FileState {
  const out: FileState = { ...emptyState(), ...a };

  out.userTotals = { ...b.userTotals };
  for (const [n, ledger] of Object.entries(a.userTotals ?? {})) {
    const cur: Record<string, number> = { ...(out.userTotals[n] ?? {}) };
    for (const [u, v] of Object.entries(ledger)) cur[u] = Math.max(Number(cur[u]) || 0, Number(v) || 0);
    out.userTotals[n] = cur;
  }

  out.userTotalsByProto = { ...b.userTotalsByProto };
  for (const [n, ledger] of Object.entries(a.userTotalsByProto ?? {})) {
    const cur: Record<string, ProtoBytes> = { ...(out.userTotalsByProto[n] ?? {}) };
    for (const [u, v] of Object.entries(ledger)) {
      const p = cur[u] ?? { xray: 0, ssh: 0, zivpn: 0 };
      cur[u] = {
        xray: Math.max(p.xray || 0, v?.xray || 0),
        ssh: Math.max(p.ssh || 0, v?.ssh || 0),
        zivpn: Math.max(p.zivpn || 0, v?.zivpn || 0),
      };
    }
    out.userTotalsByProto[n] = cur;
  }

  out.beats = { ...b.beats, ...a.beats };
  out.pins = { ...b.pins, ...a.pins };
  out.userSets = { ...b.userSets, ...a.userSets };
  out.userSeries = { ...b.userSeries, ...a.userSeries };
  out.nodeHourly = { ...b.nodeHourly, ...a.nodeHourly };
  out.lastCounters = { ...b.lastCounters, ...a.lastCounters };
  out.retiredHourly = { ...b.retiredHourly, ...a.retiredHourly };
  out.fleetIps = { ...b.fleetIps, ...a.fleetIps };
  out.kv = { ...(b.kv ?? {}), ...(a.kv ?? {}) };
  out.events = (a.events?.length ? a.events : b.events) ?? [];
  // Journal rows are immutable and id-unique, so a union (not "richer wins")
  // is the only merge that cannot lose measured traffic.
  out.usageEvents = mergeUsageEvents(a.usageEvents, b.usageEvents);

  out.masterBaseline = a.masterBaseline ?? b.masterBaseline ?? null;

  const ad = a.archived, bd = b.archived;
  out.archived = (ad || bd)
    ? {
        total: Math.max(ad?.total ?? 0, bd?.total ?? 0),
        xray: Math.max(ad?.xray ?? 0, bd?.xray ?? 0),
        ssh: Math.max(ad?.ssh ?? 0, bd?.ssh ?? 0),
        zivpn: Math.max(ad?.zivpn ?? 0, bd?.zivpn ?? 0),
      }
    : null;

  out.userDaily = { ...(b.userDaily ?? {}) };
  for (const [u, days] of Object.entries(a.userDaily ?? {})) {
    out.userDaily[u] = { ...(out.userDaily[u] ?? {}), ...days };
  }
  return out;
}

/** Total measured bytes in a document — used to tell which store is richer. */
function ledgerBytes(s: FileState): number {
  let t = 0;
  for (const ledger of Object.values(s.userTotals ?? {})) {
    for (const v of Object.values(ledger)) t += Number(v) || 0;
  }
  return t;
}

/** Replay a recovered document into a live driver. */
function importInto(target: Driver, s: FileState): void {
  for (const [n, e] of Object.entries(s.beats)) target.saveBeat(n, e);
  for (const [n, l] of Object.entries(s.userTotals)) target.saveUserTotals(n, l);
  for (const [n, l] of Object.entries(s.userTotalsByProto)) target.saveUserTotalsByProto(n, l);
  if (s.archived) target.saveArchived(s.archived);
  for (const [n, e] of Object.entries(s.pins)) target.savePin(n, e);
  for (const [n, e] of Object.entries(s.userSets)) target.saveUserSet(n, e);
  for (const [u, ser] of Object.entries(s.userSeries)) target.saveUserSeries(u, ser);
  for (const [u, days] of Object.entries(s.userDaily ?? {})) {
    for (const [d, row] of Object.entries(days)) target.saveUserDaily(u, d, row);
  }
  // Carry the journal across a driver switch too, otherwise a json → sqlite
  // flip would silently drop the audit history behind the totals.
  for (const row of s.usageEvents ?? []) target.appendUsageEvent(row);
  for (const [k, v] of Object.entries(s.kv ?? {})) target.setKv?.(k, v);
  if (s.masterBaseline) target.saveMasterBaseline(s.masterBaseline);
}



class JsonFileDriver implements Driver {
  readonly name = "jsonfile";
  private fs: typeof import("node:fs");
  private path: string;
  private state: FileState = emptyState();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  /** Read a state document off disk without needing write access. Returns
   *  null when the file is missing or unreadable. */
  static tryRead(path: string): FileState | null {
    try {
      const fs = req("node:fs") as typeof import("node:fs");
      if (!fs.existsSync(path)) return null;
      const parsed = JSON.parse(fs.readFileSync(path, "utf8")) as Partial<FileState>;
      return { ...emptyState(), ...parsed };
    } catch {
      return null;
    }
  }

  constructor(path: string, seed?: FileState | null) {
    this.fs = req("node:fs");
    this.path = path;
    const dir = path.replace(/\/[^/]*$/, "") || ".";
    this.fs.mkdirSync(dir, { recursive: true });
    const existing = JsonFileDriver.tryRead(path);
    if (existing) {
      // Merge instead of "existing wins": the installer writes a kv-only
      // panel-state.json, and a sqlite-backed run keeps its ledger elsewhere.
      // Taking only `existing` there is exactly how a restart showed 0 B for
      // every account.
      this.state = seed ? mergeStates(existing, seed) : existing;
    } else if (this.fs.existsSync(path)) {
      // Corrupt/truncated file: keep a copy for forensics, start clean.
      try { this.fs.renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      console.warn("[panel-store] state file unreadable; starting fresh.");
      if (seed) this.state = seed;
    } else if (seed) {
      // Adopted from a location we could read but not write (e.g. /etc under
      // systemd ProtectSystem=full) — carry the usage ledger over instead of
      // restarting every account at zero.
      this.state = seed;
    }

    // Prove writability by actually writing. accessSync() is not enough: a
    // read-only bind mount can still report the permission bits as writable,
    // which is exactly how usage was being lost on every panel restart.
    const probe = `${path}.probe-${process.pid}`;
    try {
      this.fs.writeFileSync(probe, "ok", "utf8");
    } finally {
      try { this.fs.unlinkSync(probe); } catch { /* best effort */ }
    }
    // Persist immediately so the target file exists from boot on.
    this.dirty = true;
    this.flushSync();
  }

  /** Rolling cost of the last full serialise+write, in ms. Drives the flush
   *  debounce so a big fleet doesn't spend most of its CPU re-stringifying the
   *  whole document at a fixed 500ms cadence (the "panel gets slower the longer
   *  it runs" symptom). */
  private lastWriteMs = 0;
  /** True while an async flush is in flight — prevents overlapping writers
   *  racing on the same tmp file. */
  private writing = false;

  /**
   * Serialise the document WITHOUT monopolising the event loop.
   *
   * `JSON.stringify(wholeDocument)` on a fleet with 50k journal rows is tens of
   * milliseconds to seconds of uninterruptible CPU — while it runs, every other
   * in-flight HTTP request stalls. So we stringify top-level sections one at a
   * time and yield to the loop (setImmediate) between them.
   */
  private async serializeYielding(): Promise<string> {
    const entries = Object.entries(this.state as unknown as Record<string, unknown>);
    const parts: string[] = [];
    for (const [k, v] of entries) {
      parts.push(`${JSON.stringify(k)}:${JSON.stringify(v)}`);
      await new Promise<void>((r) => setImmediate(r));
    }
    return `{${parts.join(",")}}`;
  }

  /** Debounced, non-blocking flush. Never uses *Sync fs calls. */
  private flush(): void {
    this.timer = null;
    if (!this.dirty || this.writing) return;
    this.dirty = false;
    this.writing = true;
    const tmp = `${this.path}.tmp`;
    const t0 = Date.now();
    void (async () => {
      try {
        const json = await this.serializeYielding();
        const fsp = (this.fs as unknown as { promises: typeof import("node:fs/promises") }).promises;
        await fsp.writeFile(tmp, json, "utf8");
        await fsp.rename(tmp, this.path);
        const ms = Date.now() - t0;
        if (ms > 500) {
          console.warn(
            `[panel-store] slow jsonfile flush: ${ms}ms for ~${Math.round(json.length / 1024)} KiB document`,
          );
        }
      } catch (e) {
        console.warn(`[panel-store] state flush failed: ${(e as Error).message}`);
        this.dirty = true;
      } finally {
        this.lastWriteMs = Date.now() - t0;
        this.writing = false;
        // Anything touched while we were writing gets its own window.
        if (this.dirty && !this.timer) this.touch();
      }
    })();
  }

  /** Blocking flush — only for boot and shutdown/checkpoint paths, where
   *  losing the document matters more than a momentary stall. */
  private flushSync(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.dirty) return;
    this.dirty = false;
    const tmp = `${this.path}.tmp`;
    try {
      this.fs.writeFileSync(tmp, JSON.stringify(this.state), "utf8");
      this.fs.renameSync(tmp, this.path);
    } catch (e) {
      console.warn(`[panel-store] state flush failed: ${(e as Error).message}`);
    }
  }

  private touch(): void {
    this.dirty = true;
    if (this.timer) return;
    // Cap raised from 5s to 30s: a large document is expensive to rewrite in
    // full, so it must be rewritten far less often.
    const delay = Math.min(30_000, Math.max(500, this.lastWriteMs * 10));
    this.timer = setTimeout(() => this.flush(), delay);
    (this.timer as any).unref?.();
  }


  hydrate(sink: HydrationSink): void {
    const s = this.state;
    for (const [n, e] of Object.entries(s.beats)) sink.beat(n, e);
    for (const [n, l] of Object.entries(s.userTotals)) sink.userTotals(n, l);
    for (const [n, l] of Object.entries(s.userTotalsByProto)) sink.userTotalsByProto(n, l);
    if (s.archived) sink.archived(s.archived);
    for (const [n, e] of Object.entries(s.pins)) sink.pin(n, e);
    for (const [n, e] of Object.entries(s.userSets)) sink.userSet(n, e);
    for (const [u, ser] of Object.entries(s.userSeries)) sink.userSeries(u, ser);
    for (const [n, buckets] of Object.entries(s.nodeHourly)) {
      for (const [k, b] of Object.entries(buckets)) sink.nodeHourly(n, k, b);
    }
    for (const [n, snap] of Object.entries(s.lastCounters)) sink.lastCounters(n, snap);
    for (const b of Object.values(s.retiredHourly)) sink.retiredHourly(b);
    for (const [u, ips] of Object.entries(s.fleetIps)) {
      for (const [ip, row] of Object.entries(ips)) sink.fleetIp(u, ip, row);
    }
    for (const e of s.events.slice(-300)) sink.event(e);
    if (s.masterBaseline) sink.masterBaseline(s.masterBaseline);
    for (const [u, days] of Object.entries(s.userDaily ?? {})) {
      for (const [d, row] of Object.entries(days)) sink.userDaily(u, d, row);
    }
  }

  saveBeat(nodeId: string, entry: unknown): void { this.state.beats[nodeId] = entry; this.touch(); }
  saveUserTotals(nodeId: string, ledger: Record<string, number>): void { this.state.userTotals[nodeId] = { ...ledger }; this.touch(); }
  saveUserTotalsByProto(nodeId: string, ledger: Record<string, ProtoBytes>): void { this.state.userTotalsByProto[nodeId] = { ...ledger }; this.touch(); }
  saveArchived(a: ArchivedUsage): void { this.state.archived = { ...a }; this.touch(); }
  savePin(nodeId: string, e: PinRow): void { this.state.pins[nodeId] = e; this.touch(); }
  deletePin(nodeId: string): void { delete this.state.pins[nodeId]; this.touch(); }
  readPin(nodeId: string): PinRow | null { return this.state.pins[nodeId] ?? null; }
  saveUserSet(nodeId: string, e: UserSetRow): void { this.state.userSets[nodeId] = e; this.touch(); }
  /** Cross-process read: another panel process may have written a newer set to
   *  the same document after we booted, so consult the file, not just memory. */
  readUserSet(nodeId: string): UserSetRow | null {
    const mine = this.state.userSets[nodeId] ?? null;
    let theirs: UserSetRow | null = null;
    try {
      theirs = JsonFileDriver.tryRead(this.path)?.userSets?.[nodeId] ?? null;
    } catch { /* unreadable — memory stands */ }
    if (!theirs) return mine;
    if (!mine) return theirs;
    return (Number(theirs.at) || 0) > (Number(mine.at) || 0) ? theirs : mine;
  }
  saveUserSeries(user: string, s: UserSeriesRow): void { this.state.userSeries[user] = s; this.touch(); }
  saveNodeHourly(nodeId: string, key: string, bucket: NodeHourlyBucket): void {
    (this.state.nodeHourly[nodeId] ??= {})[key] = bucket;
    this.touch();
  }
  deleteNodeHourly(nodeId: string): void { delete this.state.nodeHourly[nodeId]; this.touch(); }
  saveLastCounters(nodeId: string, snap: CounterSnapRow): void { this.state.lastCounters[nodeId] = snap; this.touch(); }
  addRetiredHourly(row: NodeHourlyBucket): void {
    const prev = this.state.retiredHourly[row.t];
    this.state.retiredHourly[row.t] = prev
      ? {
          t: row.t,
          rxBytes: (prev.rxBytes || 0) + (row.rxBytes || 0),
          txBytes: (prev.txBytes || 0) + (row.txBytes || 0),
          xrayRxBytes: (prev.xrayRxBytes || 0) + (row.xrayRxBytes || 0),
          xrayTxBytes: (prev.xrayTxBytes || 0) + (row.xrayTxBytes || 0),
          sshRxBytes: (prev.sshRxBytes || 0) + (row.sshRxBytes || 0),
          sshTxBytes: (prev.sshTxBytes || 0) + (row.sshTxBytes || 0),
          zivpnRxBytes: (prev.zivpnRxBytes || 0) + (row.zivpnRxBytes || 0),
          zivpnTxBytes: (prev.zivpnTxBytes || 0) + (row.zivpnTxBytes || 0),
        }
      : row;
    this.touch();
  }
  saveFleetIp(user: string, ip: string, row: FleetIpRow): void {
    (this.state.fleetIps[user] ??= {})[ip] = row;
    this.touch();
  }
  deleteFleetIp(user: string, ip: string): void {
    const t = this.state.fleetIps[user];
    if (t) { delete t[ip]; if (!Object.keys(t).length) delete this.state.fleetIps[user]; }
    this.touch();
  }
  pushEvent(evt: NodeEventRow): void {
    this.state.events.push(evt);
    if (this.state.events.length > 300) this.state.events = this.state.events.slice(-300);
    this.touch();
  }
  saveMasterBaseline(b: MasterBaseline): void { this.state.masterBaseline = b; this.touch(); }
  saveUserDaily(user: string, day: string, row: UserDailyRow): void {
    ((this.state.userDaily ??= {})[user] ??= {})[day] = { down: Math.round(row.down || 0), up: Math.round(row.up || 0) };
    this.touch();
  }
  /** Recent journal ids, for O(1) de-dup instead of scanning the tail array on
   *  every single credited delta. Bounded, so it can't grow with uptime. */
  private recentEventIds: Set<string> | null = null;

  appendUsageEvent(row: UsageEventRow): void {
    const j = (this.state.usageEvents ??= []);
    // Same de-dup guarantee as the sqlite PRIMARY KEY: a replayed heartbeat
    // must never bill the same bytes twice. Only the recent tail can collide
    // (ids embed the beat timestamp), so a bounded id set is enough.
    if (!this.recentEventIds) {
      this.recentEventIds = new Set(j.slice(-4000).map((r) => r.id));
    }
    if (this.recentEventIds.has(row.id)) return;
    j.push(row);
    this.recentEventIds.add(row.id);
    if (this.recentEventIds.size > 8000) {
      this.recentEventIds = new Set(j.slice(-4000).map((r) => r.id));
    }
    if (j.length > USAGE_JOURNAL_CAP) this.state.usageEvents = j.slice(-USAGE_JOURNAL_CAP);
    this.touch();
  }

  readUsageEvents(opts: UsageEventQuery = {}): UsageEventRow[] {
    return filterUsageEvents(this.state.usageEvents ?? [], opts);
  }
  deleteUser(user: string): void {
    delete this.state.userSeries[user];
    delete this.state.fleetIps[user];
    if (this.state.userDaily) delete this.state.userDaily[user];
    for (const ledger of Object.values(this.state.userTotals)) delete ledger[user];
    for (const ledger of Object.values(this.state.userTotalsByProto)) delete ledger[user];
    this.state.events = this.state.events.filter((e) => e.user !== user);
    if (this.state.usageEvents) this.state.usageEvents = this.state.usageEvents.filter((e) => e.user !== user);
    this.recentEventIds = null; // rebuilt lazily from the pruned journal
    this.touch();
  }

  deleteNode(nodeId: string): void {
    delete this.state.beats[nodeId];
    delete this.state.userTotals[nodeId];
    delete this.state.userTotalsByProto[nodeId];
    delete this.state.pins[nodeId];
    delete this.state.userSets[nodeId];
    delete this.state.nodeHourly[nodeId];
    delete this.state.lastCounters[nodeId];
    this.touch();
  }
  // Periodic checkpoint uses the non-blocking path; only shutdown blocks.
  checkpoint(): void { if (this.timer) { clearTimeout(this.timer); this.timer = null; } this.dirty = true; this.flush(); }
  close(): void { this.dirty = true; this.flushSync(); }


  // Bug 6 KV surface. Namespaced JSON blobs written by the admin panel;
  // kept alongside the rest of the durable state file so a browser wipe
  // never nukes the fleet registry.
  getKv(key: string): unknown {
    return this.state.kv ? this.state.kv[key] : undefined;
  }
  setKv(key: string, value: unknown): void {
    if (!this.state.kv) this.state.kv = {};
    if (value === null || value === undefined) delete this.state.kv[key];
    else this.state.kv[key] = value;
    this.touch();
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Driver selection. Runs once per process.

/** Candidate locations for the dependency-free state file, best first.
 *  More than one is tried because the panel unit can be sandboxed (systemd
 *  ProtectSystem) in a way that makes /etc read-only at runtime. */
function statePathCandidates(): string[] {
  const out: string[] = [];
  const push = (p?: string | null) => { if (p && !out.includes(p)) out.push(p); };
  push(process.env.PANEL_STATE_PATH);
  const db = process.env.PANEL_DB_PATH;
  if (db) push(`${db}.json`);
  push("/etc/autoscript/panel-state.json");
  push("/var/lib/autoscript/panel-state.json");
  return out;
}

/** Where the sqlite store lives.
 *
 *  `PANEL_DB_PATH` still wins, but when it is unset we now DEFAULT to sqlite
 *  next to the JSON state file instead of silently choosing the JSON driver.
 *  Sqlite writes one small row per change; the JSON driver re-serialises the
 *  entire fleet document on every flush, so its cost grows with history —
 *  that growth is exactly what made a long-running panel slower than a fresh
 *  one. `openSqliteWritable()` needs no native module, so this default is
 *  safe on a stock install; if sqlite can't open at all we still fall back to
 *  the JSON driver below. */
function sqlitePath(): string | null {
  const env = process.env.PANEL_DB_PATH;
  if (env) return env;
  try {
    const fs = req("node:fs");
    for (const dir of ["/var/lib/autoscript", "/etc/autoscript"]) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return `${dir}/panel.db`;
      } catch { /* not writable here — try the next one */ }
    }
  } catch { /* no fs (Workers/preview) */ }
  return null;
}

/** Every readable store, merged into one document (max bytes per user). */
function collectSeed(skipSqlite = false): FileState | null {
  let seed: FileState | null = null;
  const add = (s: FileState | null) => { if (s) seed = seed ? mergeStates(seed, s) : s; };
  const db = sqlitePath();
  if (db && !skipSqlite) add(readSqliteState(db));
  for (const candidate of statePathCandidates()) add(JsonFileDriver.tryRead(candidate));
  return seed;
}

function pickDriver(): Driver {
  // Phase 1 — Postgres first when configured. The driver keeps synchronous
  // read mirrors and a write-behind buffer, so the Driver contract (and every
  // caller) is unchanged. If `pg` is missing or the DSN is unreachable we
  // fall through to exactly the previous sqlite → file chain rather than
  // failing the boot: a database outage must not take the panel down.
  if (postgresEnabled()) {
    try {
      const driver = new PostgresDriver(postgresUrl()) as unknown as Driver;
      console.log("[panel-store] using the postgres driver.");
      return driver;
    } catch (e) {
      console.warn(
        `[panel-store] postgres driver unavailable (${(e as Error).message}); falling back to the local store.`,
      );
    }
  }
  const path = sqlitePath();
  if (path) {

    try {
      const own = readSqliteState(path) ?? emptyState();
      const driver = new SqliteDriver(path);
      // If a JSON store holds usage this sqlite file is missing (driver flipped
      // between restarts, or an installer rewrote panel-state.json), pull it in
      // before serving a single request.
      const other = collectSeed(true);
      if (other) {
        const merged = mergeStates(own, other);
        if (ledgerBytes(merged) > ledgerBytes(own)
            || Object.keys(merged.kv ?? {}).length > Object.keys(own.kv ?? {}).length) {
          importInto(driver, merged);
          console.warn("[panel-store] recovered fleet state from the JSON store into sqlite.");
        }
      }
      return driver;
    } catch (e) {
      // better-sqlite3 not installed, or path unwritable. Fall through to the
      // JSON file driver — NOT to memory, which loses all usage on restart.
      console.warn(`[panel-store] sqlite driver unavailable (${(e as Error).message}); trying file driver.`);
    }
  }
  // Carry whatever we can READ from ANY store (sqlite included) into whichever
  // candidate turns out to be WRITABLE, so neither a sandboxed /etc nor a
  // missing better-sqlite3 means "every account's usage restarts at zero".
  const seed: FileState | null = collectSeed();
  const failures: string[] = [];
  for (const candidate of statePathCandidates()) {
    try {
      const driver = new JsonFileDriver(candidate, seed);
      if (failures.length) {
        console.warn(`[panel-store] using ${candidate} for fleet state (unwritable: ${failures.join(", ")}).`);
      }
      return driver;
    } catch (e) {
      failures.push(`${candidate} (${(e as Error).message})`);
    }
  }
  if (failures.length) {
    console.error(
      `[panel-store] NO WRITABLE STATE PATH — per-user usage will reset on every restart. Tried: ${failures.join(", ")}`,
    );
  }
  return new MemoryDriver();
}


// Single per-process instance. globalThis pin survives Vite HMR.
const g = globalThis as unknown as { __panelStoreDriver?: Driver; __panelStoreExitHook?: boolean };
if (!g.__panelStoreDriver) {
  g.__panelStoreDriver = pickDriver();
  const n = g.__panelStoreDriver.name;
  const prod = process.env.NODE_ENV === "production";
  // One unambiguous boot line stating which driver is live, so a slow panel can
  // be diagnosed from the journal alone.
  console.log(
    `[panel-store] driver=${n} path=${process.env.PANEL_DB_PATH || sqlitePath() || "n/a"} env=${prod ? "production" : "dev"}`,
  );
  if (n !== "sqlite") {
    const msg =
      `[panel-store] driver "${n}" rewrites the ENTIRE state document on every flush — it will time out at ` +
      "100 nodes / 1000 users. Set PANEL_DB_PATH to a writable sqlite path and install better-sqlite3 " +
      "(or run Node ≥ 22.5 for node:sqlite).";
    if (prod && process.env.PANEL_ALLOW_SLOW_STORE !== "1") {
      console.error(msg);
      throw new Error(`${msg} Set PANEL_ALLOW_SLOW_STORE=1 to boot anyway.`);
    }
    console.warn(`⚠️ ${msg}`);
  }
  startTimingReporter();
}
const driver = g.__panelStoreDriver;


/** True once the panel received SIGTERM/SIGINT and is saving before exit.
 *  Usage reports and browser saves answer 503 from then on: nodes report
 *  cumulative counters and browsers keep unsent saves queued, so both simply
 *  deliver again to the restarted panel and not a byte is dropped. */
export function panelShuttingDown(): boolean {
  return !!(globalThis as any).__panelShuttingDown;
}

// Flush pending writes when systemd stops the panel, so a restart never loses
// the last debounce window of usage.
if (!g.__panelStoreExitHook && typeof process !== "undefined" && typeof process.on === "function") {
  g.__panelStoreExitHook = true;
  const shutdown = () => {
    // Save whatever accrued since the last checkpoint BEFORE we die, so a
    // restart/upgrade never drops a single megabyte of measured usage.
    try { driver.checkpoint(); } catch { /* best effort */ }
    try { driver.close(); } catch { /* best effort */ }
  };
  // Periodic 30 s checkpoint: even a hard kill -9 can only lose <30 s.
  const ticker = setInterval(() => { try { driver.checkpoint(); } catch { /* */ } }, 30_000);
  (ticker as any).unref?.();
  // Async drivers (PostgreSQL) must finish their commit before exit; the
  // sync drivers have already written everything inside shutdown().
  let exiting = false;
  const stop = () => {
    if (exiting) return;
    exiting = true;
    (globalThis as any).__panelShuttingDown = true;
    const d = driver as Driver;
    if (typeof d.drain === "function") {
      const hard = setTimeout(() => process.exit(0), 9_000);
      (hard as any).unref?.();
      void d.drain().catch(() => undefined).finally(() => process.exit(0));
      return;
    }
    shutdown();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.on("beforeExit", shutdown);
}

// ─────────────────────────────────────────────────────────────────────────
// Public API. Every mutation site in the heartbeat/handshake routes calls
// exactly one of these — they NEVER hit the driver directly.

export const persist = {
  driverName: driver.name,

  /** Warm the in-memory Maps that route handlers read from. Call at the top
   *  of node-heartbeat.ts's module scope. Safe to call more than once; the
   *  sink is expected to be idempotent (setBeat replaces, addRetiredHourly
   *  is folded per hour, etc.). */
  hydrate(sink: HydrationSink): void {
    let counted = 0;
    const wrap: HydrationSink = {
      beat: (n, e) => { counted++; sink.beat(n, e); },
      userTotals: (n, l) => { counted++; sink.userTotals(n, l); },
      userTotalsByProto: (n, l) => { counted++; sink.userTotalsByProto(n, l); },
      archived: (a) => { counted++; sink.archived(a); },
      pin: (n, e) => { counted++; sink.pin(n, e); },
      userSet: (n, e) => { counted++; sink.userSet(n, e); },
      userSeries: (u, s) => { counted++; sink.userSeries(u, s); },
      nodeHourly: (n, k, b) => { counted++; sink.nodeHourly(n, k, b); },
      lastCounters: (n, s) => { counted++; sink.lastCounters(n, s); },
      retiredHourly: (r) => { counted++; sink.retiredHourly(r); },
      fleetIp: (u, i, r) => { counted++; sink.fleetIp(u, i, r); },
      event: (e) => { counted++; sink.event(e); },
      masterBaseline: (b) => { counted++; sink.masterBaseline(b); },
      userDaily: (u, d, r) => { counted++; sink.userDaily(u, d, r); },
    };
    try { driver.hydrate(wrap); } catch (e) { console.warn(`[panel-store] hydrate failed: ${(e as Error).message}`); }
    if (counted === 0) {
      console.info(`[panel-store] driver=${driver.name} started with empty state (fresh boot or new DB).`);
    } else {
      console.info(`[panel-store] driver=${driver.name} hydrated ${counted} rows.`);
    }
  },

  saveBeat: (nodeId: string, entry: unknown) => { try { driver.saveBeat(nodeId, entry); } catch { /* swallow — memory is still authoritative */ } },
  saveUserTotals: (nodeId: string, ledger: Record<string, number>) => { try { driver.saveUserTotals(nodeId, ledger); } catch { /* */ } },
  saveUserTotalsByProto: (nodeId: string, ledger: Record<string, ProtoBytes>) => { try { driver.saveUserTotalsByProto(nodeId, ledger); } catch { /* */ } },
  saveArchived: (a: ArchivedUsage) => { try { driver.saveArchived(a); } catch { /* */ } },
  savePin: (nodeId: string, e: PinRow) => { try { driver.savePin(nodeId, e); } catch { /* */ } },
  deletePin: (nodeId: string) => { try { driver.deletePin(nodeId); } catch { /* */ } },
  readPin(nodeId: string): PinRow | null {
    try { return driver.readPin ? driver.readPin(nodeId) : null; } catch { return null; }
  },
  async readPinAsync(nodeId: string): Promise<PinRow | null> {
    try {
      if (driver.readPinAsync) return await driver.readPinAsync(nodeId);
      return driver.readPin ? driver.readPin(nodeId) : null;
    } catch { return null; }
  },
  saveUserSet: (nodeId: string, e: UserSetRow) => { try { driver.saveUserSet(nodeId, e); } catch { /* */ } },
  readUserSet(nodeId: string): UserSetRow | null {
    try { return driver.readUserSet ? driver.readUserSet(nodeId) : null; } catch { return null; }
  },
  saveUserSeries: (user: string, s: UserSeriesRow) => { try { driver.saveUserSeries(user, s); } catch { /* */ } },
  saveNodeHourly: (nodeId: string, key: string, bucket: NodeHourlyBucket) => { try { driver.saveNodeHourly(nodeId, key, bucket); } catch { /* */ } },
  saveLastCounters: (nodeId: string, snap: CounterSnapRow) => { try { driver.saveLastCounters(nodeId, snap); } catch { /* */ } },
  addRetiredHourly: (row: NodeHourlyBucket) => { try { driver.addRetiredHourly(row); } catch { /* */ } },
  saveFleetIp: (user: string, ip: string, row: FleetIpRow) => { try { driver.saveFleetIp(user, ip, row); } catch { /* */ } },
  /** Bulk variant of saveFleetIp. Uses the driver's batch path when it has
   *  one, otherwise degrades to the per-row loop. */
  saveFleetIps: (rows: Array<{ user: string; ip: string; row: FleetIpRow }>) => {
    if (!rows.length) return;
    try {
      if (driver.saveFleetIps) driver.saveFleetIps(rows);
      else for (const r of rows) driver.saveFleetIp(r.user, r.ip, r.row);
    } catch { /* */ }
  },
  deleteFleetIp: (user: string, ip: string) => { try { driver.deleteFleetIp(user, ip); } catch { /* */ } },
  pushEvent: (e: NodeEventRow) => { try { driver.pushEvent(e); } catch { /* */ } },
  saveMasterBaseline: (b: MasterBaseline) => { try { driver.saveMasterBaseline(b); } catch { /* */ } },
  saveUserDaily: (user: string, day: string, row: UserDailyRow) => { try { driver.saveUserDaily(user, day, row); } catch { /* */ } },
  /** Append one measured usage delta to the durable journal (see
   *  UsageEventRow). Never throws: accounting must survive a full disk. */
  appendUsageEvent: (row: UsageEventRow) => { try { driver.appendUsageEvent(row); } catch { /* */ } },
  deleteNode: (nodeId: string) => { try { driver.deleteNode(nodeId); } catch { /* */ } },
  deleteUser: (user: string) => { try { driver.deleteUser(user); } catch { /* */ } },
  /** Flush buffered state to disk immediately. */
  checkpoint: () => { try { driver.checkpoint(); } catch { /* */ } },
} as const;

/** Read back the durable usage journal — the migration/audit surface.
 *  Rows are returned oldest-first. */
export function readUsageEvents(
  opts: { since?: number; until?: number; user?: string; nodeId?: string; limit?: number } = {},
): UsageEventRow[] {
  try { return driver.readUsageEvents(opts); } catch { return []; }
}


// ─────────────────────────────────────────────────────────────────────────
// Bug 6 KV surface. The admin panel writes namespaced JSON blobs here
// (nodes.v1, accountScopes.v1, …) via /api/panel/kv/:key. The value is
// mirrored on the JSON-file/SQLite driver alongside every other durable
// bit of state, so a browser wipe / new admin / restart never loses the
// fleet.
//
// Reads are synchronous because the route handler already runs on the
// same process as the driver — no network round-trip.

interface KvBearing { getKv?: (key: string) => unknown; setKv?: (key: string, value: unknown) => void }

// In-process KV cache.
//
// Every read used to go straight to the driver (a sqlite statement, or a
// full-document JSON read). With 10 admin tabs polling /api/panel/state and
// the KV endpoint every few seconds that dominated the request time. The cache
// is invalidated immediately on a local write, AND entries expire after a
// short TTL: web and worker are separate processes, so a write committed by
// one of them must become visible to the other. Without the TTL a process that
// cached a miss (e.g. accountScopes.v1 before the admin saved it) would answer
// with that stale value forever.
const KV_CACHE_TTL_MS = 3_000;
const kvCache = ((globalThis as any).__panelKvCacheV2 ??= {
  values: new Map<string, { value: unknown; at: number }>(),
  rev: 0,
}) as { values: Map<string, { value: unknown; at: number }>; rev: number };

/** Monotonic revision, bumped only when a KV value actually changes. */
export function kvRev(): number {
  return kvCache.rev;
}

function kvCachePeek(key: string): { value: unknown } | undefined {
  const hit = kvCache.values.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > KV_CACHE_TTL_MS) {
    kvCache.values.delete(key);
    return undefined;
  }
  return hit;
}

function kvCacheSet(key: string, value: unknown): void {
  kvCache.values.set(key, { value: value ?? null, at: Date.now() });
}

export function kvGet(key: string): unknown {
  const hit = kvCachePeek(key);
  if (hit) return hit.value ?? null;
  const t0 = Date.now();
  const d = driver as unknown as KvBearing;
  const value = typeof d.getKv === "function" ? d.getKv(key) : null;
  recordTiming("kvGet", Date.now() - t0);
  kvCacheSet(key, value ?? null);
  return value ?? null;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try { return JSON.stringify(a ?? null) === JSON.stringify(b ?? null); } catch { return false; }
}

/**
 * Persist a KV value. Retention caps are enforced HERE so an old or hostile
 * client cannot grow the durable store without bound, and the write is skipped
 * entirely when the (trimmed) value is byte-identical to what we already hold —
 * which is what stops the 8 s mirror poll from rewriting the whole document.
 *
 * Returns true when something actually changed.
 */
export function kvPut(key: string, value: unknown): boolean {
  const bare = key.startsWith("panel:kv:") ? key.slice("panel:kv:".length) : key;
  if (isNotDurableKey(bare)) return false;
  const next = trimMirrorValue(bare, value);
  // Real content comparison, not "did a write happen". When the key is not in
  // the read cache yet (first touch after boot), read it back from the driver
  // first so a no-op write is never persisted or broadcast.
  let current: unknown;
  const hit = kvCachePeek(key);
  if (hit) {
    current = hit.value;
  } else {
    const d0 = driver as unknown as KvBearing;
    current = typeof d0.getKv === "function" ? (d0.getKv(key) ?? null) : undefined;
    if (current !== undefined) kvCacheSet(key, current ?? null);
  }
  if (current !== undefined && sameValue(current, next)) return false;

  const t0 = Date.now();
  const d = driver as unknown as KvBearing;
  if (typeof d.setKv === "function") d.setKv(key, next);
  recordTiming("kvPut", Date.now() - t0);
  kvCacheSet(key, next ?? null);
  kvCache.rev++;
  return true;
}

// Expose the underlying driver only for tests; do not use in app code.
export const __testOnly = { driver, MemoryDriver, SqliteDriver, JsonFileDriver };


/**
 * Merge a per-entry patch into a map-valued KV key. Writes are queued and run
 * one at a time, each reading the DURABLE value (never the read cache), so two
 * admins assigning accounts at the same moment both land: neither save can
 * replace or drop the other's entries.
 */
let __kvMergeChain: Promise<unknown> = Promise.resolve();
export function kvMergeEntries(
  key: string,
  patch: Record<string, unknown>,
  remove: string[] = [],
  mergeEntry: (previous: unknown, next: unknown) => unknown = (_, next) => next,
): Promise<Record<string, unknown>> {
  const run = () => {
    const d = driver as unknown as KvBearing;
    const raw = typeof d.getKv === "function" ? d.getKv(key) : kvGet(key);
    const base: Record<string, unknown> =
      raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    for (const k of remove) delete base[k];
    for (const [k, v] of Object.entries(patch ?? {})) {
      if (v === null || v === undefined) delete base[k];
      else base[k] = mergeEntry(base[k], v);
    }
    kvPut(key, base);
    return base;
  };
  const next = __kvMergeChain.then(run, run);
  __kvMergeChain = next.catch(() => undefined);
  return next;
}
