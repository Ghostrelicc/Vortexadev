// Single source of truth for the panel's Postgres schema.
//
// Loaded at runtime by src/lib/panel-pg.server.ts (the PostgresDriver) *and*
// by scripts/panel-pg-migrate.mjs (the one-shot backfill install.sh runs), so
// the driver and the migration can never drift apart.
//
// Every statement is idempotent: running it against an already-migrated
// database is a no-op, which is what makes re-running install.sh safe.

import { panelDomainsDdl } from "./panel-domains.mjs";

export const SCHEMA_VERSION = 5;

export const PANEL_PG_DDL = `
CREATE TABLE IF NOT EXISTS panel_meta (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS beats (
  node_id TEXT PRIMARY KEY,
  json JSONB NOT NULL,
  at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_totals (
  node_id TEXT NOT NULL,
  username TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  PRIMARY KEY (node_id, username)
);
CREATE TABLE IF NOT EXISTS user_totals_by_proto (
  node_id TEXT NOT NULL,
  username TEXT NOT NULL,
  xray BIGINT NOT NULL DEFAULT 0,
  ssh BIGINT NOT NULL DEFAULT 0,
  zivpn BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, username)
);
CREATE TABLE IF NOT EXISTS archived (
  id INTEGER PRIMARY KEY,
  total BIGINT NOT NULL DEFAULT 0,
  xray BIGINT NOT NULL DEFAULT 0,
  ssh BIGINT NOT NULL DEFAULT 0,
  zivpn BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pins (
  node_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  agent_port INTEGER NOT NULL DEFAULT 0,
  paired_at BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0,
  version TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS user_sets (
  node_id TEXT PRIMARY KEY,
  rev TEXT NOT NULL,
  users_json JSONB NOT NULL,
  at BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_series (
  username TEXT PRIMARY KEY,
  json JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS node_hourly (
  node_id TEXT NOT NULL,
  hour_key TEXT NOT NULL,
  json JSONB NOT NULL,
  PRIMARY KEY (node_id, hour_key)
);
CREATE TABLE IF NOT EXISTS last_counters (
  node_id TEXT PRIMARY KEY,
  json JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS retired_hourly (
  hour_key TEXT PRIMARY KEY,
  json JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS fleet_ips (
  username TEXT NOT NULL,
  ip TEXT NOT NULL,
  at BIGINT NOT NULL DEFAULT 0,
  nodes_json JSONB NOT NULL,
  PRIMARY KEY (username, ip)
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts BIGINT NOT NULL,
  username TEXT,
  service TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);
CREATE TABLE IF NOT EXISTS master_baseline (
  id INTEGER PRIMARY KEY,
  usage_json JSONB NOT NULL,
  at BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_daily (
  username TEXT NOT NULL,
  day TEXT NOT NULL,
  down BIGINT NOT NULL DEFAULT 0,
  up BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (username, day)
);
CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  ts BIGINT NOT NULL,
  node_id TEXT NOT NULL,
  username TEXT NOT NULL,
  account_id TEXT,
  down BIGINT NOT NULL DEFAULT 0,
  up BIGINT NOT NULL DEFAULT 0,
  xray BIGINT NOT NULL DEFAULT 0,
  ssh BIGINT NOT NULL DEFAULT 0,
  zivpn BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events(ts);
CREATE INDEX IF NOT EXISTS idx_usage_events_user ON usage_events(username, ts);
CREATE INDEX IF NOT EXISTS idx_usage_events_node ON usage_events(node_id, ts);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  json JSONB NOT NULL
);

-- ─────────────────────────────────────────────────────────────────────────
-- Schema v3 — the RELATIONAL core (PROMPT.md §4).
--
-- Everything above this line is the legacy key→JSON mirror. Everything below
-- is real columns with real indexes: targeted UPDATE/INSERT on write, indexed
-- SELECT ... WHERE ... LIMIT on read. New domain state goes HERE, never into
-- \`kv\` as a JSON string.
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS rel_nodes (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'enabled',
  live_status   TEXT NOT NULL DEFAULT 'pending',
  version       TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT '',
  is_master     BOOLEAN NOT NULL DEFAULT FALSE,
  agent_port    INTEGER NOT NULL DEFAULT 0,
  last_seen_at  BIGINT NOT NULL DEFAULT 0,
  installed_at  BIGINT,
  created_at    BIGINT NOT NULL DEFAULT 0,
  updated_at    BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rel_nodes_status ON rel_nodes(status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_rel_nodes_seen ON rel_nodes(last_seen_at DESC);

CREATE TABLE IF NOT EXISTS rel_users (
  id                  TEXT PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE,
  status              TEXT NOT NULL DEFAULT 'active',
  expire_at           BIGINT,
  traffic_limit_bytes BIGINT NOT NULL DEFAULT 0,
  ip_limit            INTEGER NOT NULL DEFAULT 0,
  telegram_id         TEXT,
  created_at          BIGINT NOT NULL DEFAULT 0,
  updated_at          BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rel_users_status ON rel_users(status, username);
CREATE INDEX IF NOT EXISTS idx_rel_users_expire ON rel_users(expire_at);

-- One row per user, updated IN PLACE. Never appended-and-rescanned.
CREATE TABLE IF NOT EXISTS rel_user_traffic (
  username    TEXT PRIMARY KEY,
  up_bytes    BIGINT NOT NULL DEFAULT 0,
  down_bytes  BIGINT NOT NULL DEFAULT 0,
  total_bytes BIGINT NOT NULL DEFAULT 0,
  updated_at  BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rel_user_traffic_total ON rel_user_traffic(total_bytes DESC);

CREATE TABLE IF NOT EXISTS rel_nodes_usage_history (
  node_id      TEXT NOT NULL,
  bucket_start BIGINT NOT NULL,
  up_bytes     BIGINT NOT NULL DEFAULT 0,
  down_bytes   BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, bucket_start)
);
CREATE INDEX IF NOT EXISTS idx_rel_nuh_bucket ON rel_nodes_usage_history(bucket_start DESC);

CREATE TABLE IF NOT EXISTS rel_nodes_user_usage_history (
  node_id      TEXT NOT NULL,
  username     TEXT NOT NULL,
  bucket_start BIGINT NOT NULL,
  up_bytes     BIGINT NOT NULL DEFAULT 0,
  down_bytes   BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, username, bucket_start)
);
CREATE INDEX IF NOT EXISTS idx_rel_nuuh_user ON rel_nodes_user_usage_history(username, bucket_start DESC);
CREATE INDEX IF NOT EXISTS idx_rel_nuuh_bucket ON rel_nodes_user_usage_history(bucket_start DESC);

CREATE TABLE IF NOT EXISTS rel_hosts (
  id         TEXT PRIMARY KEY,
  node_id    TEXT,
  address    TEXT NOT NULL DEFAULT '',
  port       INTEGER NOT NULL DEFAULT 0,
  protocol   TEXT NOT NULL DEFAULT '',
  remark     TEXT NOT NULL DEFAULT '',
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rel_hosts_node ON rel_hosts(node_id);

-- ─────────────────────────────────────────────────────────────────────────
-- Schema v4 — panel domains (PROMPT.md §10).
--
-- One table per browser store that used to ride GET /api/panel/state, one
-- row per entity, with filter/sort fields promoted to real columns. Generated
-- from scripts/panel-domains.mjs so the registry, the DDL and the backfill
-- can never drift.
-- ─────────────────────────────────────────────────────────────────────────
${panelDomainsDdl()}
`;


// Schema v5 — trigram search indexes (PROMPT.md §9, fleet-scale phase).
//
// `LIKE '%q%'` / `ILIKE '%q%'` cannot use a btree index, so admin search was a
// sequential scan — fine at 5k rows, a full-table scan at 100k+. pg_trgm gives
// GIN indexes that DO serve leading-wildcard matches.
//
// The extension needs privileges the app role may not have on a managed
// Postgres, so this is applied best-effort and never blocks boot.
const TRGM_DDL = [
  `CREATE INDEX IF NOT EXISTS idx_rel_users_username_trgm ON rel_users USING gin (username gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_rel_nodes_name_trgm ON rel_nodes USING gin (name gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_rel_nodes_id_trgm ON rel_nodes USING gin (id gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_rel_nodes_address_trgm ON rel_nodes USING gin (address gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_rel_hosts_address_trgm ON rel_hosts USING gin (address gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_rel_hosts_remark_trgm ON rel_hosts USING gin (remark gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_events_username_trgm ON events USING gin (username gin_trgm_ops)`,
];

async function ensureTrigramIndexes(client) {
  try {
    await client.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
  } catch (e) {
    console.warn(`[pg-schema] pg_trgm unavailable, search stays sequential: ${e.message}`);
    return;
  }
  for (const sql of TRGM_DDL) {
    try {
      await client.query(sql);
    } catch (e) {
      console.warn(`[pg-schema] trigram index skipped: ${e.message}`);
    }
  }
}

/** Apply the schema with any node-postgres compatible client. */
export async function ensurePanelSchema(client) {
  await client.query(PANEL_PG_DDL);
  await ensureTrigramIndexes(client);
  await client.query(
    `INSERT INTO panel_meta (key, value, updated_at) VALUES ('schema_version', $1::jsonb, $2)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [JSON.stringify(SCHEMA_VERSION), Date.now()],
  );
}