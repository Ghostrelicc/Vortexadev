#!/usr/bin/env node
// Phase 4 — worker process.
//
// Deliberately NOT a second codebase: it boots the exact same built bundle as
// the web process, with PANEL_ROLE=worker. That role makes runtime-boot start
// the BullMQ consumer and the cron scheduler, and (in the panel's routing)
// keeps this process off the public nginx vhost — it binds loopback only.
//
// Why it still listens on a port: the bundle's runtime boots on first
// request, and a local health port lets systemd/`autoscript status` probe the
// worker exactly like the web service. The self-ping below is what performs
// that first boot, so the worker starts consuming without any external
// traffic.

import { createHmac } from "node:crypto";

process.env.PANEL_ROLE = process.env.PANEL_ROLE || "worker";
process.env.HOST = process.env.HOST || "127.0.0.1";
process.env.PORT = process.env.WORKER_INTERNAL_PORT || process.env.PORT || "3010";

const host = process.env.HOST;
const port = Number(process.env.PORT);
const jwtSecret = process.env.JWT_SECRET;
const internalToken = process.env.BOT_INTERNAL_TOKEN?.trim() ||
  (jwtSecret && jwtSecret !== "dev-secret-change-me"
    ? createHmac("sha256", jwtSecret).update("panel-internal-rpc/v1").digest("hex")
    : "");

await import("./web-server.mjs");

async function boot() {
  try {
    const res = await fetch(`http://${host}:${port}/api/status`, {
      headers: { "x-panel-worker": "1", "x-internal-token": internalToken },
      signal: AbortSignal.timeout(5_000),
    });
    await res.text();
    return res.ok;
  } catch {
    return false;
  }
}

// Retry until the HTTP server is accepting, then keep a slow heartbeat so a
// crashed-and-restarted runtime re-registers its processors.
let ready = false;
for (let i = 0; i < 30 && !ready; i += 1) {
  await new Promise((r) => setTimeout(r, 1_000));
  ready = await boot();
}
console.log(
  ready
    ? `[autoscript-worker] runtime booted (role=worker, port=${port})`
    : `[autoscript-worker] runtime did not answer on ${host}:${port}; will keep retrying`,
);
setInterval(boot, 60_000).unref?.();