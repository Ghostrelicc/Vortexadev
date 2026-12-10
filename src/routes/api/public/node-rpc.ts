// TLS-pinned panel → node RPC proxy.
//
// The browser fetch API can't skip CA validation or verify a self-signed
// cert by fingerprint, so panel-side RPC to a node's HTTPS agent goes
// through this server endpoint. It:
//
//   1. Looks up the node's pinned SHA-256 fingerprint from the handshake
//      map (populated when the node called /api/public/node-handshake).
//   2. Opens an HTTPS connection to the node ignoring the CA chain, then
//      manually compares the presented cert's SHA-256 to the pin. Any
//      mismatch aborts the request before writing a byte.
//   3. Forwards the caller-supplied bearer + JSON body to the node's
//      /rpc/<method> path and pipes the response back.
//
// Wire encryption ✓  •  cert pinning ✓  •  no key material in the browser.

import {
  METHOD_TIMEOUT_MS as SHARED_METHOD_TIMEOUT_MS,
  SERVER_DEFAULT_TIMEOUT_MS,
  methodTimeoutMs,
} from "@/lib/node-rpc-timeouts";
import { signBoth, verifyBoth, isSha512Latched } from "@/lib/node-sig.server";
import { createFileRoute } from "@tanstack/react-router";
import { panelClientIdentity, type PanelClientIdentity } from "@/lib/node-mtls.server";
import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { request as httpsRequest, Agent as HttpsAgent, type RequestOptions } from "node:https";
import { z } from "zod";
import { getNodePin, setNodePin } from "./node-handshake";
import { readSyncNodes } from "@/lib/node-sync.server";
import { resolveNodeFingerprintAsync } from "@/lib/node-pairing.server";
import { getNodeSecret, requireAdmin, fleetSecretConfigured } from "@/lib/panel-security";
import { getNodeBearer, setNodeBearer, SECRET_SENTINEL } from "@/lib/node-secret-vault.server";
import { certFingerprints } from "@/lib/node-cert-fingerprint";
import { PinnedHttpsAgent } from "@/lib/pinned-https-agent.server";
import { callNodeRpcHosts, nodeRpcHosts, retryableNodeRpcError } from "@/lib/node-rpc-endpoints";
import {
  GRPC_METHODS, grpcCall, grpcPortFor, grpcUnavailable, markGrpcHealthy,
  markGrpcUnavailable, getVerifiedCert, rememberCert,
} from "@/lib/node-grpc.server";


const RpcBody = z.object({
  nodeId: z.string().min(1).max(128),
  host: z.string().min(1).max(253),     // ip or panelDomain
  // Dialled when `host` does not resolve (DNS record missing/stale). Usually
  // the node's raw IP — without it a node whose domain stopped resolving looks
  // completely dead in the panel.
  fallbackHost: z.string().max(253).optional(),
  ip: z.string().max(253).optional(),
  port: z.number().int().min(1).max(65535),
  bearer: z.string().max(512).optional(),
  method: z.string().regex(/^[a-z0-9_.-]{1,64}$/i),
  payload: z.unknown().optional(),
  // Most calls are sub-second; package installs (xray upgrade/downgrade)
  // legitimately need minutes.
  timeoutMs: z.number().int().min(500).max(300000).optional(),

});

/**
 * Per-method deadlines.
 *
 * The old flat 6 s default silently killed every long RPC: a capacity
 * benchmark moves 50 MB down + 20 MB up, an agent update rebuilds a venv, and
 * a user purge touches three service planes. Those calls always came back as
 * "timeout after 6000ms", which the fleet UI showed as a failed benchmark /
 * degraded node even though the box was healthy.
 *
 * The benchmark deadlines are deliberately below EVERY proxy cap in front of
 * the panel — nginx's 60 s default proxy_read_timeout and Cloudflare's ~100 s.
 * A 90 s speedtest wait was above the 60 s one, so the connection was cut
 * upstream and the browser saw no response at all. The node now finishes
 * inside ~30 s (netbench TOTAL_BUDGET_SEC) and we wait 45 s.
 *
 * NOTE (do not "fix" these back up): status-style read-only methods (`ping`
 * and the unlisted default) intentionally use SHORT deadlines — 3 s / 5 s —
 * and are protected by the circuit breaker below. The panel polls them
 * constantly; a dead node used to hold a request open for 10-15 s each time,
 * which is what made the whole UI feel frozen. Long, user-triggered
 * operations (agent.update, node.rebuild, backup.*, xray.install) keep their
 * generous deadlines and are never breaker-blocked.
 */
// The table itself lives in src/lib/node-rpc-timeouts.ts so the browser client
// (nodeRpc) defaults its AbortController budget to the SAME per-method deadline
// this proxy enforces. They used to be two copies and drifted: the client's 16 s
// default aborted a 300 s `agent.update`.
const METHOD_TIMEOUT_MS = SHARED_METHOD_TIMEOUT_MS;

function timeoutFor(method: string, requested?: number): number {
  return methodTimeoutMs(method, requested, SERVER_DEFAULT_TIMEOUT_MS);
}


// ── Circuit breaker ────────────────────────────────────────────────────────
// Read-only status probes against an unreachable node used to burn a full TLS
// dial + timeout on every poll. After two consecutive failures we fast-fail
// for 45 s instead of opening another connection.
//
// IMPORTANT: the breaker only ever covers CHEAP status polls. `net.probe` and
// `node.health` used to share this counter, and they are exactly the calls a
// capacity benchmark makes slow (the uplink is saturated, so a probe can pass
// its 45 s deadline). Two of those turned into a 45 s cooldown on `ping`, and
// the fleet UI showed a perfectly healthy node as OFFLINE for the whole
// benchmark. Diagnostics must never be able to knock a node offline, so the
// breaker is now scoped per node AND per method, and only status polls are in
// the set.
const BREAKER_METHODS = new Set(["ping", "status", "xray.version"]);
const BREAKER_COOLDOWN_MS = 45_000;
const BREAKER_TRIP_AT = 2;

const breakerG = globalThis as unknown as {
  __nodeRpcBreaker?: Map<string, { failCount: number; cooldownUntil: number }>;
};
if (!breakerG.__nodeRpcBreaker) breakerG.__nodeRpcBreaker = new Map();
const breaker = breakerG.__nodeRpcBreaker;

const breakerKey = (nodeId: string, method: string) => `${nodeId}|${method.toLowerCase()}`;

function breakerBlocked(nodeId: string, method: string): boolean {
  if (!BREAKER_METHODS.has(method.toLowerCase())) return false;
  const e = breaker.get(breakerKey(nodeId, method));
  return !!e && e.failCount >= BREAKER_TRIP_AT && e.cooldownUntil > Date.now();
}

/** Any successful RPC proves the node is reachable — clear every counter. */
function breakerSuccess(nodeId: string): void {
  for (const key of breaker.keys()) {
    if (key.startsWith(`${nodeId}|`)) breaker.delete(key);
  }
}

function breakerFailure(nodeId: string, method: string): void {
  if (!BREAKER_METHODS.has(method.toLowerCase())) return;
  const key = breakerKey(nodeId, method);
  const e = breaker.get(key) ?? { failCount: 0, cooldownUntil: 0 };
  e.failCount += 1;
  if (e.failCount >= BREAKER_TRIP_AT) e.cooldownUntil = Date.now() + BREAKER_COOLDOWN_MS;
  breaker.set(key, e);
}


interface PinnedResult {
  status: number;
  body: string;
  presentedFingerprint: string;
  /** true when the node signed the response with the shared secret. */
  secretVerified: boolean;
}


// Keep-alive TLS pool, one https.Agent per node endpoint.
//
// Every panel→node RPC used to open a fresh TCP+TLS connection, so even a
// cheap `ping` paid a full handshake to a remote VPS. With keep-alive the
// second and later calls reuse an already-pin-verified socket.
//
// Because `secureConnect` only fires for NEW sockets, the fingerprint we
// presented on the first handshake is remembered per endpoint and reported for
// reused sockets too, so re-pin logic keeps working.
const poolG = globalThis as unknown as {
  __nodeRpcAgents?: Map<string, InstanceType<typeof HttpsAgent>>;
  __nodeRpcPresented?: Map<string, string>;
};
if (!poolG.__nodeRpcAgents) poolG.__nodeRpcAgents = new Map();
if (!poolG.__nodeRpcPresented) poolG.__nodeRpcPresented = new Map();

function agentFor(host: string, port: number, identity: PanelClientIdentity, pin: string): InstanceType<typeof HttpsAgent> {
  const key = `${host}:${port}:${pin}:${createHash("sha256").update(identity.cert).digest("hex")}`;
  let a = poolG.__nodeRpcAgents!.get(key);
  if (!a) {
    a = new PinnedHttpsAgent(pin, {
      cert: identity.cert,
      key: identity.key,
    });
    poolG.__nodeRpcAgents!.set(key, a);
  }
  return a;
}

async function pinnedPost(opts: {
  nodeId: string;
  host: string; port: number; path: string; bearer?: string;
  /** Missing pins fail closed; never probe with an account payload. */
  body: string; pinFingerprint: string | null; timeoutMs: number;
  /** Node's HMAC secret (per-node override or NODE_SHARED_SECRET fallback). */
  nodeSecret: string;
}): Promise<PinnedResult> {
  if (!opts.pinFingerprint) throw new Error("Node certificate pin required before sending RPC data");
  const expectedPin = opts.pinFingerprint;
  const identity = await panelClientIdentity(opts.nodeId);
  return new Promise((resolve, reject) => {
    const rpcHeaders: Record<string, string> = {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(opts.body).toString(),
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
    };
    const sharedSecret = opts.nodeSecret;
    if (sharedSecret) {
      const ts = String(Math.floor(Date.now() / 1000));
      rpcHeaders["x-timestamp"] = ts;
      const sigs = signBoth(sharedSecret, `${ts}.${opts.body}`);
      rpcHeaders["x-signature"] = sigs.sig256;
      rpcHeaders["x-signature-512"] = sigs.sig512;
    }

    const endpointKey = `${opts.host}:${opts.port}`;
    const reqOpts: RequestOptions = {
      host: opts.host,
      port: opts.port,
      path: opts.path,
      method: "POST",
      agent: agentFor(opts.host, opts.port, identity, expectedPin),
      // We do our own verification below — skip Node's CA + hostname checks
      // because the node uses a self-signed cert with no SAN.
      rejectUnauthorized: false,
      cert: identity.cert,
      key: identity.key,
      // servername controls SNI; harmless for IP-only nodes.
      servername: opts.host,
      // The control plane is IPv4-only. When a hostname has both A and AAAA
      // records, never let the runtime select the IPv6 address first.
      lookup: (hostname, _options, callback) => {
        dnsLookup(hostname, { family: 4, all: false }, (error, address) => {
          callback(error, address, 4);
        });
      },
      headers: rpcHeaders,
    };

    let presented = poolG.__nodeRpcPresented!.get(endpointKey) ?? "";



    const req = httpsRequest(reqOpts, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({
          status: res.statusCode || 0,
          body: raw.toString("utf8"),
          presentedFingerprint: presented,
          secretVerified: verifyNodeSignature(res.headers as Record<string, string | string[] | undefined>, raw, sharedSecret),
        });
      });
      res.on("error", reject);
    });

    req.setTimeout(opts.timeoutMs, () => {
      req.destroy(new Error(`timeout after ${opts.timeoutMs}ms`));
    });
    req.on("error", reject);

    req.on("socket", (socket) => {
      socket.on("secureConnect", () => {
        // node:tls TLSSocket — getPeerCertificate returns DER-derived info.
        const tlsSock = socket as unknown as { getPeerCertificate: (detailed?: boolean) => { raw?: Buffer } };
        const cert = tlsSock.getPeerCertificate(true);
        if (!cert || !cert.raw) {
          req.destroy(new Error("no peer certificate"));
          return;
        }
        // The node pins sha256 of its server.crt *file bytes* (handshake.py),
        // while we only get the DER back from TLS. PEM formatting differs
        // between OpenSSL versions (trailing newline, CRLF, 64 vs 76 col),
        // so compare the pin against every canonical encoding of this exact
        // certificate instead of a single guess — same key material, same
        // trust decision, no false "fingerprint mismatch".
        const candidates = certFingerprints(cert.raw);
        presented = candidates[0];
        poolG.__nodeRpcPresented!.set(endpointKey, presented);
        if (opts.pinFingerprint && !candidates.includes(opts.pinFingerprint)) {
          const fp = candidates[0];
          const err = new Error(`fingerprint mismatch (got ${fp.slice(0, 12)}…, pinned ${opts.pinFingerprint.slice(0, 12)}…)`) as Error & { actualFingerprint?: string; fingerprintCandidates?: string[] };
          err.actualFingerprint = fp;
          err.fingerprintCandidates = candidates;
          // Never keep a rejected socket in the pool.
          try { agentFor(opts.host, opts.port, identity, expectedPin).destroy(); } catch { /* noop */ }
          req.destroy(err);
          return;
        }

      });
    });

    req.write(opts.body);
    req.end();
  });
}

/**
 * The agent signs every response with the shared secret
 * (`x-node-signature` = HMAC(secret, "<ts>.<body>")). A valid signature proves
 * the peer holds the node secret, which is what actually authenticates the
 * node — the TLS cert is only a pin we can safely rotate once this passes.
 */
function verifyNodeSignature(
  headers: Record<string, string | string[] | undefined>,
  body: Buffer,
  secret: string,
): boolean {
  if (!secret) return false;
  const pick = (k: string) => {
    const v = headers[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const ts = pick("x-node-timestamp");
  const sig = pick("x-node-signature");
  const sig512 = pick("x-node-signature-512");
  if (!ts || !(sig || sig512)) return false;
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (!Number.isFinite(skew) || skew > 300) return false;
  return verifyBoth(secret, Buffer.concat([Buffer.from(`${ts}.`), body]), sig, sig512, false).ok;
}



// NOTE: the previous local isAdminRequest() lived here and defaulted to
// `return true` when JWT_SECRET was missing/default. That copy was a bypass
// waiting to be re-called. Admin auth for this route now comes exclusively
// from requireAdmin() in @/lib/panel-security, which fails closed with 503
// when the secret is not configured. Do not reintroduce a local variant.

// pemEncode/certFingerprints now live in @/lib/node-cert-fingerprint so the
// gRPC transport pins with the exact same rules as this HTTPS path.


async function handleRpc(request: Request): Promise<Response> {
        const denied = requireAdmin(request);
        if (denied) return denied;


        let parsed: z.infer<typeof RpcBody>;
        try {
          parsed = RpcBody.parse(await request.json());
        } catch (e) {
          return Response.json({ ok: false, error: (e as Error).message }, { status: 400 });
        }

        const nodeSecret = getNodeSecret(parsed.nodeId);
        if (!nodeSecret) {
          // Missing fleet/node secret is an expected configuration state (fresh
          // panel, secret not provisioned yet) — not a server fault. Returning
          // 5xx here made every probe look like a crashed route and blanked the
          // page via the error boundary. Report it as a soft, handled failure.
          return Response.json({
            ok: false,
            configRequired: true,
            error: `no secret for node "${parsed.nodeId}" — set NODE_SECRET_${parsed.nodeId.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()} or NODE_SHARED_SECRET on the panel`,
          }, { status: 200 });
        }


        // Fast-fail a node we already know is down, for status-style reads only.
        if (breakerBlocked(parsed.nodeId, parsed.method)) {
          return Response.json({
            ok: false, cached: true, error: "node unreachable (cooling down)",
          }, { status: 200 });
        }

        // Reserved control method: force-repin drops the stored pin so the

        // next real RPC call performs a fresh cert reconciliation. Operator
        // affordance for the case where a MitM briefly injected a bad pin
        // and we want to re-anchor from a trusted heartbeat right now.
        if (parsed.method === "_force_repin") {
          const { forceRepinNode } = await import("@/lib/node-repin.server");
          const out = await forceRepinNode(parsed.nodeId);
          return Response.json({ ok: true, node: { forgot: out.hadPin, ...out } });
        }

        // Single pairing resolver: in-memory pin → recent signed heartbeat →
        // mirrored registry row → durable store written by a sibling process.
        // The last step is what fixes "node not paired" on a panel whose web
        // and worker processes each hold their own pin table.
        const registryRow = readSyncNodes().find(
          (n) => n.uuid === parsed.nodeId || n.id === parsed.nodeId,
        );
        const resolvedFingerprint = await resolveNodeFingerprintAsync({
          nodeId: parsed.nodeId,
          nodeUuid: registryRow?.uuid,
          registryFingerprint: registryRow?.mTlsFingerprint,
          agentPort: parsed.port,
        });
        let pin = getNodePin(parsed.nodeId);
        if (resolvedFingerprint && !pin?.fingerprint) {
          // The resolver found the pin under one of this node's other names
          // (agent label vs panel row id). Re-key it here instead of telling
          // the operator a demonstrably online node is "waiting for handshake".
          setNodePin(parsed.nodeId, resolvedFingerprint, parsed.port, undefined, registryRow?.uuid);
          pin = getNodePin(parsed.nodeId);
        }

        if (!resolvedFingerprint || !pin?.fingerprint) {
          return Response.json({
            ok: false, error: "node not paired — waiting for handshake",
          }, { status: 409 });
        }


        const bodyStr = JSON.stringify(parsed.payload ?? {});
        // Phase 3: the agent bearer lives in the server-side vault, never in
        // the browser. A caller-supplied bearer is only honoured when nothing
        // is stored yet (first call right after install, before the registry
        // has been mirrored) — and the sentinel is never forwarded.
        const vaulted = getNodeBearer(parsed.nodeId);
        const supplied = parsed.bearer && parsed.bearer !== SECRET_SENTINEL ? parsed.bearer : "";
        if (!vaulted && supplied) setNodeBearer(parsed.nodeId, supplied);
        const bearer = vaulted || supplied || undefined;
        // Dial IPv4 endpoints only. Old node rows may still contain an IPv6
        // literal, but it must never be used for panel-to-node RPC.
        const hostCandidates = nodeRpcHosts(parsed.host, registryRow?.ip, parsed.fallbackHost, parsed.ip);
        if (hostCandidates.length === 0) {
          return Response.json({
            ok: false,
            error: "node RPC requires an IPv4 address or a hostname with an A record",
          }, { status: 400 });
        }
        const call = (fingerprint: string | null) =>
          callNodeRpcHosts(hostCandidates, (h) => pinnedPost({
                nodeId: parsed.nodeId,
                host: h,
                port: parsed.port,
                path: `/rpc/${parsed.method}`,
                bearer,
                body: bodyStr,
                pinFingerprint: fingerprint,
                timeoutMs: timeoutFor(parsed.method, parsed.timeoutMs),
                nodeSecret,
          }));

        if (parsed.method === "agent.rotate_key") {
          const { randomBytes } = await import("node:crypto");
          const { rememberNodeSecret, forgetOldNodeSecrets } = await import("@/lib/panel-security");
          const fresh = randomBytes(48).toString("base64url");
          const rotateBody = JSON.stringify({ secret: fresh });
          const dial = async (path: string, body: string, key: string) => {
            for (const h of hostCandidates) {
              try {
                return await pinnedPost({
                nodeId: parsed.nodeId,
                  host: h, port: parsed.port, path, bearer, body,
                  pinFingerprint: pin!.fingerprint, timeoutMs: 15_000, nodeSecret: key,
                });
              } catch (e) {
                if (!retryableNodeRpcError(e)) throw e;
              }
            }
            return null;
          };
          let first: PinnedResult | null = null;
          try {
            first = await dial("/rpc/agent.rotate_key", rotateBody, nodeSecret);
          } catch (e) {
            return Response.json({ ok: false, error: `node unreachable: ${(e as Error).message}` });
          }
          let ackBody: { ok?: boolean; ack?: string; ack512?: string } = {};
          try { ackBody = JSON.parse(first?.body || "{}"); } catch { ackBody = {}; }
          const ackOk = !!first && first.status >= 200 && first.status < 300 && ackBody.ok === true
            && verifyBoth(
              fresh,
              `rotate-ack:${parsed.nodeId}`,
              typeof ackBody.ack === "string" ? ackBody.ack : "",
              typeof ackBody.ack512 === "string" ? ackBody.ack512 : "",
              isSha512Latched(parsed.nodeId),
            ).ok;
          if (!ackOk) {
            return Response.json({ ok: false, error: "node did not confirm the new key; the old key is still active" });
          }
          if (!rememberNodeSecret(parsed.nodeId, fresh)) {
            return Response.json({ ok: false, error: "could not store the new key on the panel" });
          }
          let confirmed = false;
          for (let i = 0; i < 20 && !confirmed; i++) {
            await new Promise((r) => setTimeout(r, 1500));
            try {
              const probe = await dial("/rpc/node.health", "{}", fresh);
              confirmed = !!probe && probe.status >= 200 && probe.status < 300;
            } catch {
              confirmed = false;
            }
          }
          if (confirmed) forgetOldNodeSecrets(parsed.nodeId, fresh);
          return Response.json({
            ok: confirmed,
            rotated: true,
            confirmed,
            node: { ok: confirmed, nodeId: parsed.nodeId },
            error: confirmed ? undefined : "node accepted the key but has not answered with it yet; both keys stay valid until it does",
          });
        }

        // ── heavy calls ride gRPC (HTTP/2 + gzip) ───────────────────────────
        //
        // Only the bulk methods: an account push or a journald tail is where
        // JSON size and per-call TLS handshakes actually cost seconds. The
        // channel is pinned to the node's own certificate, which the panel
        // fetches through this very HTTPS path and accepts only when its hash
        // equals the stored pin, so gRPC inherits the same trust anchor.
        //
        // Any failure (old agent without a gRPC listener, blocked port,
        // unsigned reply) marks the endpoint and the call continues over
        // HTTPS, so this can never make a node look broken.
        const tryGrpc = async (): Promise<PinnedResult | null> => {
          if (!GRPC_METHODS.has(parsed.method.toLowerCase())) return null;
          const grpcPort = grpcPortFor(parsed.port);
          for (const h of hostCandidates) {
            if (grpcUnavailable(h, grpcPort)) continue;
            let caPem = getVerifiedCert(parsed.nodeId, pin!.fingerprint);
            if (!caPem) {
              try {
                const res = await pinnedPost({
                  nodeId: parsed.nodeId,
                  host: h, port: parsed.port, path: "/rpc/agent.cert", bearer,
                  body: "{}", pinFingerprint: pin!.fingerprint, timeoutMs: 10_000, nodeSecret,
                });
                const parsedCert = JSON.parse(res.body) as { ok?: boolean; pem?: string };
                if (res.secretVerified && parsedCert.pem
                  && rememberCert(parsed.nodeId, pin!.fingerprint, parsedCert.pem)) {
                  caPem = parsedCert.pem;
                }
              } catch { /* fall through to HTTPS */ }
            }
            if (!caPem) { markGrpcUnavailable(h, grpcPort); continue; }
            try {
              const r = await grpcCall({
                nodeId: parsed.nodeId, host: h, port: grpcPort,
                method: parsed.method, body: bodyStr, bearer, nodeSecret,
                timeoutMs: timeoutFor(parsed.method, parsed.timeoutMs), caPem,
              });
              // The HMAC on the reply is what authenticates the peer; an
              // unsigned answer is never accepted, we just use HTTPS instead.
              if (!r.secretVerified) throw new Error("unsigned gRPC reply");
              markGrpcHealthy(h, grpcPort);
              return {
                status: r.status, body: r.body,
                presentedFingerprint: pin!.fingerprint, secretVerified: true,
              };
            } catch {
              markGrpcUnavailable(h, grpcPort);
            }
          }
          return null;
        };


        try {
          let out = await tryGrpc().catch(() => null) ?? undefined;
          try {
            if (!out) out = await call(pin.fingerprint);
          } catch (e) {
            const err = e as Error & { actualFingerprint?: string; fingerprintCandidates?: string[] };
            const candidates = err.fingerprintCandidates ?? (err.actualFingerprint ? [err.actualFingerprint] : []);
            if (!candidates.length && !/fingerprint|certificate|TLS verification/i.test(err.message)) throw e;
            const detail = candidates[0] ? ` (peer offers ${candidates[0].slice(0, 12)}…, pinned ${pin.fingerprint.slice(0, 12)}…)` : "";
            throw new Error(
              `Node TLS verification failed${detail}; no RPC payload was sent to an untrusted peer. ` +
              `Verify the certificate before using Force re-pin for explicit re-enrollment.`,
            );
          }


          let node: unknown = null;
          try { node = JSON.parse(out.body); } catch { node = out.body; }
          const statusOk = out.status >= 200 && out.status < 300;
          const nodeOk = typeof node === "object" && node !== null && "ok" in node
            ? Boolean((node as { ok?: unknown }).ok)
            : true;
          // Reaching the node at all clears the breaker; an application-level
          // {ok:false} is a healthy node telling us something, not a dead one.
          breakerSuccess(parsed.nodeId);
          return Response.json({ ok: statusOk && nodeOk, status: out.status, node });
        } catch (e) {
          breakerFailure(parsed.nodeId, parsed.method);
          return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
        }


}

/**
 * Hard reply deadline.
 *
 * A dial that neither resolved nor rejected (DNS black-hole, half-open TLS
 * socket, an agent that accepts the connection and never answers) left this
 * route hanging until the edge cut the connection — the panel then saw "no
 * reply at all" instead of an error it could show. The route now always
 * answers with JSON: whichever finishes first, the RPC or the deadline.
 */
const REPLY_GRACE_MS = 5_000;
const MAX_REPLY_MS = 305_000;

export const Route = createFileRoute("/api/public/node-rpc")({
  server: {
    handlers: {
      // Opening this URL in a browser used to produce an empty page, which is
      // indistinguishable from "the endpoint is down". Answer explicitly.
      GET: async () =>
        Response.json(
          { ok: false, error: "method not allowed — POST a JSON RPC envelope to this endpoint" },
          { status: 405, headers: { allow: "POST, OPTIONS" } },
        ),
      OPTIONS: async () =>
        new Response(null, { status: 204, headers: { allow: "POST, OPTIONS" } }),
      POST: async ({ request }) => {
        // Every failure path below answers JSON — a bare throw here used to
        // surface as a text/plain "Internal Server Error" 500 in the browser.
        try {
        // Read the body once so both the handler and the deadline can use it.
        let raw = "";
        try {
          raw = await request.text();
        } catch {
          raw = "";
        }
        let hinted: { method?: unknown; timeoutMs?: unknown } = {};
        try {
          hinted = JSON.parse(raw || "{}");
        } catch {
          hinted = {};
        }
        const budget = Math.min(
          MAX_REPLY_MS,
          timeoutFor(
            typeof hinted.method === "string" ? hinted.method : "",
            typeof hinted.timeoutMs === "number" ? hinted.timeoutMs : undefined,
          ) + REPLY_GRACE_MS,
        );

        // Re-materialise the request so handleRpc can read the JSON body.
        // Only forward the headers handleRpc reads; copying hop-by-hop headers
        // (content-length/transfer-encoding from the edge) can make the
        // Request constructor throw.
        //
        // `x-internal-token` MUST survive the copy: worker/automation pushes
        // call this endpoint server-to-server with no browser cookie, and
        // requireAdmin() only accepts that internal token. Dropping it here
        // made every server-initiated push fail with a bare "unauthorized",
        // which the fleet UI surfaced as "saved for heartbeat (unauthorized)".
        const fwd = new Headers();
        for (const h of ["content-type", "authorization", "cookie", "x-panel-token", "x-internal-token", "x-forwarded-for", "cf-connecting-ip"]) {
          const v = request.headers.get(h);
          if (v) fwd.set(h, v);
        }
        if (!fwd.has("content-type")) fwd.set("content-type", "application/json");
        const cloned = new Request(request.url, { method: "POST", headers: fwd, body: raw });

        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<Response>((resolve) => {
          timer = setTimeout(
            () =>
              resolve(
                Response.json(
                  { ok: false, error: `no reply from node within ${budget}ms` },
                  { status: 200 },
                ),
              ),
            budget,
          );
        });

        try {
          return await Promise.race([handleRpc(cloned), deadline]);
        } catch (e) {
          // Never let an unexpected throw become an empty response.
          return Response.json(
            { ok: false, error: (e as Error)?.message || "rpc failed" },
            { status: 502 },
          );
        } finally {
          if (timer) clearTimeout(timer);
        }
        } catch (e) {
          return Response.json(
            { ok: false, error: (e as Error)?.message || "rpc failed" },
            { status: 502 },
          );
        }
      },
    },
  },
});

