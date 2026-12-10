#!/usr/bin/env node
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { createGzip, createBrotliCompress, constants as zlibConstants, gunzipSync } from "node:zlib";
import cluster from "node:cluster";
import os from "node:os";

const root = process.env.INSTALL_ROOT || "/opt/autoscript";
const port = Number(process.env.PORT || process.env.WEB_INTERNAL_PORT || 3000);
const host = process.env.HOST || "127.0.0.1";

const candidates = [
  `${root}/.output/server/index.mjs`,
  `${root}/dist/server/index.mjs`,
];
const entryPath = candidates.find((path) => existsSync(path));

if (!entryPath) {
  console.error("Autoscript web bundle not found. Run: autoscript update");
  process.exit(1);
}

const executionContext = {
  waitUntil(promise) {
    Promise.resolve(promise).catch((error) => console.error(error));
  },
  passThroughOnException() {},
};

function requestUrl(req) {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host || `${host}:${port}`;
  return `${proto}://${hostHeader}${req.url || "/"}`;
}

const COMPRESSIBLE = /^(application\/(json|javascript)|text\/|application\/xml|image\/svg)/i;
const MIN_COMPRESS_BYTES = 1024;

function pickEncoder(req, response) {
  const type = response.headers.get("content-type") || "";
  // Never compress an event stream: the encoder buffers frames, so the browser
  // receives nothing until the (endless) stream closes.
  if (/^text\/event-stream/i.test(type)) return null;
  if (!COMPRESSIBLE.test(type)) return null;

  if (response.headers.get("content-encoding")) return null;
  const len = Number(response.headers.get("content-length") || NaN);
  if (Number.isFinite(len) && len < MIN_COMPRESS_BYTES) return null;
  const accept = String(req.headers["accept-encoding"] || "");
  if (/\bbr\b/.test(accept)) {
    return {
      name: "br",
      stream: () => createBrotliCompress({
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        },
      }),
    };
  }
  if (/\bgzip\b/.test(accept)) return { name: "gzip", stream: () => createGzip({ level: 6 }) };
  return null;
}

// ── cache policy ──────────────────────────────────────────────────────────
// The stale-deploy bug: index.html names every hashed chunk, so if an edge
// cache keeps yesterday's HTML the browser asks origin for chunk hashes that
// no longer exist (404/500) and the panel never boots. Hashed assets are safe
// to cache forever (a new build = new filenames); the HTML entry never is.
const HASHED_ASSET = /\/assets\/[^/]*-[A-Za-z0-9_-]{8,}\.(?:js|mjs|css|woff2?|png|jpg|jpeg|svg|webp|avif|ico|map)$/;
const STATIC_UNHASHED = /\.(?:png|jpg|jpeg|svg|webp|avif|ico|gif|txt|webmanifest|json|woff2?)$/;

function cachePolicyFor(pathname, response) {
  const type = response.headers.get("content-type") || "";
  if (HASHED_ASSET.test(pathname)) return "public, max-age=31536000, immutable";
  if (/^text\/html/i.test(type)) return "no-store";
  if (pathname === "/" || pathname.endsWith("/index.html")) return "no-store";
  // Unhashed static files: short TTL so a renamed/missing file cannot stay
  // 404'd at the edge for days.
  if (STATIC_UNHASHED.test(pathname)) return "public, max-age=300, must-revalidate";
  return null;
}

function applyCacheHeaders(req, res, response) {
  let pathname = req.url || "/";
  const q = pathname.indexOf("?");
  if (q >= 0) pathname = pathname.slice(0, q);
  const policy = cachePolicyFor(pathname, response);
  if (!policy) return;
  res.setHeader("cache-control", policy);
  if (policy === "no-store") {
    res.removeHeader("etag");
    res.removeHeader("last-modified");
    res.setHeader("pragma", "no-cache");
  }
}

// ── short-body guard ────────────────────────────────────────────────────────
// A static file truncated on disk (an update that ran out of space) is still
// announced with the size recorded at build time. Ending such a response on a
// keep-alive socket left nginx and Cloudflare waiting forever for the missing
// bytes, so the browser sat on the page skeleton with no error. Cut the
// connection instead: the browser sees a failed chunk load and can recover,
// and the journal names the broken file.
function guardShortBody(source, response, req, res) {
  const declared = Number(response.headers.get("content-length") || NaN);
  if (!Number.isFinite(declared) || declared <= 0) return;
  let sent = 0;
  source.on("data", (chunk) => { sent += chunk.length; });
  // Registered before pipe(), so this runs before pipe() ends the response.
  source.on("end", () => {
    if (sent >= declared) return;
    console.error(
      `[web] truncated response for ${req.url}: ${sent} of ${declared} bytes. ` +
      "The built file on disk is incomplete (disk full during update?) — free space with `df -h`, then run the panel update again.",
    );
    res.on("error", () => {});
    res.destroy();
  });
}

function requestBody(req) {
  if (["GET", "HEAD"].includes(req.method || "GET")) return undefined;
  return Readable.toWeb(req);
}

// ── inbound request-body compression (opt-in, negotiated) ───────────────────
// Node agents may gzip their heartbeat body once the panel advertises
// `acceptGzip` (see beatAck / node-handshake). We inflate it HERE, at the front
// door, so every signed route (heartbeat, ssh-usage, handshake) receives the
// exact plaintext it signed over — the HMAC is verified on the decompressed
// bytes, unchanged. Dormant unless a request actually carries
// `Content-Encoding: gzip` (no browser sends that), so the default path stays
// byte-for-byte the old streaming behaviour. Both caps matter because inflate
// happens PRE-auth: bound the compressed input AND the inflated output so a
// forged gzip bomb can't exhaust memory before the signature is even checked.
const MAX_COMPRESSED_BODY = 4 * 1024 * 1024; // reject > 4 MB compressed
const MAX_INFLATED_BODY = 16 * 1024 * 1024; // gzip-bomb ceiling (gunzipSync throws past this)

async function readCappedBuffer(req, cap) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > cap) {
      const err = new Error("request body too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

// A short suffix on the boot log so a clustered fleet is legible in journald.
// Empty in single-process mode, so that log line stays byte-identical to before.
function procTag() {
  return cluster.isWorker ? ` (cluster worker ${cluster.worker?.id ?? "?"}, pid ${process.pid})` : "";
}

// ── the actual server ───────────────────────────────────────────────────────
// Imports the built bundle and serves it. Runs in a cluster worker when
// WEB_CLUSTER fans out, or inline in the sole process otherwise. The cluster
// PRIMARY never calls this — it must not import the bundle (that would boot a
// second copy of the in-memory runtime), it only supervises workers.
async function startServer() {
  const mod = await import(pathToFileURL(entryPath).href);
  const handler = mod.default?.fetch ? mod.default : mod.default ?? mod;

  // Nitro's real node-server preset starts its own HTTP server as a side-effect
  // and exports `{}`. In that case this launcher only needs to import it — and
  // because the bind happens inside the worker, Node's cluster module still
  // hands every worker a share of the same listen socket.
  if (typeof handler.fetch !== "function" && entryPath.includes("/.output/")) {
    console.log(`Autoscript web server started using ${entryPath}${procTag()}`);
    return;
  }

  if (typeof handler.fetch !== "function") {
    console.error(`Autoscript web bundle has no fetch handler: ${entryPath}`);
    process.exit(1);
  }

  // Admission control. Every inbound request drives a full server-side React
  // render inline, and this process is single-threaded unless WEB_CLUSTER is
  // on. Without a cap, a burst on a public page (e.g. /sub/<token>) queues
  // unbounded renders, pins the CPU and starves everything else on the box —
  // including sshd. Past the cap we fail fast with 503 instead of melting.
  const MAX_INFLIGHT = Math.max(4, Number(process.env.WEB_MAX_INFLIGHT || 64) || 64);
  // Long-lived SSE connections (/api/v2/stream) never "finish": counting them
  // as in-flight work permanently burned an admission slot per open tab, so
  // after a few reloads every normal API request was rejected/queued and the
  // panel looked frozen. They are metered on their own budget instead.
  const MAX_STREAMS = Math.max(8, Number(process.env.WEB_MAX_STREAMS || 128) || 128);
  let inflight = 0;
  let streams = 0;

  const server = createServer(async (req, res) => {
    const rawPath = (req.url || "/").split("?")[0];
    const isStream =
      rawPath === "/api/v2/stream" ||
      /\btext\/event-stream\b/i.test(String(req.headers["accept"] || ""));

    if (isStream ? streams >= MAX_STREAMS : inflight >= MAX_INFLIGHT) {
      res.statusCode = 503;
      res.setHeader("retry-after", "2");
      res.setHeader("content-type", "text/plain; charset=utf-8");
      return res.end("server busy\n");
    }
    if (isStream) streams++;
    else inflight++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (isStream) streams = Math.max(0, streams - 1);
      else inflight = Math.max(0, inflight - 1);
    };
    res.on("close", release);
    res.on("finish", release);

    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
        else if (value != null) headers.set(key, value);
      }

      // Inflate an opt-in gzipped request body before the app (and its HMAC
      // check) sees it. Only touches requests that explicitly opt in via
      // Content-Encoding: gzip; everything else keeps the raw streaming path.
      let body;
      const reqEnc = String(req.headers["content-encoding"] || "").toLowerCase();
      if (!["GET", "HEAD"].includes(req.method || "GET") && /\bgzip\b/.test(reqEnc)) {
        let inflated;
        try {
          const compressed = await readCappedBuffer(req, MAX_COMPRESSED_BODY);
          inflated = gunzipSync(compressed, { maxOutputLength: MAX_INFLATED_BODY });
        } catch (err) {
          res.statusCode = err && err.statusCode === 413 ? 413 : 400;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          return res.end(res.statusCode === 413 ? "request body too large\n" : "bad gzip body\n");
        }
        // The app must not think the body is still encoded, and the compressed
        // length must not shadow the real (inflated) one.
        headers.delete("content-encoding");
        headers.delete("content-length");
        body = inflated;
      } else {
        body = requestBody(req);
      }

      const request = new Request(requestUrl(req), {
        method: req.method,
        headers,
        body,
        duplex: "half",
      });

      const response = await handler.fetch(request, process.env, executionContext);
      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      applyCacheHeaders(req, res, response);
      if (!response.body) return res.end();

      // Compress JSON/text payloads over ~1KB. The panel's mirror snapshot is
      // highly repetitive JSON, so this is typically a 5-10x wire reduction and
      // the single biggest win for admins on slow links.
      const encoder = pickEncoder(req, response);
      const source = Readable.fromWeb(response.body);
      guardShortBody(source, response, req, res);
      if (!encoder) return source.pipe(res);

      res.setHeader("content-encoding", encoder.name);
      res.setHeader("vary", "accept-encoding");
      res.removeHeader("content-length");
      const enc = encoder.stream();
      enc.on("error", () => res.destroy());
      source.pipe(enc).pipe(res);
    } catch (error) {
      console.error(error);
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Autoscript web server error\n");
    }
  });

  // nginx keeps idle upstream sockets for 60s. Node's default is only 5s,
  // which lets nginx pick a socket that Node has already closed and makes the
  // next API request intermittently stall until the browser retries/reloads.
  // Keep the application side alive slightly longer than the proxy pool.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;

  if (cluster.isPrimary) {
    let draining = false;
    const drain = () => {
      if (draining) return;
      draining = true;
      server.close((error) => process.exit(error ? 1 : 0));
      server.closeIdleConnections();
      setTimeout(() => {
        server.closeAllConnections();
        process.exit(0);
      }, 10_000).unref();
    };
    process.on("SIGTERM", drain);
    process.on("SIGINT", drain);
  }

  server.listen(port, host, () => {
    console.log(`Autoscript web server listening on http://${host}:${port} using ${entryPath}${procTag()}`);
    // Boot the panel's 24/7 workers (account quota/expiry enforcement, node
    // registry sync) right away instead of on the first outside request, so a
    // panel nobody opens still enforces limits after a restart.
    setTimeout(() => {
      try {
        void Promise.resolve(
          handler.fetch(new Request(`http://127.0.0.1:${port}/api/public/panel-identity`), process.env, executionContext),
        ).catch(() => {});
      } catch { /* the first real request boots it instead */ }
    }, 1_000).unref?.();
  });
}

// ── multi-core (opt-in) ─────────────────────────────────────────────────────
// WEB_CLUSTER controls fan-out across CPU cores:
//   unset | 1 | 0 | off       → exactly one process (today's default, untouched)
//   auto | max                → os.cpus().length workers
//   <N>                       → N workers, clamped to the core count
// The kernel round-robins the shared listen socket across workers, so no request
// handling changes and one slow request can't head-of-line the others.
function desiredWorkers() {
  const raw = String(process.env.WEB_CLUSTER || "").trim().toLowerCase();
  if (!raw || raw === "1" || raw === "0" || raw === "off" || raw === "false" || raw === "no") return 1;
  const cores = Math.max(1, os.cpus?.().length || 1);
  if (raw === "auto" || raw === "max" || raw === "true" || raw === "yes") return cores;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.floor(n), cores);
}

// The empty-feed footgun. Each cluster worker has its OWN in-memory Maps, so
// fanning the web tier out is only correct once (a) heartbeat ingest is offloaded
// to the queue/worker — so no web worker runs processBeat — and (b) the feed is
// read from the shared Redis snapshot (feed-snapshot.server: publishSharedFeed /
// getSharedFeedBody). Without both, N workers would each serve their own blank or
// divergent fleet. If the prerequisites are missing we refuse to fan out and fall
// back to one process rather than silently serve garbage. This is plain JS with
// no access to runtime-flags.server.ts, so it reads the same env those flags read.
function clusterSafetyGate() {
  const queueOn = /^(1|true|on|yes)$/i.test(String(process.env.PANEL_QUEUE || ""));
  const redisOn = !!(process.env.PANEL_REDIS_URL || process.env.REDIS_URL);
  const role = String(process.env.PANEL_ROLE || process.env.ROLE || "all").toLowerCase();
  // The worker process owns the ingest Maps and runs processBeat; forking it
  // would run the accounting pipeline in N places. Never cluster a worker.
  if (role === "worker") return { ok: false, why: "role=worker must stay single (owns ingest)" };
  if (!queueOn) return { ok: false, why: "needs PANEL_QUEUE=1 (ingest still runs on the web loop)" };
  if (!redisOn) return { ok: false, why: "needs PANEL_REDIS_URL (no shared feed snapshot)" };
  return { ok: true };
}

const wanted = desiredWorkers();
let workers = wanted;
if (wanted > 1) {
  const gate = clusterSafetyGate();
  if (!gate.ok) {
    console.warn(
      `[web] WEB_CLUSTER=${process.env.WEB_CLUSTER} asked for ${wanted} workers, but scale ` +
      `prerequisites are not met (${gate.why}). Falling back to a single process to avoid ` +
      `serving blank/divergent fleet snapshots. Enable the scale stack (install --profile scale) ` +
      `to run multi-core.`,
    );
    workers = 1;
  }
}

if (workers > 1 && cluster.isPrimary) {
  console.log(`[web] cluster primary pid ${process.pid} forking ${workers} workers`);
  let shuttingDown = false;
  for (let i = 0; i < workers; i++) cluster.fork();
  // Keep the fleet at full width: respawn any worker that dies unexpectedly.
  cluster.on("exit", (worker, code, signal) => {
    if (shuttingDown) return;
    console.warn(`[web] worker pid ${worker.process.pid} exited (${signal || code}); respawning`);
    cluster.fork();
  });
  // Graceful drain: cluster.disconnect closes each worker's listener and lets
  // in-flight requests finish before the worker exits — no dropped connections.
  const drain = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[web] ${sig} → draining workers`);
    cluster.disconnect(() => process.exit(0));
    // Hard cap so one hung worker can't block shutdown past systemd's timeout.
    setTimeout(() => process.exit(0), 10_000).unref?.();
  };
  process.on("SIGTERM", () => drain("SIGTERM"));
  process.on("SIGINT", () => drain("SIGINT"));
} else {
  // Single process (default) OR a forked cluster worker: identical serve path.
  await startServer();
}
