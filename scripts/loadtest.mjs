#!/usr/bin/env node
//
// Phase 6 — load test (PROMPT.md §6).
//
// Simulates concurrent admin sessions and node heartbeats against a running
// panel and reports, per endpoint: request count, error count, p50/p95/p99
// latency, and average + max response size in bytes.
//
// Payload size is reported as loudly as latency on purpose: the original
// problem was not a slow server, it was a 3 MB snapshot shipped every 8 s.
//
// Usage:
//   node scripts/loadtest.mjs --url https://panel.example.com \
//     --token "$ADMIN_JWT" --admins 100 --nodes 50 --duration 60
//
//   NODE_SHARED_SECRET=... node scripts/loadtest.mjs --heartbeats
//
//   # The target profile: 10k nodes beating + 1k dashboards polling the feed,
//   # judged against a 300 ms p95 budget, with a scale-stack preflight.
//   NODE_SHARED_SECRET=... node scripts/loadtest.mjs --mode scale \
//     --url https://panel.example.com --token "$ADMIN_JWT" --duration 120
//
//   # Add --gzip to compress the beat uplink (Content-Encoding: gzip, HMAC still
//   # over plaintext) — proves the compressed ingest path holds p95 with far
//   # lower bytes-in. Compare a --gzip run against the plaintext baseline.
//
// Exit code: 0 = PASS; 1 = a latency/error budget or a post-run scale invariant
// failed; 2 = the scale preflight failed (box isn't wired for scale). So this
// can gate a release in CI. --p95-budget defaults to 500 ms (300 ms in scale
// mode); --skip-scale-assert measures latency only.

import { createHmac } from "node:crypto";
import { gzipSync } from "node:zlib";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith("--")) return true;
  return next;
}

const BASE = String(arg("url", "http://127.0.0.1:3000")).replace(/\/$/, "");
const TOKEN = String(arg("token", process.env.ADMIN_JWT || ""));

// Mode drives the DEFAULT fleet/poller sizing; explicit flags always win.
//   admin  — N admin tabs polling the v2 API (default)
//   fleet  — N node agents beating at real cadence (finds the ingest ceiling)
//   scale  — the target load this whole design promises: 10k nodes beating AND
//            1k dashboards polling the live feed concurrently, judged against a
//            300 ms p95 budget. Both halves run together so the feed read is
//            measured under real ingest pressure, not on an idle box.
const MODE = String(arg("mode", "admin"));
const FLEET = MODE === "fleet";
const SCALE = MODE === "scale";

const ADMINS = Number(arg("admins", 100));
const NODES = Number(arg("nodes", SCALE ? 10000 : 25));
const POLLERS = Number(arg("pollers", SCALE ? 1000 : 0));
const POLL_INTERVAL_MS = Number(arg("poll-interval", 2000));
const DURATION_S = Number(arg("duration", 30));
const P95_BUDGET = Number(arg("p95-budget", SCALE ? 300 : 500));
const WITH_HEARTBEATS = arg("heartbeats", false) !== false;
// Item F — fleet/scale mode: simulate the NODE side at real scale.
//   node scripts/loadtest.mjs --mode fleet --nodes 1000 --beat-interval 3500
// Every node worker posts a realistically-sized signed beat on the agent cadence.
const BEAT_INTERVAL_MS = Number(arg("beat-interval", FLEET || SCALE ? 3500 : 15000));
const USERS_PER_NODE = Number(arg("users-per-node", FLEET || SCALE ? 100 : 0));
// Scale-invariant preflight: refuse to trust a "PASS" from a box that isn't
// actually running the scale stack (postgres + redis + consuming worker + a
// web tier serving the SHARED feed). On by default in scale mode.
const ASSERT_SCALE =
  arg("skip-scale-assert", false) === false && (SCALE || arg("assert-scale", false) !== false);
const QUEUE_DEPTH_BUDGET = Number(arg("queue-depth-budget", Math.max(2000, NODES)));
const QUEUE_LAG_BUDGET_MS = Number(arg("queue-lag-budget", 10_000));
const SECRET = process.env.NODE_SHARED_SECRET || "";
// --gzip: exercise the negotiated uplink compression (Phase F). Beats are sent
// with Content-Encoding: gzip so the panel's front door inflates them before the
// HMAC check — the signature stays over the PLAINTEXT body, exactly as the real
// agent signs it. Proves the compressed ingest path holds p95 < 300 ms with
// materially lower bytes-in. Skips bodies < 1 KB, matching the agent's threshold.
const GZIP = arg("gzip", false) !== false;

// What an admin tab actually asks for, once each poll cycle.
const ADMIN_ENDPOINTS = [
  "/api/v2/nodes?limit=50",
  "/api/v2/users?limit=50&sort=usage",
  "/api/v2/traffic",
  "/api/v2/events?limit=25",
  // §10.4 — the admin-tab-heavy screens that used to be served by the single
  // panel-mirror document. Revision poll first, then the three heaviest stores.
  "/api/v2/panel-state?revs=1",
  "/api/v2/panel-state?keys=grvpn.planPricing.v1,gr_currency,gr_timezone",
  "/api/v2/panel-state?keys=grvpn.hosts.v1",
  "/api/v2/panel-state?keys=grvpn.invoiceSplits.v1",
  "/api/v2/hosts?limit=50",
];

const stats = new Map();

/** Keep query-shaped variants distinct in the report (panel-state keys differ
 *  wildly in payload size, which is the whole point of measuring them). */
function labelFor(path) {
  const [base, query] = path.split("?");
  const keys = /(?:^|&)keys=([^&]+)/.exec(query || "")?.[1];
  const revs = /(?:^|&)revs=1/.test(query || "");
  if (keys) return `${base}?keys=${keys}`;
  if (revs) return `${base}?revs=1`;
  return base;
}

function record(label, ms, bytes, ok) {
  let s = stats.get(label);
  if (!s) {
    s = { label, times: [], bytes: [], errors: 0, count: 0 };
    stats.set(label, s);
  }
  s.count += 1;
  s.times.push(ms);
  s.bytes.push(bytes);
  if (!ok) s.errors += 1;
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

async function timed(label, url, init) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, init);
    const body = await res.arrayBuffer();
    record(label, performance.now() - t0, body.byteLength, res.ok);
  } catch {
    record(label, performance.now() - t0, 0, false);
  }
}

const authHeaders = TOKEN
  ? { cookie: `token=${TOKEN}`, authorization: `Bearer ${TOKEN}`, accept: "application/json" }
  : { accept: "application/json" };

const deadline = Date.now() + DURATION_S * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One admin tab: polls the resource endpoints on the panel's cadence. */
async function adminSession(i) {
  await sleep(Math.random() * 2000); // stagger, like real tabs opening
  while (Date.now() < deadline) {
    await Promise.all(
      ADMIN_ENDPOINTS.map((p) => timed(labelFor(p), `${BASE}${p}`, { headers: authHeaders })),
    );
    await sleep(8000);
  }
}

/** A realistic beat body: per-user session + usage maps are what makes a real
 *  heartbeat 20-200 KB rather than the ~150 B empty one. */
function beatBody(nodeId, users) {
  const usersMap = {};
  const usage = {};
  for (let u = 0; u < users; u++) {
    const name = `lt-${nodeId}-u${u}`;
    usersMap[name] = {
      online: true,
      ips: [`10.${(u >> 8) & 255}.${u & 255}.2`],
      since: Date.now() - 60_000,
    };
    usage[name] = { up: Math.floor(Math.random() * 5e6), down: Math.floor(Math.random() * 5e7) };
  }
  return JSON.stringify({
    nodeId,
    nodeUuid: `uuid-${nodeId}`,
    version: "1.9.2",
    at: Date.now(),
    users: usersMap,
    usage,
  });
}

/** One node agent: signed heartbeat on the agent cadence. */
async function nodeAgent(i) {
  if (!SECRET) return;
  const nodeId = `loadtest-${i}`;
  await sleep(Math.random() * BEAT_INTERVAL_MS); // spread beats over the window
  while (Date.now() < deadline) {
    const started = Date.now();
    const body = beatBody(nodeId, USERS_PER_NODE);
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex");
    const headers = { "content-type": "application/json", "x-timestamp": ts, "x-signature": sig };
    // Sign the plaintext, then optionally ship it gzipped: the panel inflates
    // before verifying, so the HMAC is unchanged.
    let payload = body;
    if (GZIP && body.length >= 1024) {
      payload = gzipSync(body, { level: 6 });
      headers["content-encoding"] = "gzip";
    }
    await timed("/api/public/node-heartbeat", `${BASE}/api/public/node-heartbeat`, {
      method: "POST",
      headers,
      body: payload,
    });
    // Keep the real cadence even when the panel is slow: that is how a fleet
    // actually behaves, and it is what exposes the ingest ceiling.
    await sleep(Math.max(0, BEAT_INTERVAL_MS - (Date.now() - started)));
  }
}

/** One dashboard tab polling the LIVE FEED — the O(fleet) hot path this whole
 *  design optimises. Tracks `rev` exactly like the browser: a matching rev gets
 *  a tiny `{unchanged:true}` reply, a stale one gets the full snapshot. Under a
 *  beating fleet the rev moves ~1/s, so most polls fetch the full body — the
 *  hardest case for the 300 ms budget, which is the point. */
async function feedPoller(i) {
  await sleep(Math.random() * POLL_INTERVAL_MS); // stagger, like real tabs
  let rev = 0;
  const dec = new TextDecoder();
  while (Date.now() < deadline) {
    const started = Date.now();
    const url = `${BASE}/api/public/node-heartbeat${rev ? `?rev=${rev}` : ""}`;
    const t0 = performance.now();
    try {
      const res = await fetch(url, { headers: authHeaders });
      const buf = await res.arrayBuffer();
      record("/api/public/node-heartbeat (feed GET)", performance.now() - t0, buf.byteLength, res.ok);
      if (res.ok && buf.byteLength) {
        try {
          const j = JSON.parse(dec.decode(buf));
          if (typeof j.rev === "number") rev = j.rev; // advance so next poll can go unchanged
        } catch {
          /* non-JSON (e.g. 426/error body) — leave rev as-is */
        }
      }
    } catch {
      record("/api/public/node-heartbeat (feed GET)", performance.now() - t0, 0, false);
    }
    await sleep(Math.max(0, POLL_INTERVAL_MS - (Date.now() - started)));
  }
}

/** GET /api/status and return runtime.* (health surface), or null if it can't
 *  be read. Public route — no token needed — but we send auth anyway. */
async function fetchRuntime() {
  try {
    const res = await fetch(`${BASE}/api/status`, { headers: authHeaders });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.runtime ?? null;
  } catch {
    return null;
  }
}

/** Assert the box is actually wired for scale before (and after) load. A green
 *  latency report from a single-VPS box that never turned on postgres/redis/the
 *  worker would be meaningless — this is what makes the PASS trustworthy.
 *  `phase` is "preflight" (config invariants) or "post-run" (queue drained). */
function checkRuntime(rt, phase) {
  const problems = [];
  if (!rt) return ["/api/status did not return a runtime block (is this the panel?)"];
  const flags = rt.flags || {};
  if (flags.postgres !== true) problems.push("durable driver is not postgres (PANEL_DB=postgres + URL?)");
  if (!(rt.redis && rt.redis.connected === true)) problems.push("redis not connected");
  if (!(rt.queue && rt.queue.enabled === true)) problems.push("queue not enabled (PANEL_QUEUE=1?)");
  // The Phase C invariant: the web tier answering this request must serve the
  // SHARED mirror, not its own (empty) maps. owner=true here means /api/status
  // was answered by a role=all/worker process — the web tier isn't role=web.
  if (rt.feed && rt.feed.owner === true)
    problems.push('feed.owner=true — web tier is not role=web (set the scale.conf drop-in)');
  if (rt.feed && rt.feed.source !== "shared")
    problems.push(`feed.source=${rt.feed?.source} (expected "shared")`);
  if (phase === "preflight" && rt.feed && rt.feed.mirrorWarm === false)
    problems.push("feed mirror cold — worker is not publishing panel:feed:body to redis");
  if (phase === "post-run") {
    // The worker must keep up: a queue that only grows, or a stale lag, means
    // ingest fell behind the fleet and the <300ms reads are serving stale data.
    if (!(rt.queue && rt.queue.consuming === true)) problems.push("queue worker not consuming");
    const depth = rt.queue?.depth;
    if (typeof depth === "number" && depth > QUEUE_DEPTH_BUDGET)
      problems.push(`queue depth ${depth} > ${QUEUE_DEPTH_BUDGET} (worker not keeping up)`);
    const lag = rt.queue?.lagMs;
    if (typeof lag === "number" && lag > QUEUE_LAG_BUDGET_MS)
      problems.push(`queue lag ${lag}ms > ${QUEUE_LAG_BUDGET_MS}ms (ingest stalled)`);
  }
  return problems;
}

function fmtBytes(n) {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function report() {
  const rows = [...stats.values()].sort((a, b) => a.label.localeCompare(b.label));
  console.log("\n=== load test result ===");
  console.log(
    `${"endpoint".padEnd(34)}${"reqs".padStart(7)}${"err".padStart(6)}` +
      `${"p50".padStart(9)}${"p95".padStart(9)}${"p99".padStart(9)}` +
      `${"avg size".padStart(11)}${"max size".padStart(11)}`,
  );

  let failed = false;
  for (const s of rows) {
    const times = [...s.times].sort((a, b) => a - b);
    const p95 = pct(times, 95);
    const avgBytes = s.bytes.reduce((a, b) => a + b, 0) / (s.bytes.length || 1);
    const maxBytes = Math.max(0, ...s.bytes);
    if (p95 > P95_BUDGET || s.errors > 0) failed = true;
    console.log(
      `${s.label.padEnd(34)}${String(s.count).padStart(7)}${String(s.errors).padStart(6)}` +
        `${`${pct(times, 50).toFixed(0)}ms`.padStart(9)}${`${p95.toFixed(0)}ms`.padStart(9)}` +
        `${`${pct(times, 99).toFixed(0)}ms`.padStart(9)}` +
        `${fmtBytes(avgBytes).padStart(11)}${fmtBytes(maxBytes).padStart(11)}`,
    );
  }

  console.log(
    `\nbudget: p95 <= ${P95_BUDGET}ms, zero errors  →  ${failed ? "FAIL" : "PASS"}`,
  );
  return failed;
}

const beatsPerSec = ((NODES / BEAT_INTERVAL_MS) * 1000).toFixed(0);
console.log(
  SCALE
    ? `scale load test → ${BASE}\n  ${NODES} nodes beating / ${BEAT_INTERVAL_MS}ms (≈${beatsPerSec} beats/sec) ` +
        `+ ${POLLERS} dashboards polling the feed / ${POLL_INTERVAL_MS}ms, ${DURATION_S}s, ` +
        `p95 budget ${P95_BUDGET}ms`
    : FLEET
      ? `fleet load test → ${BASE}\n  ${NODES} node agents, one beat / ${BEAT_INTERVAL_MS}ms, ` +
          `${USERS_PER_NODE} users per beat, ${DURATION_S}s (≈${beatsPerSec} beats/sec)`
      : `load test → ${BASE}\n  ${ADMINS} admin sessions, ` +
          `${WITH_HEARTBEATS ? NODES : 0} node agents, ${DURATION_S}s`,
);
if (!TOKEN && !FLEET) console.warn("  warning: no --token given; admin endpoints will 401.");
if (!TOKEN && POLLERS > 0)
  console.warn("  warning: no --token given; the feed GET is admin-gated, pollers will 401.");
if ((WITH_HEARTBEATS || FLEET || SCALE) && !SECRET) {
  console.warn("  warning: NODE_SHARED_SECRET unset; skipping heartbeats.");
}
if (GZIP) console.log("  uplink: gzip (Content-Encoding: gzip; HMAC over plaintext)");

// Preflight: fail loudly BEFORE a long run if the box isn't wired for scale, so
// a green latency table can't come from a mis-provisioned single-VPS panel.
if (ASSERT_SCALE) {
  const problems = checkRuntime(await fetchRuntime(), "preflight");
  if (problems.length) {
    console.error("\n=== scale preflight FAILED ===");
    for (const p of problems) console.error(`  ✗ ${p}`);
    console.error("\nRun the panel with `install.sh --profile scale` (postgres + redis + worker +\n" +
      "role=web drop-in), or pass --skip-scale-assert to measure latency only.");
    process.exit(2);
  }
  console.log("  scale preflight ✓ (postgres, redis, queue, feed source=shared)");
}

const workers = [];
if (!FLEET && !SCALE) for (let i = 0; i < ADMINS; i++) workers.push(adminSession(i));
if (WITH_HEARTBEATS || FLEET || SCALE) for (let i = 0; i < NODES; i++) workers.push(nodeAgent(i));
for (let i = 0; i < POLLERS; i++) workers.push(feedPoller(i));

await Promise.all(workers);
let failed = report();

// Post-run: the worker must have KEPT UP with the fleet — a queue that only
// grew, or a stale processing lag, means the sub-300ms reads were serving data
// the ingest pipeline never caught up to.
if (ASSERT_SCALE) {
  const problems = checkRuntime(await fetchRuntime(), "post-run");
  console.log("\n=== scale invariants (post-run) ===");
  if (problems.length) {
    for (const p of problems) console.log(`  ✗ ${p}`);
    failed = true;
  } else {
    console.log("  ✓ queue consuming, depth + lag within budget, feed served from shared mirror");
  }
}

process.exit(failed ? 1 : 0);
