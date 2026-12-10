#!/usr/bin/env node
// One-shot backfill: legacy key→JSON mirror  →  relational v3 tables.
//
//   node scripts/pg-backfill.mjs            # dry run, prints what it would write
//   node scripts/pg-backfill.mjs --apply
//
// Safe to re-run: every write is an idempotent upsert keyed by id/username.
// Run it once after upgrading; from then on the panel writes the relational
// tables directly.
//
// It also carries the retired `panel:mirror:v1` document (PROMPT.md §10) into
// the per-domain tables, so an existing install keeps every store it had after
// `GET/PUT /api/panel/state` is removed.

import pg from "pg";
import { ensurePanelSchema } from "./pg-schema.mjs";
import { PANEL_DOMAINS, tableFor, isGeneric, valueToRows } from "./panel-domains.mjs";

const APPLY = process.argv.includes("--apply");
const URL_ = process.env.PANEL_PG_URL || process.env.DATABASE_URL || "";
if (!URL_) {
  console.error("PANEL_PG_URL / DATABASE_URL is not set");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: URL_ });
const now = Date.now();
let nodes = 0;
let users = 0;
let domainKeys = 0;
let domainRows = 0;

function parse(raw) {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function kv(client, key) {
  const r = await client.query("SELECT json FROM kv WHERE key = $1", [key]);
  return r.rows[0]?.json ?? null;
}

async function backfillNodes(client, rows) {
  if (!Array.isArray(rows)) return;
  for (const n of rows) {
    if (!n?.id) continue;
    nodes++;
    if (!APPLY) continue;
    await client.query(
      `INSERT INTO rel_nodes (id, name, address, status, live_status, version, country,
                              is_master, agent_port, last_seen_at, installed_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name, address = excluded.address, status = excluded.status,
         version = excluded.version, country = excluded.country, is_master = excluded.is_master,
         agent_port = excluded.agent_port,
         last_seen_at = GREATEST(rel_nodes.last_seen_at, excluded.last_seen_at),
         installed_at = COALESCE(excluded.installed_at, rel_nodes.installed_at),
         updated_at = excluded.updated_at`,
      [
        String(n.id),
        String(n.tag ?? n.name ?? n.id),
        String(n.host ?? n.address ?? n.ip ?? ""),
        String(n.status ?? "enabled"),
        "pending",
        String(n.version ?? ""),
        String(n.country ?? n.region ?? ""),
        Boolean(n.isMaster),
        Number(n.agentPort ?? n.port ?? 0) || 0,
        Number(n.lastSeenAt ?? 0) || 0,
        n.installedAt == null ? null : Number(n.installedAt),
        Number(n.createdAt ?? now),
        now,
      ],
    );
  }
}

async function backfillUsers(client, accounts) {
  if (!Array.isArray(accounts)) return;
  for (const a of accounts) {
    const username = String(a?.username ?? "").trim();
    if (!username) continue;
    users++;
    if (!APPLY) continue;
    const expire = a.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
    await client.query(
      `INSERT INTO rel_users (id, username, status, expire_at, traffic_limit_bytes, ip_limit,
                              telegram_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (username) DO UPDATE SET
         status = excluded.status, expire_at = excluded.expire_at,
         traffic_limit_bytes = excluded.traffic_limit_bytes, ip_limit = excluded.ip_limit,
         telegram_id = excluded.telegram_id, updated_at = excluded.updated_at`,
      [
        String(a.id ?? username),
        username,
        String(a.status ?? "active"),
        Number.isFinite(expire) ? expire : null,
        Math.max(0, Number(a.quotaGb ?? 0) || 0) * 1024 ** 3,
        Number(a.ipLimit ?? 0) || 0,
        a.telegramId ? String(a.telegramId) : null,
        Number(a.createdAt ?? now),
        now,
      ],
    );
    const used = Math.max(0, Number(a.usedBytes ?? 0) || 0);
    if (used) {
      await client.query(
        `INSERT INTO rel_user_traffic (username, up_bytes, down_bytes, total_bytes, updated_at)
         VALUES ($1,0,0,$2,$3)
         ON CONFLICT (username) DO UPDATE SET
           total_bytes = GREATEST(rel_user_traffic.total_bytes, excluded.total_bytes),
           updated_at = excluded.updated_at`,
        [username, used, now],
      );
    }
  }
}

/** Carry one legacy store into its domain table + revision row. */
async function backfillDomain(client, key, value) {
  if (value === undefined || value === null) return;
  const table = tableFor(key);
  const generic = isGeneric(key);
  const { container, rows } = valueToRows(key, value);
  domainKeys++;
  domainRows += rows.length;
  if (!APPLY) return;

  if (generic) await client.query(`DELETE FROM ${table} WHERE domain = $1`, [key]);
  else await client.query(`DELETE FROM ${table}`);

  for (const row of rows) {
    const payload = generic ? { domain: key, ...row } : { ...row };
    payload.detail = row.detail == null ? null : JSON.stringify(row.detail);
    payload.updated_at = row.updated_at ?? now;
    const cols = Object.keys(payload);
    const ph = cols.map((c, i) => (c === "detail" ? `$${i + 1}::jsonb` : `$${i + 1}`));
    await client.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${ph.join(", ")})`,
      cols.map((c) => payload[c]),
    );
  }

  await client.query(
    `INSERT INTO rel_panel_state_rev (storage_key, container, rev, updated_at)
     VALUES ($1, $2, 1, $3)
     ON CONFLICT (storage_key) DO UPDATE SET
       container = excluded.container,
       rev = rel_panel_state_rev.rev + 1,
       updated_at = excluded.updated_at`,
    [key, container, now],
  );
}

/** Every store we can find: the mirror document plus any per-key kv rows. */
async function backfillPanelDomains(client, mirror) {
  const seen = new Set();
  for (const [key, raw] of Object.entries(mirror)) {
    seen.add(key);
    await backfillDomain(client, key, parse(raw));
  }
  for (const def of PANEL_DOMAINS) {
    if (seen.has(def.key)) continue;
    const raw = await kv(client, `panel:state:${def.key}`);
    if (raw != null) await backfillDomain(client, def.key, parse(raw) ?? raw);
  }
}

const client = await pool.connect();
try {
  await ensurePanelSchema(client);

  // The node registry lives either under its own kv key or inside the mirror.
  const direct = await kv(client, "panel:kv:nodes.v1");
  const mirror = (await kv(client, "panel:mirror:v1")) ?? {};
  await backfillNodes(client, direct ?? parse(mirror["nodes.v1"]));

  // Accounts were never mirrored (they live in the agent DB); pick up whatever
  // snapshot the panel cached so usernames and quotas exist from minute one.
  await backfillUsers(client, parse(mirror["accounts.v1"]) ?? (await kv(client, "panel:kv:accounts.v1")));

  // §10: the monolithic mirror document fans out into the per-domain tables.
  await backfillPanelDomains(client, mirror);

  console.log(
    `${APPLY ? "backfilled" : "would backfill"}: ${nodes} node(s), ${users} account(s), ` +
      `${domainKeys} store(s) / ${domainRows} row(s)`,
  );
  if (!APPLY) console.log("re-run with --apply to write");
} finally {
  client.release();
  await pool.end();
}
