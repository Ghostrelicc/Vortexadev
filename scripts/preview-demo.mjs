// Self-contained UI preview with demo data.
//
//   node scripts/preview-demo.mjs
//
// Starts:
//   1. a throwaway SQLite store pre-seeded with node traffic history
//   2. the local mock API on :8002 (accounts, plans, payments, …)
//   3. `vite dev` on :8080 with that throwaway store
//   4. a demo heartbeat sender, so nodes/presence/usage look alive
//
// Nothing here touches the real panel database. It is safe to delete
// `%TEMP%/vortexa-preview` at any time.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VITE_PORT = Number(process.env.PREVIEW_PORT || 8080);
const base = `http://127.0.0.1:${VITE_PORT}`;
const apiPort = Number(process.env.MOCK_API_PORT || 8002);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "reignovax-preview-"));
const dbPath = path.join(dataDir, "panel.db");
fs.mkdirSync(dataDir, { recursive: true });

async function up(url, timeoutMs = 30_000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status > 0;
  } catch {
    return false;
  }
}

if (await up("http://127.0.0.1:" + apiPort + "/api/status", 2000)) {
  console.error("[preview-demo] mock API port already in use:", apiPort);
  process.exit(1);
}

// Starts the HTTP server in this process.
await import("./mock-panel-api.mjs");
const { demoNodes, demoScopes } = await import("./mock-panel-api.mjs");
const nodes = demoNodes();

/** Fill the heartbeat ledger with a realistic multi-day traffic curve.
 *
 *  Without this the dashboard graph is empty on a fresh store: hourly buckets
 *  are only recorded while a node is beating, so a new preview has at most one
 *  bucket. This writes the same rows the heartbeat store would have written.
 *  It creates the table itself so it can run before the panel ever boots. */
async function seedHourly() {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    console.warn("[preview-demo] node:sqlite unavailable — skipping history seed");
    return;
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS node_hourly (
        node_id TEXT NOT NULL, hour_key TEXT NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (node_id, hour_key)
      );
    `);
    const upsert = db.prepare(
      "INSERT INTO node_hourly (node_id, hour_key, json) VALUES (?, ?, ?) " +
      "ON CONFLICT(node_id, hour_key) DO UPDATE SET json=excluded.json",
    );
    const HOURS = 24 * 5;
    const GB = 1024 ** 3;
    const hourNow = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const weight = { "nl-ams-01": 1.25, "de-fra-01": 1, "sg-sin-01": 0.8, "us-nyc-01": 1.1 };
    for (const node of nodes) {
      if (node.status === "maintenance") continue;
      const w = weight[node.id] ?? 1;
      for (let i = HOURS - 1; i >= 0; i--) {
        const t = hourNow - i * 3_600_000;
        const localHour = new Date(t).getHours();
        // Daily curve: quiet pre-dawn, busy evening.
        const wave = 0.4 + 0.6 * Math.max(0, Math.sin(((localHour - 4) / 24) * Math.PI * 2));
        const jitter = 0.82 + ((i * 13) % 9) / 28;
        // Seed the current hour partially so live beats visibly grow it.
        const partial = i === 0 ? 0.55 : 1;
        const total = Math.round((0.85 + 1.65 * wave) * w * jitter * partial * GB);
        const rx = Math.round(total * 0.72);
        const tx = total - rx;
        const bucket = {
          t: new Date(t).toISOString(),
          rxBytes: rx,
          txBytes: tx,
          xrayRxBytes: Math.round(rx * 0.78),
          xrayTxBytes: Math.round(tx * 0.78),
          sshRxBytes: Math.round(rx * 0.22),
          sshTxBytes: Math.round(tx * 0.22),
          zivpnRxBytes: 0,
          zivpnTxBytes: 0,
          nicRxBytes: Math.round(rx * 1.14),
          nicTxBytes: Math.round(tx * 1.14),
        };
        upsert.run(node.id, bucket.t, JSON.stringify(bucket));
      }
    }
    console.log(`[preview-demo] seeded ${HOURS}h of traffic history for ${nodes.length - 1} nodes`);
  } finally {
    db.close();
  }
}

await seedHourly();

/** Seed the panel KV store on disk, BEFORE Vite boots.
 *
 *  Writing through `/api/panel/kv/*` after boot proved unreliable in dev: Vite
 *  can hold two SSR module graphs, so the request that writes and a later read
 *  may use different in-memory mirrors of the same SQLite file. Server boot
 *  hydration has no such problem, so the demo registry is written directly.
 *  This is a throwaway preview store, never the real panel database. */
async function seedPreviewKv() {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw new Error("node:sqlite is required for the preview store");
  }
  const { demoScopes } = await import("./mock-panel-api.mjs");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY, json TEXT NOT NULL
      );
    `);
    const upsert = db.prepare(
      "INSERT INTO kv (key, json) VALUES (?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET json=excluded.json",
    );
    upsert.run("panel:kv:nodes.v1", JSON.stringify(nodes));
    upsert.run("panel:kv:accountScopes.v1", JSON.stringify(demoScopes()));
    upsert.run("panel:kv:nodes.deleted.v1", JSON.stringify({}));
    console.log(`[preview-demo] seeded ${nodes.length} demo nodes + scopes into the preview store`);
  } finally {
    db.close();
  }
}

await seedPreviewKv();

const env = {
  ...process.env,
  GRVPN_ALLOW_INSECURE_DEV: "1",
  VITE_DEMO_API_PORT: String(apiPort),
  PANEL_STATE_DIR: dataDir,
  PANEL_STATE_PATH: path.join(dataDir, "state.json"),
  NODE_OPTIONS: "--max-old-space-size=4096",
  // Throwaway store: demo fleet, settings and revisions never touch the admin's
  // real panel.db.
  PANEL_DB_PATH: dbPath,
};

const vite = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(VITE_PORT), "--strictPort"],
  { stdio: "inherit", env },
);

let beats = null;
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  try { beats?.kill(); } catch { /* already gone */ }
  try { vite.kill(); } catch { /* already gone */ }
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
vite.on("exit", (code) => stop(code ?? 0));

async function waitForApp() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await up(`${base}/api/panel/kv/nodes.v1`)) return;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error("vite did not become ready in time");
}

try {
  await waitForApp();
  beats = spawn("node", ["scripts/demo-heartbeats.mjs"], {
    stdio: "inherit",
    env: { ...process.env, PREVIEW_BASE: base },
  });
  console.log(`\n[preview-demo] ready → ${base}/login`);
  console.log("[preview-demo] demo data is isolated in", dataDir);
} catch (err) {
  console.error("[preview-demo]", err);
  stop(1);
}
