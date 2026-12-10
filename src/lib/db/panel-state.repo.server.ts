// PROMPT.md §10 — relational backing for every panel store.
//
// Replaces `panel:mirror:v1`: one table per domain, one row per entity, a
// per-key revision so a poll transfers only what actually changed, and never
// a whole-domain JSON document.
//
// When Postgres is not configured (dev, preview builds) the same per-key
// contract is served from the legacy KV store — per key, still not one blob —
// so the panel keeps working instead of hard-failing.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { query, relationalDbAvailable, tx } from "@/lib/db/pool.server";
import { loadRepoModule } from "@/lib/optional-module.server";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { isNotDurableKey, trimMirrorParsed } from "@/lib/panel-retention";
import { recordTiming } from "@/lib/panel-timing.server";
import { fenceWrite, HISTORY_KEEP, keepsHistory, shouldArchive } from "@/lib/panel-state-fence";

/** Hand the event loop back so one big mirror PUT cannot stall every other
 *  in-flight request (same reason JsonFileDriver.serializeYielding exists). */
const yieldToLoop = () =>
  new Promise<void>((r) => (typeof setImmediate === "function" ? setImmediate(r) : setTimeout(r, 0)));

export interface PanelRegistry {
  PANEL_DOMAINS: Array<{ key: string; domain: string }>;
  NOT_MIRRORED: Set<string>;
  GENERIC_TABLE: string;
  domainFor(key: string): any;
  tableFor(key: string): string;
  isGeneric(key: string): boolean;
  valueToRows(key: string, value: unknown): { container: string; rows: any[] };
  rowsToValue(key: string, container: string, rows: any[]): unknown;
  panelDomainsDdl(): string;
}

let registryPromise: Promise<PanelRegistry | null> | null = null;

export function registry(): Promise<PanelRegistry | null> {
  registryPromise ??= loadRepoModule<PanelRegistry>("scripts/panel-domains.mjs").catch(() => null);
  return registryPromise;
}

const REVS_KV = "panel:domain:revs";
const kvKeyFor = (key: string) => `panel:domain:${key}`;

function readKvRevs(): Record<string, number> {
  const raw = kvGet(REVS_KV);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, number>) : {};
}

/** Per-key revisions. The poll fetches this (a few hundred bytes) and then
 *  asks only for the keys whose revision moved. */
export async function listRevs(): Promise<Record<string, number>> {
  if (!relationalDbAvailable()) return readKvRevs();
  const rows = await query<{ storage_key: string; rev: string }>(
    "SELECT storage_key, rev FROM rel_panel_state_rev",
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.storage_key] = Number(r.rev) || 0;
  return out;
}

/** Load the JSON text for the requested keys (all known keys when omitted). */
export async function loadEntries(keys?: string[]): Promise<Record<string, string>> {
  const reg = await registry();
  const out: Record<string, string> = {};

  if (!relationalDbAvailable()) {
    const wanted = keys?.length ? keys : Object.keys(readKvRevs());
    for (const key of wanted) {
      const v = kvGet(kvKeyFor(key));
      if (v === null || v === undefined) continue;
      out[key] = JSON.stringify(v);
    }
    return out;
  }

  const meta = await query<{ storage_key: string; container: string }>(
    keys?.length
      ? "SELECT storage_key, container FROM rel_panel_state_rev WHERE storage_key = ANY($1)"
      : "SELECT storage_key, container FROM rel_panel_state_rev",
    keys?.length ? [keys] : [],
  );
  if (!reg) return out;

  // One query per domain table, issued CONCURRENTLY: a cold hydrate touches
  // ~43 tables, and awaiting them one at a time made GET /api/v2/panel-state
  // pay 43 sequential round-trips. Concurrency is naturally bounded by the
  // pg pool (PANEL_PG_POOL).
  const results = await Promise.all(
    meta.map(async (m) => {
      const table = reg.tableFor(m.storage_key);
      const generic = reg.isGeneric(m.storage_key);
      const rows = await query<any>(
        generic
          ? `SELECT * FROM ${table} WHERE domain = $1 ORDER BY seq`
          : `SELECT * FROM ${table} ORDER BY seq`,
        generic ? [m.storage_key] : [],
      ).catch(() => [] as any[]);
      return [m.storage_key, m.container, rows] as const;
    }),
  );
  for (const [key, container, rows] of results) {
    try {
      out[key] = JSON.stringify(reg.rowsToValue(key, container, rows));
    } catch { /* skip a domain that cannot be rebuilt rather than fail the read */ }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Request coalescing.
//
// A login (or a section change) can fire several hydrates within the same
// second: the router bootstrap, the app shell, a second tab. Each one used to
// run its own ~43-table pass, so they queued on the pg pool and every panel
// read behind them waited tens of seconds. Concurrent identical reads now
// share ONE database pass, and the result is reusable for a very short window
// so a burst collapses into a single query set.
// ---------------------------------------------------------------------------

const COALESCE_MS = 300;

let fullInFlight: Promise<Record<string, string>> | null = null;
let fullCache: { at: number; value: Record<string, string> } | null = null;
let revsInFlight: Promise<Record<string, number>> | null = null;
let revsCache: { at: number; value: Record<string, number> } | null = null;

/** Drop the short-lived read caches — called after every write. */
export function invalidatePanelStateCache(): void {
  fullCache = null;
  revsCache = null;
}

/** Per-key revisions, coalesced across concurrent callers. */
export async function listRevsShared(): Promise<Record<string, number>> {
  if (revsCache && Date.now() - revsCache.at < COALESCE_MS) return revsCache.value;
  revsInFlight ??= listRevs()
    .then((value) => {
      revsCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      revsInFlight = null;
    });
  return revsInFlight;
}

/** Full hydrate, coalesced across concurrent callers. Keyed reads stay direct:
 *  they are small and specific to one caller. */
export async function loadEntriesShared(keys?: string[]): Promise<Record<string, string>> {
  if (keys?.length) return loadEntries(keys);
  if (fullCache && Date.now() - fullCache.at < COALESCE_MS) return fullCache.value;
  fullInFlight ??= loadEntries()
    .then((value) => {
      fullCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      fullInFlight = null;
    });
  return fullInFlight;
}

const columnsOf = (row: Record<string, unknown>): string[] => Object.keys(row);

// Postgres caps a statement at 65535 bind parameters; stay well under it.
const MAX_BIND_PARAMS = 20_000;

/** Replace one key's rows inside a transaction and bump its revision.
 *
 *  Inserts are BATCHED: one multi-row `INSERT ... VALUES (...),(...)` per run
 *  of rows sharing a column signature, instead of one awaited round-trip per
 *  row. Time-series keys (`grvpn.nodeSpeedHist.v2.*` keeps 500 samples,
 *  `gr.*.history.v2` 168, `grvpn.nodeAudit.v1` 200) used to cost hundreds of
 *  sequential round-trips per save — that was the 1.2s+ PUT /api/v2/panel-state.
 */
function statementsFor(
  reg: PanelRegistry,
  key: string,
  value: unknown,
  now: number,
): Array<{ sql: string; args?: unknown[] }> {
  const table = reg.tableFor(key);
  const generic = reg.isGeneric(key);
  const { container, rows } = reg.valueToRows(key, value);
  const out: Array<{ sql: string; args?: unknown[] }> = [];

  out.push(
    generic
      ? { sql: `DELETE FROM ${table} WHERE domain = $1`, args: [key] }
      : { sql: `DELETE FROM ${table}` },
  );

  // Group consecutive rows by their column signature so each group becomes a
  // single multi-row INSERT.
  let cols: string[] = [];
  let sig = "";
  let values: string[] = [];
  let args: unknown[] = [];

  const flush = () => {
    if (!values.length) return;
    out.push({
      sql: `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${values.join(", ")}`,
      args,
    });
    values = [];
    args = [];
  };

  for (const row of rows) {
    const payload: Record<string, unknown> = generic ? { domain: key, ...row } : { ...row };
    payload["detail"] = row.detail == null ? null : JSON.stringify(row.detail);
    payload["updated_at"] = now;
    const rowCols = columnsOf(payload);
    const rowSig = rowCols.join("\u0000");

    if (rowSig !== sig || args.length + rowCols.length > MAX_BIND_PARAMS) {
      flush();
      cols = rowCols;
      sig = rowSig;
    }

    const placeholders = rowCols.map((c, i) => {
      const n = args.length + i + 1;
      return c === "detail" ? `$${n}::jsonb` : `$${n}`;
    });
    values.push(`(${placeholders.join(", ")})`);
    for (const c of rowCols) args.push(payload[c]);
  }
  flush();


  out.push({
    sql: `INSERT INTO rel_panel_state_rev (storage_key, container, rev, updated_at)
          VALUES ($1, $2, 1, $3)
          ON CONFLICT (storage_key) DO UPDATE SET
            container = excluded.container,
            rev = rel_panel_state_rev.rev + 1,
            updated_at = excluded.updated_at`,
    args: [key, container, now],
  });
  return out;
}

function dropStatements(reg: PanelRegistry, key: string): Array<{ sql: string; args?: unknown[] }> {
  const table = reg.tableFor(key);
  const generic = reg.isGeneric(key);
  return [
    generic
      ? { sql: `DELETE FROM ${table} WHERE domain = $1`, args: [key] }
      : { sql: `DELETE FROM ${table}` },
    { sql: "DELETE FROM rel_panel_state_rev WHERE storage_key = $1", args: [key] },
  ];
}

export interface SaveResult {
  changed: number;
  revs: Record<string, number>;
  /** Keys refused by the write fence (see panel-state-fence.ts). */
  rejected: string[];
  /** Current server values for the rejected keys, so the browser resyncs. */
  current: Record<string, string>;
}

export interface SaveOptions {
  /** Revision the browser last saw per key. Absent = legacy client. */
  base?: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Version history: a save that removes or shrinks a store keeps the previous
// copy, so nothing a browser sends can make data disappear for good.
// ---------------------------------------------------------------------------

const historyKvKey = (key: string) => `panel:history:${key}`;
interface HistoryRow { rev: number; at: number; reason: string; value: string }

let historyDdl: Promise<void> | null = null;
function ensureHistoryTable(): Promise<void> {
  historyDdl ??= query(
    `CREATE TABLE IF NOT EXISTS rel_panel_state_history (
       id BIGSERIAL PRIMARY KEY,
       storage_key TEXT NOT NULL,
       rev BIGINT NOT NULL DEFAULT 0,
       reason TEXT NOT NULL,
       value TEXT NOT NULL,
       saved_at BIGINT NOT NULL
     )`,
  )
    .then(() => query("CREATE INDEX IF NOT EXISTS rel_panel_state_history_key ON rel_panel_state_history (storage_key, id DESC)"))
    .then(() => undefined)
    .catch((e) => {
      historyDdl = null;
      throw e;
    });
  return historyDdl;
}

/** Previous versions of one store, newest first. */
export async function loadHistory(key: string): Promise<HistoryRow[]> {
  if (!relationalDbAvailable()) {
    const v = kvGet(historyKvKey(key));
    return Array.isArray(v) ? (v as HistoryRow[]).slice().reverse() : [];
  }
  await ensureHistoryTable();
  const rows = await query<any>(
    "SELECT rev, reason, value, saved_at FROM rel_panel_state_history WHERE storage_key = $1 ORDER BY id DESC LIMIT $2",
    [key, HISTORY_KEEP],
  );
  return rows.map((r) => ({ rev: Number(r.rev) || 0, at: Number(r.saved_at) || 0, reason: String(r.reason), value: String(r.value) }));
}

/**
 * Write a batch of store values. `entries` are JSON strings exactly as the
 * browser holds them; `removed` keys are dropped.
 *
 * Every write first passes the fence: a browser can only replace a store it
 * has actually seen at the server's current revision, and a browser on old
 * code can never empty or delete one. Removing or shrinking a store archives
 * its previous copy first.
 */
export async function saveEntries(
  entries: Record<string, string>,
  removed: string[] = [],
  opts: SaveOptions = {},
): Promise<SaveResult> {
  const reg = await registry();
  const now = Date.now();
  let changed = 0;
  const hasBase = !!opts.base && typeof opts.base === "object";
  const base = hasBase ? opts.base! : {};

  const serverRevs = await listRevs();
  const touched = [
    ...Object.keys(entries).filter((k) => typeof entries[k] === "string"),
    ...removed.filter((k) => typeof k === "string"),
  ];
  // Previous values are only read where they matter: legacy fence checks and
  // the history archive. High-churn series skip both reads.
  const needPrev = touched.filter((k) => serverRevs[k] !== undefined && (keepsHistory(k) || !hasBase));
  const prev = needPrev.length ? await loadEntries(needPrev) : {};

  const rejected: string[] = [];
  const archive: Array<{ key: string; reason: string; value: string }> = [];
  const accept = (key: string, next: string | null): boolean => {
    const verdict = fenceWrite({
      serverRev: serverRevs[key],
      serverValue: prev[key] ?? null,
      hasBase,
      baseRev: typeof base[key] === "number" ? base[key] : undefined,
      next,
    });
    if (verdict === "stale") {
      rejected.push(key);
      return false;
    }
    if (keepsHistory(key) && shouldArchive(prev[key], next)) {
      archive.push({ key, reason: next === null ? "removed" : "shrunk", value: prev[key]! });
    }
    return true;
  };

  const okEntries: Record<string, string> = {};
  for (const [key, raw] of Object.entries(entries)) {
    if (typeof raw !== "string") continue;
    if (accept(key, raw)) okEntries[key] = raw;
  }
  const okRemoved = removed.filter((k) => typeof k === "string" && accept(k, null));
  if (rejected.length) {
    console.warn(`[panel-state] refused ${rejected.length} stale write(s): ${rejected.slice(0, 10).join(", ")}`);
  }
  const current: Record<string, string> = {};
  if (rejected.length) {
    const fresh = await loadEntries(rejected);
    for (const k of rejected) if (fresh[k] !== undefined) current[k] = fresh[k]!;
  }

  // Legacy KV path — Postgres not configured.
  if (!relationalDbAvailable() || !reg) {
    for (const a of archive) {
      const list = kvGet(historyKvKey(a.key));
      const rows: HistoryRow[] = Array.isArray(list) ? (list as HistoryRow[]) : [];
      rows.push({ rev: serverRevs[a.key] ?? 0, at: now, reason: a.reason, value: a.value });
      kvPut(historyKvKey(a.key), rows.slice(-HISTORY_KEEP));
    }
    const revs = readKvRevs();
    let processedKv = 0;
    for (const [key, raw] of Object.entries(okEntries)) {
      if (isNotDurableKey(key)) continue;
      const parsed = trimMirrorParsed(key, raw);
      if (++processedKv % 5 === 0) await yieldToLoop();
      if (kvPut(kvKeyFor(key), parsed)) {
        revs[key] = (revs[key] ?? 0) + 1;
        changed++;
      }
    }
    for (const key of okRemoved) {
      if (kvPut(kvKeyFor(key), null)) changed++;
      delete revs[key];
    }
    if (changed) kvPut(REVS_KV, revs);
    return { changed, revs, rejected, current };
  }

  const statements: Array<{ sql: string; args?: unknown[] }> = [];
  if (archive.length) {
    await ensureHistoryTable();
    for (const a of archive) {
      statements.push({
        sql: "INSERT INTO rel_panel_state_history (storage_key, rev, reason, value, saved_at) VALUES ($1, $2, $3, $4, $5)",
        args: [a.key, serverRevs[a.key] ?? 0, a.reason, a.value, now],
      });
    }
  }
  const tParse = Date.now();
  let processed = 0;
  for (const [key, raw] of Object.entries(okEntries)) {
    if (reg.NOT_MIRRORED.has(key) || isNotDurableKey(key)) continue;
    // Parse ONCE: trimMirrorParsed returns the trimmed, already-parsed value.
    const parsed = trimMirrorParsed(key, raw);
    statements.push(...statementsFor(reg, key, parsed, now));
    changed++;
    if (++processed % 5 === 0) await yieldToLoop();
  }
  recordTiming("panel.state.saveEntries.parse", Date.now() - tParse);
  for (const key of okRemoved) {
    statements.push(...dropStatements(reg, key));
    changed++;
  }
  if (statements.length) await tx(statements);
  if (archive.length) {
    // Trim history to the newest HISTORY_KEEP rows per archived key.
    const keys = [...new Set(archive.map((a) => a.key))];
    await query(
      `DELETE FROM rel_panel_state_history h USING (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY storage_key ORDER BY id DESC) AS n
           FROM rel_panel_state_history WHERE storage_key = ANY($1)
         ) ranked WHERE n > $2
       ) old WHERE h.id = old.id`,
      [keys, HISTORY_KEEP],
    ).catch(() => undefined);
  }
  return { changed, revs: await listRevs(), rejected, current };
}
