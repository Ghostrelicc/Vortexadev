import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

import { requireAdmin } from "./lib/panel-security";
import { bootRuntime } from "./lib/runtime-boot.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as {
      unhandled?: unknown;
      error?: unknown;
      message?: unknown;
      status?: unknown;
    };
    // h3/nitro emit several shapes for the same swallowed SSR throw:
    //   {"unhandled":true,"message":"HTTPError"}
    //   {"error":true,"status":500,"unhandled":true}
    // Any 5xx JSON carrying `unhandled` or a bare `error: true` is an internal
    // failure, never a legitimate API payload — render the branded page.
    return payload.unhandled === true || payload.error === true;
  } catch {
    return false;
  }
}


async function handleForceRepinFallback(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (request.method !== "POST") return undefined;
  const match = stripMountPrefix(url.pathname).match(/^\/api\/nodes\/([^/]+)\/force-repin$/);
  if (!match) return undefined;

  const denied = requireAdmin(request);
  if (denied) return denied;

  const nodeId = decodeURIComponent(match[1]);
  const { forceRepinNode } = await import("./lib/node-repin.server");
  const out = await forceRepinNode(nodeId);
  return Response.json({
    ok: true,
    nodeId,
    hadPin: out.hadPin,
    message: out.hadPin
      ? "Pin, cached certificate and registry fingerprint cleared. The next signed heartbeat from this node re-anchors it."
      : "Nothing was pinned for this node; cached certificate and registry fingerprint cleared anyway.",
  });
}

// Same safety net as force-repin: if the file route doesn't resolve in a given
// build, the install dialog would silently get no key and emit a one-liner
// without `?k=`, which the installer answers with 404.
async function handleInstallKeyFallback(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (request.method !== "GET") return undefined;
  const match = stripMountPrefix(url.pathname).match(/^\/api\/nodes\/([^/]+)\/install-key$/);
  if (!match) return undefined;

  const denied = requireAdmin(request);
  if (denied) return denied;

  const id = decodeURIComponent(match[1]);
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/i.test(id)) return new Response("invalid node id", { status: 400 });

  const jwt = process.env.JWT_SECRET || "";
  const secret = jwt && jwt !== "dev-secret-change-me" ? jwt : process.env.NODE_SHARED_SECRET || "";
  if (!secret) return Response.json({ key: "", unsigned: true });
  const { createHmac } = await import("node:crypto");
  return Response.json({
    key: createHmac("sha256", secret).update(`install:${id}`).digest("hex").slice(0, 32),
  });
}

async function handleScopeReportFallback(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (request.method !== "GET") return undefined;
  const match = stripMountPrefix(url.pathname).match(/^\/api\/nodes\/([^/]+)\/scope-report$/);
  if (!match) return undefined;

  const denied = requireAdmin(request);
  if (denied) return denied;

  const id = decodeURIComponent(match[1]);
  const { findSyncNode, explainNodeUserSet, AccountSourceUnavailableError } = await import("./lib/node-sync.server");

  const node = findSyncNode(id);
  if (!node) return Response.json({ ok: false, detail: "unknown node" }, { status: 404 });

  try {
    const report = await explainNodeUserSet(node);
    const only = url.searchParams.get("only");
    const verdicts =
      only === "excluded"
        ? report.verdicts.filter((v: any) => !v.included)
        : only === "included"
          ? report.verdicts.filter((v: any) => v.included)
          : report.verdicts;
    return Response.json({ ok: true, ...report, verdicts });
  } catch (e) {
    if (e instanceof AccountSourceUnavailableError) {
      return Response.json(
        { ok: false, detail: "account source unavailable (agent /accounts did not answer)" },
        { status: 503 },
      );
    }
    throw e;
  }
}

// Same safety net as force-repin / install-key / scope-report: the all-time
// traffic totals feed the master node card, and when the file route fails to
// resolve in a given build every caller gets a 404 and the card shows 0 B.
// Older nginx configs (and the bare panel server) forward the request with
// the panel's mount prefix still attached — `/dash/api/...`. Accept both
// forms so the card never falls back to a 404 just because of the prefix.
function stripMountPrefix(pathname: string): string {
  if (pathname.startsWith("/api/") || pathname.startsWith("/_serverFn/")) return pathname;
  const m = pathname.match(/^\/[a-z0-9._~-]+(\/(?:api|_serverFn)\/.*)$/i);
  return m ? m[1] : pathname;
}

async function handleTrafficTotalsFallback(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (request.method !== "GET") return undefined;
  if (stripMountPrefix(url.pathname) !== "/api/traffic/totals") return undefined;

  const { panelTrafficBuckets } = await import("./routes/api/traffic");
  const nodeId = url.searchParams.get("nodeId");
  const buckets = panelTrafficBuckets("100y", nodeId);
  let rxBytes = 0;
  let txBytes = 0;
  let nicRxBytes = 0;
  let nicTxBytes = 0;
  for (const b of buckets) {
    rxBytes += b.rxBytes || 0;
    txBytes += b.txBytes || 0;
    nicRxBytes += b.nicRxBytes ?? 0;
    nicTxBytes += b.nicTxBytes ?? 0;
  }
  return Response.json(
    {
      rxBytes: nicRxBytes > 0 ? nicRxBytes : rxBytes,
      txBytes: nicTxBytes > 0 ? nicTxBytes : txBytes,
      vpnRxBytes: rxBytes,
      vpnTxBytes: txBytes,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

// nginx strips the /dash prefix before proxying, so SSR would render with no
// basepath while the browser hydrates with basepath "/dash" — a mismatch that
// throws "Invariant failed" during hydration and leaves a blank panel. Re-add
// the prefix to the request and publish it so src/router.tsx can build the
// router with the same basepath the browser will use.
async function getBasepathStore() {
  const g = globalThis as any;
  if (!g.__PANEL_BASEPATH_ALS) {
    const { AsyncLocalStorage } = await import("node:async_hooks");
    g.__PANEL_BASEPATH_ALS = new AsyncLocalStorage<string | undefined>();
  }
  return g.__PANEL_BASEPATH_ALS as {
    run: <T>(store: string | undefined, fn: () => T) => T;
  };
}

function forwardedPrefix(request: Request): string {
  const raw = (request.headers.get("x-forwarded-prefix") || "").trim().replace(/\/+$/, "");
  return /^\/[a-z0-9._~-]+$/i.test(raw) ? raw : "";
}

function withPrefix(request: Request, prefix: string): Request {
  const url = new URL(request.url);
  if (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) return request;
  url.pathname = `${prefix}${url.pathname}`;
  return new Request(url, request);
}

// Generic twin of the per-endpoint fallbacks above.
//
// When the panel is mounted under a path (e.g. /dash) and the reverse proxy
// forwards the request WITHOUT stripping that prefix and WITHOUT sending
// x-forwarded-prefix, every API call arrives as `/dash/api/...`. The file
// routes are registered at `/api/...`, so the router answered 404 for the
// whole API surface (force-repin, traffic totals, push-users, …).
// API routes never depend on the mount prefix, so strip it before dispatch.
function withApiPrefixStripped(request: Request): Request {
  const url = new URL(request.url);
  const stripped = stripMountPrefix(url.pathname);
  if (stripped === url.pathname) return request;
  url.pathname = stripped;
  return new Request(url, request);
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    // Idempotent: starts the queue consumer / scheduler / shared cache the
    // first time a request lands, so nothing runs at module scope.
    bootRuntime();

    const forceRepinFallback = await handleForceRepinFallback(request);
    if (forceRepinFallback) return forceRepinFallback;

    const installKeyFallback = await handleInstallKeyFallback(request);
    if (installKeyFallback) return installKeyFallback;

    const scopeReportFallback = await handleScopeReportFallback(request);
    if (scopeReportFallback) return scopeReportFallback;

    const trafficTotalsFallback = await handleTrafficTotalsFallback(request);
    if (trafficTotalsFallback) return trafficTotalsFallback;

    try {
      const prefix = forwardedPrefix(request);
      const handler = await getServerEntry();
      // API routes are registered at "/api/...", never under the mount prefix.
      // Running them inside the basepath store made the router match
      // "/api/traffic/totals" against basepath "/dash" and answer the SSR 404
      // page — that is why every /dash/api/... call 404'd behind nginx while
      // the same call at the root worked. Dispatch API requests prefix-free
      // and basepath-free.
      const apiRequest = withApiPrefixStripped(request);
      // Server functions live at "/_serverFn/..." regardless of the mount
      // prefix. Re-adding "/dash" to them made Start miss the server-fn
      // handler and fall through to the router, which answered every GET
      // server function with 406 "Only HTML requests are supported here".
      const apiPath = new URL(apiRequest.url).pathname;
      const isApi = apiPath.startsWith("/api/") || apiPath.startsWith("/_serverFn/");
      if (isApi) {
        return await normalizeCatastrophicSsrResponse(
          await handler.fetch(apiRequest, env, ctx),
        );
      }
      const run = async () => {
        const forwarded = prefix ? withPrefix(request, prefix) : request;
        const response = await handler.fetch(forwarded, env, ctx);
        return await normalizeCatastrophicSsrResponse(response);
      };
      if (!prefix) return await run();
      const als = await getBasepathStore();
      return await als.run(prefix, run);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};

