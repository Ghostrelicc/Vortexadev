#!/usr/bin/env node
// Phase 1 — schema migration, run by backend/install.sh and by
// `autoscript update`. Safe to run repeatedly: ensurePanelSchema() is
// idempotent and records the applied version in panel_schema_meta.
//
// Exits 0 when Postgres is not configured, so the installer stays valid on a
// box that keeps the file/SQLite store.

import { ensurePanelSchema, SCHEMA_VERSION } from "./pg-schema.mjs";

const url = process.env.PANEL_PG_URL || process.env.DATABASE_URL || "";
if (!url) {
  console.log("[pg-migrate] PANEL_PG_URL not set — skipping (file/SQLite store in use).");
  process.exit(0);
}

let pg;
try {
  pg = await import("pg");
} catch {
  console.log("[pg-migrate] the 'pg' package is not installed — skipping.");
  process.exit(0);
}

const { Client } = pg.default ?? pg;
const client = new Client({ connectionString: url });

try {
  await client.connect();
  await ensurePanelSchema(client);
  console.log(`[pg-migrate] schema up to date (version ${SCHEMA_VERSION}).`);
} catch (e) {
  console.error(`[pg-migrate] FAILED: ${e.message}`);
  // Non-fatal by design: a panel that can't reach Postgres must still boot on
  // its previous store rather than leaving the operator with no panel at all.
  process.exit(0);
} finally {
  await client.end().catch(() => {});
}