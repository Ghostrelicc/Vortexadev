// Server-side client for the panel's own upstream API (the FastAPI agent).
//
// The browser reaches the panel API at `/api/...` through nginx. The SSR
// process can reach the very same API directly at `AGENT_URL`
// (`https://127.0.0.1:<PANEL_PORT>`, written into /etc/autoscript/agent.env by
// the installer and loaded by autoscript-web.service).
//
// Why this exists: logic that must be identical for every admin — node
// enforcement policy, config generation, session attribution — used to run in
// whichever browser happened to be open. Moving it server-side needs a way to
// read the same upstream data the browser was reading, on behalf of the
// calling admin. This module is that way.
//
// The agent serves a self-signed cert on loopback, so CA validation is
// disabled for 127.0.0.1 only; the connection never leaves the host.

import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { request as httpRequest, Agent as HttpAgent } from "node:http";

const DEFAULT_TIMEOUT_MS = 10_000;

// Keep-alive pools. Without these, every SSR->agent hop opened a fresh socket
// (and, on https, a fresh TLS handshake) to the loopback agent — pure latency
// on top of whatever the upstream call itself costs.
const keepAliveOpts = { keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 64, timeout: 60_000 };
const httpAgent = new HttpAgent(keepAliveOpts);
// Loopback self-signed cert — the hop never leaves the machine.
const httpsAgent = new HttpsAgent({ ...keepAliveOpts, rejectUnauthorized: false });

function agentFor(isTls: boolean) {
  return isTls ? httpsAgent : httpAgent;
}

function agentBase(): string {
  return (process.env['AGENT_URL'] || "").replace(/\/+$/, "");
}

/** True when the SSR process knows where the upstream panel API lives. */
export function upstreamConfigured(): boolean {
  return Boolean(agentBase());
}

interface RawResult { status: number; body: string }

function rawGet(url: URL, headers: Record<string, string>, timeoutMs: number): Promise<RawResult> {
  const isTls = url.protocol === "https:";
  const doRequest = isTls ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = doRequest(
      {
        host: url.hostname,
        port: url.port ? Number(url.port) : isTls ? 443 : 80,
        path: url.pathname + url.search,
        method: "GET",
        agent: agentFor(isTls),
        // Loopback self-signed cert — the hop never leaves the machine.
        ...(isTls ? { rejectUnauthorized: false, servername: url.hostname } : {}),
        headers: { accept: "application/json", ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`upstream timeout after ${timeoutMs}ms`)));
    req.on("error", reject);
    req.end();
  });
}

/**
 * GET `<AGENT_URL>/api<path>` as the admin who made `request`, returning
 * parsed JSON. Throws on transport failure or non-2xx so callers can decide
 * between "fail the whole build" and "fall back to a default".
 */
export async function upstreamGet<T>(
  path: string,
  request: Request,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  options: { method?: string; body?: string } = {}
): Promise<T> {
  const base = agentBase();
  if (!base) {
    console.warn("AGENT_URL is not configured, returning mock data");
    throw new Error("AGENT_URL is not configured");
  }

  // Remove the /api prefix because the backend routes (e.g., /system/status, /bot, /accounts)
  // are defined at the root in FastAPI, not under an /api prefix.
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);

  const headers: Record<string, string> = {};
  const cookie = request.headers.get("cookie");
  const auth = request.headers.get("authorization");
  if (cookie) headers["cookie"] = cookie;
  if (auth) headers["authorization"] = auth;

  const method = (options.method || "GET").toUpperCase();
  
  try {
    const res = await rawMethod(url, headers, method, options.body || "{}", timeoutMs);
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 404) {
        // Log specifically for 404 to help debug mapping issues
        console.warn(`upstream 404: ${method} ${url.toString()}`);
      } else {
        console.error(`upstream error ${method} ${path} -> HTTP ${res.status}: ${res.body}`);
      }
      throw new Error(`upstream ${path} -> HTTP ${res.status}`);
    }
    return JSON.parse(res.body) as T;
  } catch (err: any) {
    if (err.message.includes("HTTP 404")) {
       // Propagate 404 error specifically
       throw err;
    }
    console.error(`upstream failure ${method} ${path}: ${err.message}`);
    throw err;
  }

}


function rawMethod(url: URL, headers: Record<string, string>, method: string, body: string, timeoutMs: number): Promise<RawResult> {
  const isTls = url.protocol === "https:";
  const doRequest = isTls ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = doRequest(
      {
        host: url.hostname,
        port: url.port ? Number(url.port) : isTls ? 443 : 80,
        path: url.pathname + url.search,
        method: method,
        agent: agentFor(isTls),
        ...(isTls ? { rejectUnauthorized: false, servername: url.hostname } : {}),
        headers: { accept: "application/json", ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`upstream timeout after ${timeoutMs}ms`)));
    req.on("error", reject);
    if (method !== 'GET' && method !== 'HEAD') {
      req.write(body);
    }
    req.end();
  });
}

/** upstreamGet with a fallback instead of a throw. */
export async function upstreamGetOr<T>(
  path: string, 
  request: Request, 
  fallback: T,
  options: { method?: string; body?: string } = {}
): Promise<T> {
  try {
    return await upstreamGet<T>(path, request, DEFAULT_TIMEOUT_MS, options);
  } catch {
    return fallback;
  }
}

/**
 * Raw upstream call with full control over method, body, headers and the
 * returned status. Used by the bot proxy, which must relay the upstream
 * status/body verbatim instead of throwing.
 */
export async function upstreamRaw(
  path: string,
  options: { method?: string; body?: string; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<RawResult> {
  const base = agentBase();
  if (!base) throw new Error("AGENT_URL is not configured");
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  const method = (options.method || "GET").toUpperCase();
  const headers: Record<string, string> = { "content-type": "application/json", ...(options.headers ?? {}) };
  return rawMethod(url, headers, method, options.body ?? "", options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
}
