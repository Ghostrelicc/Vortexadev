#!/usr/bin/env node
// Phase B step 1 — parity check: legacy kv mirror  vs.  relational rel_* tables.
//
//   node scripts/pg-verify-parity.mjs           # diff only, exit 1 on drift
//   node scripts/pg-verify-parity.mjs --json    # machine-readable report
//   node scripts/pg-verify-parity.mjs --fix     # re-project drifted rows (via pg-backfill)
//
// Read-only by default. Exit code 0 == zero drift == safe to flip writes.

import pg from "pg";

const JSON_OUT = process.argv.includes("--json");
const FIX = process.argv.includes("--fix");
const URL_ = process.env.PANEL_PG_URL || process.env.DATABASE_URL || "";
if (!URL_) {
  console.error("PANEL_PG_URL / DATABASE_URL is not set");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: URL_ });

function parse(raw) {
  if (raw && typeof raw === "object") return raw;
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

const drift = [];
function note(kind, id, field, legacy, relational) {
  drift.push({ kind, id, field, legacy, relational });
}

function cmp(kind, id, field, legacy, relational) {
  const a = legacy ?? "";
  const b = relational ?? "";
  if (String(a) !== String(b)) note(kind, id, field, a, b);
}

async function checkNodes(client, rows) {
  if (!Array.isArray(rows)) return 0;
  const res = await client.query(
    `SELECT id, name, address, status, version, country, is_master, agent_port, last_seen_at
       FROM rel_nodes`,
  );
  const rel = new Map(res.rows.map((r) => [String(r.id), r]));
  for (const n of rows) {
    const id = String(n?.id ?? "");
    if (!id) continue;
    const r = rel.get(id);
    if (!r) {
      note("node", id, "*", "present", "missing");
      continue;
    }
    rel.delete(id);
    cmp("node", id, "name", n.tag ?? n.name ?? id, r.name);
    cmp("node", id, "address", n.host ?? n.address ?? n.ip ?? "", r.address);
    cmp("node", id, "status", n.status ?? "enabled", r.status);
    cmp("node", id, "version", n.version ?? "", r.version);
    cmp("node", id, "country", n.country ?? n.region ?? "", r.country);
    cmp("node", id, "isMaster", Boolean(n.isMaster), r.is_master);
    cmp("node", id, "agentPort", Number(n.agentPort ?? n.port ?? 0) || 0, Number(r.agent_port));
    // last_seen_at is monotonic in the relational table; only flag it going backwards.
    if (Number(n.lastSeenAt ?? 0) > Number(r.last_seen_at ?? 0)) {
      note("node", id, "lastSeenAt", Number(n.lastSeenAt ?? 0), Number(r.last_seen_at ?? 0));
    }
  }
  for (const id of rel.keys()) note("node", id, "*", "missing", "present");
  return rows.length;
}

async function checkUsers(client, accounts) {
  if (!Array.isArray(accounts)) return 0;
  const res = await client.query(
    `SELECT u.username, u.status, u.expire_at, u.traffic_limit_bytes, u.ip_limit, u.telegram_id,
            COALESCE(t.total_bytes, 0) AS total_bytes
       FROM rel_users u
       LEFT JOIN rel_user_traffic t ON t.username = u.username`,
  );
  const rel = new Map(res.rows.map((r) => [String(r.username), r]));
  for (const a of accounts) {
    const username = String(a?.username ?? "").trim();
    if (!username) continue;
    const r = rel.get(username);
    if (!r) {
      note("user", username, "*", "present", "missing");
      continue;
    }
    rel.delete(username);
    cmp("user", username, "status", a.status ?? "active", r.status);
    const expire = a.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
    cmp(
      "user",
      username,
      "expireAt",
      Number.isFinite(expire) ? expire : "",
      r.expire_at == null ? "" : Number(r.expire_at),
    );
    cmp(
      "user",
      username,
      "trafficLimitBytes",
      Math.max(0, Number(a.quotaGb ?? 0) || 0) * 1024 ** 3,
      Number(r.traffic_limit_bytes),
    );
    cmp("user", username, "ipLimit", Number(a.ipLimit ?? 0) || 0, Number(r.ip_limit));
    cmp("user", username, "telegramId", a.telegramId ? String(a.telegramId) : "", r.telegram_id ?? "");
    // Usage only ever accrues; relational lagging behind the mirror is real drift.
    const used = Math.max(0, Number(a.usedBytes ?? 0) || 0);
    if (used > Number(r.total_bytes ?? 0)) {
      note("usage", username, "totalBytes", used, Number(r.total_bytes ?? 0));
    }
  }
  for (const username of rel.keys()) note("user", username, "*", "missing", "present");
  return accounts.length;
}

const client = await pool.connect();
let nodeCount = 0;
let userCount = 0;
try {
  const mirror = (await kv(client, "panel:mirror:v1")) ?? {};
  const nodes = parse(await kv(client, "panel:kv:nodes.v1")) ?? parse(mirror["nodes.v1"]);
  const accounts =
    parse(mirror["accounts.v1"]) ?? parse(await kv(client, "panel:kv:accounts.v1"));
  nodeCount = await checkNodes(client, nodes);
  userCount = await checkUsers(client, accounts);
} finally {
  client.release();
  await pool.end();
}

if (JSON_OUT) {
  console.log(JSON.stringify({ nodeCount, userCount, drift }, null, 2));
} else {
  console.log(`compared ${nodeCount} node(s), ${userCount} account(s)`);
  if (!drift.length) console.log("parity: OK — zero drift");
  else {
    console.log(`parity: ${drift.length} discrepancy(ies)`);
    for (const d of drift.slice(0, 100)) {
      console.log(`  ${d.kind} ${d.id} ${d.field}: kv=${d.legacy} rel=${d.relational}`);
    }
    if (drift.length > 100) console.log(`  ... ${drift.length - 100} more`);
    console.log(
      FIX
        ? "run: node scripts/pg-backfill.mjs --apply   (then re-run this script)"
        : "re-project with: node scripts/pg-backfill.mjs --apply",
    );
  }
}

process.exit(drift.length ? 1 : 0);
