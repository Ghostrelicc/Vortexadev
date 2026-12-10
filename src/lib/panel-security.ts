// Centralised auth for panel↔node routes.
//
// Two invariants enforced here — every route uses these helpers, so there is
// exactly one policy for "who is this caller?" and no per-route fallback
// that silently opens the endpoint when a secret is missing.
//
//   1. verifyNodeHmac(request, rawBody, nodeId)
//      A signed node beat MUST match the node's HMAC key. Missing secret is
//      NOT an accept — it returns 401 (configRequired) so misconfigured deployments fail
//      loudly instead of accepting unsigned beats.
//
//   2. requireAdmin(request)
//      Panel admin routes require a valid HS256 JWT signed with JWT_SECRET.
//      Missing/default JWT_SECRET is NOT an accept — it returns 503.
//
// Both gates fail CLOSED (503) when their secret is missing. The only way to
// accept unauthenticated callers is the explicit opt-in
// GRVPN_ALLOW_INSECURE_DEV=1, which also logs a loud [SECURITY] warning. A
// deploy that merely forgets NODE_ENV=production stays locked down.
//
// Per-node secrets: NODE_SECRET_<SLUG> (upper-case, dashes → underscores)
// overrides NODE_SHARED_SECRET. So an operator can rotate one node's key
// without touching the fleet.

import { createHmac, timingSafeEqual } from "node:crypto";
import { verifyFromNode } from "@/lib/node-sig.server";
import { adminRequestIp, noteAdminIp } from "@/lib/admin-ip-guard";

const DEFAULT_JWT = "dev-secret-change-me";

/**
 * Token used for trusted server→server hops inside the panel (worker/web
 * pushing to /api/public/node-rpc). Prefers the explicit BOT_INTERNAL_TOKEN,
 * but falls back to a value derived from JWT_SECRET so a deployment that
 * simply never set BOT_INTERNAL_TOKEN (e.g. docker-compose) does not silently
 * 401 every remote node push. Both processes derive the same value because
 * they already must share JWT_SECRET.
 */
export function internalAuthToken(): string {
  const explicit = (process.env.BOT_INTERNAL_TOKEN || "").trim();
  if (explicit) return explicit;
  const jwtSecret = process.env.JWT_SECRET || "";
  if (!jwtSecret || jwtSecret === DEFAULT_JWT) return "";
  return createHmac("sha256", jwtSecret).update("panel-internal-rpc/v1").digest("hex");
}


export function nodeSecretEnvVar(nodeId: string): string {
  const slug = nodeId.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase();
  return `NODE_SECRET_${slug}`;
}

/** Look up the HMAC secret for a specific node. Per-node override wins over
 *  the fleet-wide NODE_SHARED_SECRET. Returns "" when nothing is configured. */
export function getNodeSecret(nodeId: string): string {
  return nodeSecretCandidates(nodeId)[0] || "";
}

/**
 * Every key accepted for a node's signed request, most specific first.
 *
 * Nodes bake the panel's NODE_SHARED_SECRET in at install time, so rotating it
 * (or mixing nodes from different panel generations) otherwise 401s every
 * already-installed node forever. NODE_SHARED_SECRETS / NODE_SHARED_SECRET_OLD
 * hold previous key(s) — comma or space separated — making rotation rolling.
 */
let learnedCache: { at: number; map: Record<string, string[]> } = { at: 0, map: {} };

function learnedNodeSecrets(): Record<string, string[]> {
  const now = Date.now();
  if (now - learnedCache.at < 5_000) return learnedCache.map;
  let map: Record<string, string[]> = {};
  try {
    const req = nodeFs();
    const dir = process.env.PANEL_STATE_DIR || "/etc/autoscript";
    const raw = req ? JSON.parse(req.readFileSync(`${dir}/node-secrets.json`, "utf8")) : {};
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const list = (Array.isArray(v) ? v : [v]).map((x) => String(x ?? "").trim()).filter(Boolean);
        if (list.length) map[k] = list;
      }
    }
  } catch {
    map = {};
  }
  learnedCache = { at: now, map };
  return map;
}

type FsLike = {
  readFileSync: (p: string, e: string) => string;
  writeFileSync: (p: string, d: string, o?: { mode?: number }) => void;
  renameSync: (a: string, b: string) => void;
  mkdirSync: (p: string, o?: { recursive?: boolean }) => void;
  chmodSync: (p: string, m: number) => void;
};

function nodeFs(): FsLike | undefined {
  return (globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } }).process?.getBuiltinModule?.("node:fs") as FsLike | undefined;
}

function writeLearned(map: Record<string, string[]>): boolean {
  const fs = nodeFs();
  if (!fs) return false;
  const dir = process.env.PANEL_STATE_DIR || "/etc/autoscript";
  const file = `${dir}/node-secrets.json`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(map, null, 2), { mode: 0o600 });
    fs.chmodSync(`${file}.tmp`, 0o600);
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    return false;
  }
  learnedCache = { at: Date.now(), map };
  return true;
}

export function rememberNodeSecret(nodeId: string, secret: string): boolean {
  learnedCache.at = 0;
  const map = { ...learnedNodeSecrets() };
  map[nodeId] = [secret, ...(map[nodeId] ?? []).filter((s) => s !== secret)].slice(0, 3);
  return writeLearned(map);
}

export function forgetOldNodeSecrets(nodeId: string, keep: string): boolean {
  learnedCache.at = 0;
  const map = { ...learnedNodeSecrets() };
  map[nodeId] = [keep];
  return writeLearned(map);
}

export function nodeSecretCandidates(nodeId: string): string[] {
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    for (const s of String(raw || "").split(/[,\s]+/)) if (s && !out.includes(s)) out.push(s);
  };
  if (nodeId) push(process.env[nodeSecretEnvVar(nodeId)]);
  const learned = nodeId ? learnedNodeSecrets()[nodeId] ?? [] : [];
  for (const k of learned) push(k);
  if (learned.length) return out;
  push(process.env.NODE_SHARED_SECRET);
  push(process.env.NODE_SHARED_SECRETS);
  push(process.env.NODE_SHARED_SECRET_OLD);
  return out;
}


/** True when at least the fleet-wide secret is configured. Individual nodes
 *  may still fail if their per-node override is unset AND there is no
 *  fleet-wide fallback. */
export function fleetSecretConfigured(): boolean {
  return Boolean(process.env.NODE_SHARED_SECRET);
}

export function jwtSecretConfigured(): boolean {
  const s = process.env.JWT_SECRET || "";
  return Boolean(s) && s !== DEFAULT_JWT;
}

/**
 * Whether an UNAUTHENTICATED request may be accepted when the corresponding
 * secret is missing.
 *
 * This MUST be an explicit, deliberate opt-in and is never inferred from
 * NODE_ENV. Tying "should I enforce authentication" to NODE_ENV — a variable
 * whose purpose everywhere else is build/perf tuning — means any deploy path
 * that forgets it (manual `node web-server.mjs`, a container, PM2, a rescue
 * shell) silently serves every admin route wide open with no error and no log
 * line. Absence of configuration must never imply insecure-by-default.
 *
 * Set GRVPN_ALLOW_INSECURE_DEV=1 to run an unauthenticated local preview.
 * Anything else — unset, "0", "true", empty — enforces auth and fails closed.
 */
function devBypassAllowed(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.GRVPN_ALLOW_INSECURE_DEV === "1";
}

/** Never let the bypass be silent: log loudly, once per process per gate. */
function warnInsecureBypass(gate: string): void {
  const gg = globalThis as unknown as { __grvpnInsecureWarned?: Set<string> };
  if (!gg.__grvpnInsecureWarned) gg.__grvpnInsecureWarned = new Set();
  if (gg.__grvpnInsecureWarned.has(gate)) return;
  gg.__grvpnInsecureWarned.add(gate);
  console.warn(
    `[SECURITY] GRVPN_ALLOW_INSECURE_DEV=1 — ${gate} is DISABLED. ` +
      "Requests are being accepted without credentials. " +
      "Never set this on a reachable/production panel.",
  );

}



function safeEqStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Signatures accepted recently, for single-use replay rejection. */
function seenSigs(): Map<string, number> {
  const gg = globalThis as unknown as { __nodeSigSeen?: Map<string, number> };
  if (!gg.__nodeSigSeen) gg.__nodeSigSeen = new Map();
  return gg.__nodeSigSeen;
}

/**
 * Verify an X-Timestamp / X-Signature pair for a request coming from a node.
 * Returns null on success, or a Response the caller should return immediately.
 *
 * FAIL-CLOSED: if neither a per-node key nor NODE_SHARED_SECRET is configured,
 * this returns 401 (configRequired) — it never accepts an unsigned beat unless
 * GRVPN_ALLOW_INSECURE_DEV=1 is explicitly set.
 */
export function verifyNodeHmac(
  request: Request,
  rawBody: string,
  nodeId: string,
): Response | null {
  const secret = getNodeSecret(nodeId);
  if (!secret) {
    // Only an explicit GRVPN_ALLOW_INSECURE_DEV=1 accepts an unsigned beat.
    if (devBypassAllowed()) {
      warnInsecureBypass("node heartbeat HMAC verification");
      return null;
    }
    // Still fails CLOSED, but as a 401 (not 5xx), mirroring requireAdmin: a
    // missing key is a configuration state, and 5xx replies get reported as a
    // crashed server route (the preview blanks on them).
    return new Response(
      JSON.stringify({
        ok: false,
        configRequired: true,
        error: "server misconfigured: NODE_SHARED_SECRET (or per-node override) not set",
      }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }
  const ts = request.headers.get("x-timestamp") || "";
  const sig256 = (request.headers.get("x-signature") || "").toLowerCase();
  const sig512 = (request.headers.get("x-signature-512") || "").toLowerCase();
  const sig = sig512 || sig256;
  if (!ts || !sig) return new Response("missing signature", { status: 401 });
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum)) return new Response("bad timestamp", { status: 401 });
  if (Math.abs(Date.now() / 1000 - tsNum) > 300) return new Response("stale request", { status: 401 });
  // HMAC-SHA512 when the node sends it (and required once it has); legacy
  // HMAC-SHA256 only for nodes that have not updated yet.
  const verdict = verifyFromNode(nodeId, secret, `${ts}.${rawBody}`, sig256, sig512);
  if (!verdict.ok) return new Response(verdict.reason || "bad signature", { status: 401 });

  const seen = seenSigs();
  const now = Date.now();
  if (seen.has(sig)) return new Response("replayed request", { status: 401 });
  seen.set(sig, now);
  if (seen.size > 5000) {
    for (const [k, at] of seen) if (now - at > 310_000) seen.delete(k);
  }
  return null;
}

/**
 * Whether the panel advertises that it accepts gzip-compressed request bodies.
 * The web front door (backend/web-server.mjs) inflates a `Content-Encoding:
 * gzip` request BEFORE the HMAC check, so the signature is always verified over
 * the decompressed plaintext. Node agents only start compressing once they have
 * seen this flag true in a beat/handshake reply; `PANEL_ACCEPT_GZIP=0` turns it
 * off and agents fall back to plaintext within one beat. Default: on.
 */
export function acceptsGzipUplink(): boolean {
  return !/^(0|false|off|no)$/i.test(String(process.env.PANEL_ACCEPT_GZIP ?? ""));
}

function b64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 ? "=".repeat(4 - (normalized.length % 4)) : "";
  return Buffer.from(normalized + pad, "base64");
}

/**
 * Admin gate for panel-side write endpoints (RPC proxy, force-repin, user-set).
 *
 * FAIL-CLOSED: a missing or default JWT_SECRET returns 503 unless
 * GRVPN_ALLOW_INSECURE_DEV=1 is explicitly set. The
 * previous behaviour ("no JWT_SECRET → allow") let anyone POST to admin routes
 * on any deployment that had not overridden the default.
 */
export function requireAdmin(request: Request): Response | null {
  const jwtSecret = process.env.JWT_SECRET || "";
  // The legacy FastAPI front door proxies only selected /api/panel/* requests
  // to this loopback-bound web process. Authenticate that trusted server hop
  // with BOT_INTERNAL_TOKEN so a valid panel session does not become a 401
  // merely because its browser JWT predates a service rebuild/key rotation.
  const configuredInternal = internalAuthToken();
  const suppliedInternal = request.headers.get("x-internal-token") || "";
  if (
    configuredInternal &&
    suppliedInternal &&
    safeEqStr(suppliedInternal, configuredInternal)
  ) {
    return null;
  }

  if (!jwtSecret || jwtSecret === DEFAULT_JWT) {
    // Only an explicit GRVPN_ALLOW_INSECURE_DEV=1 opens admin routes.
    if (devBypassAllowed()) {
      warnInsecureBypass("admin route authentication");
      return null;
    }
    // Still fails CLOSED, but as a 401 (not 5xx): a missing secret is a
    // configuration state, and 5xx responses get reported as crashed routes
    // and blank the panel via the error boundary.
    return new Response(
      JSON.stringify({
        ok: false,
        configRequired: true,
        error: "unauthorized: JWT_SECRET not set (or still at default) on the panel",
      }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }

  const cookie = request.headers.get("cookie") || "";
  const cookieToken = cookie
    .split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith("token="))
    ?.slice("token=".length);
  const authorization = request.headers.get("authorization");
  const token = authorization === null ? cookieToken : /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
  if (!token || token.length > 4096) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  const parts = token.split(".");
  if (parts.length !== 3) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  const [headerPart, payloadPart, sigPart] = parts;
  try {
    const header = JSON.parse(b64UrlDecode(headerPart).toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const expected = createHmac("sha256", jwtSecret)
      .update(`${headerPart}.${payloadPart}`)
      .digest("base64url");
    if (!safeEqStr(sigPart, expected)) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const payload = JSON.parse(b64UrlDecode(payloadPart).toString("utf8")) as { exp?: number; sub?: string };
    if (
      typeof payload.sub !== "string" ||
      !payload.sub.trim() ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return new Response(JSON.stringify({ ok: false, error: "session expired" }), { status: 401, headers: { "Content-Type": "application/json" } });
    }
    // Never let a device-limit ban firewall the address the admin works from.
    noteAdminIp(adminRequestIp(request));
    return null;
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
}
