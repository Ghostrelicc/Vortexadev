import { panelClientIdentity, type PanelClientIdentity } from "@/lib/node-mtls.server";
import { signBoth, verifyBoth } from "@/lib/node-sig.server";
// gRPC (HTTP/2) transport for the heavy panel → node calls.
//
// WHY: every panel→node RPC used to be one HTTPS/1.1 POST per call. That is
// fine for `ping`, but the heavy control-plane calls — pushing a few thousand
// accounts (`users.apply` / `users.push`), pulling journald tails (`logs`),
// snapshotting a backup, exporting configs — ship hundreds of kilobytes of
// JSON, uncompressed, and cannot overlap on a single connection. On a remote
// VPS that is where the panel actually feels slow.
//
// gRPC fixes exactly that part:
//   · one long-lived HTTP/2 channel per node, so concurrent heavy calls
//     multiplex over the same TLS session instead of queueing behind
//     keep-alive sockets,
//   · gzip on the message frames in BOTH directions (JSON compresses ~8-12x),
//   · flow control + a real deadline propagated to the agent.
//
// Everything else is deliberately unchanged: the request is the SAME JSON
// body, signed with the SAME HMAC (`ts.body`) as the HTTPS path, the agent
// signs the response the same way, and the TLS cert is the SAME self-signed
// agent cert the panel already pins. This module is a transport, not a new
// security model, and any failure falls back to HTTPS in the caller.
//
// Cert pinning over gRPC: grpc-js only runs `checkServerIdentity` when
// `rejectUnauthorized` is true, and with it true a self-signed cert fails the
// chain check first. So instead of "accept anything then compare", the node's
// own certificate is used as the ONLY trust root (`ca`), which is chain-level
// pinning. The PEM is fetched through the already-pinned HTTPS channel and is
// only accepted when its hash equals the stored pin.
import { Client, Metadata, credentials, type ChannelCredentials } from "@grpc/grpc-js";

import { promises as dnsPromises } from "node:dns";
import { pemMatchesPin, sha256hex } from "./node-cert-fingerprint";

/** Generic envelope: one method, the RPC name travels in metadata. */
const GRPC_METHOD = "/grvpn.NodeControl/Call";

/** gzip — see CompressionAlgorithms in grpc-js. */
const GZIP = 2;

/**
 * Calls worth a gRPC channel. Cheap status polls stay on HTTPS: they are
 * single small round-trips where a channel would add no value, and keeping
 * them off gRPC means a node that cannot speak gRPC never looks unhealthy.
 */
export const GRPC_METHODS = new Set([
  "users.apply",
  "users.push",
  "logs",
  "logs.purge",
  "backup.snapshot",
  "backup.restore_latest",
  "cert.export",
  "node.config",
  "node.health",
  "traffic.reset",
  "firewall.apply",
  "system.tune",
]);

export interface GrpcResult {
  status: number;
  body: string;
  /** true when the agent signed the reply with the shared secret. */
  secretVerified: boolean;
}

type Cached = {
  clients: Map<string, Client>;
  /** nodeId|pin → verified agent certificate PEM */
  certs: Map<string, string>;
  /** host:port → epoch ms until which gRPC is considered unavailable */
  cooldown: Map<string, number>;
};

const g = globalThis as unknown as { __nodeGrpc?: Cached };
if (!g.__nodeGrpc) g.__nodeGrpc = { clients: new Map(), certs: new Map(), cooldown: new Map() };
const store = g.__nodeGrpc;

/** gRPC listens next to the HTTPS agent port (install.sh opens AGENT_PORT+1). */
export const grpcPortFor = (agentPort: number) => agentPort + 1;

const endpointKey = (host: string, port: number) => `${host}:${port}`;

/** A node that refused/blackholed the gRPC port is skipped for a while. */
export function grpcUnavailable(host: string, port: number): boolean {
  const until = store.cooldown.get(endpointKey(host, port)) ?? 0;
  return until > Date.now();
}

export function markGrpcUnavailable(host: string, port: number, ms = 600_000): void {
  store.cooldown.set(endpointKey(host, port), Date.now() + ms);
  const prefix = `${endpointKey(host, port)}|`;
  for (const [key, client] of store.clients) {
    if (!key.startsWith(prefix)) continue;
    try { client.close(); } catch { /* noop */ }
    store.clients.delete(key);
  }
}

export function markGrpcHealthy(host: string, port: number): void {
  store.cooldown.delete(endpointKey(host, port));
}

/** Cached agent certificate for a node, if one was already pin-verified. */
export function getVerifiedCert(nodeId: string, pin: string): string | null {
  return store.certs.get(`${nodeId}|${pin.toLowerCase()}`) ?? null;
}

/**
 * Remember a node's agent certificate — ONLY when its hash equals the pin the
 * panel already trusts. Returns false (and stores nothing) otherwise.
 */
export function rememberCert(nodeId: string, pin: string, pem: string): boolean {
  if (!pem.includes("BEGIN CERTIFICATE") || !/^[0-9a-f]{64}$/i.test(pin)) return false;
  if (!pemMatchesPin(pem, pin)) return false;
  store.certs.set(`${nodeId}|${pin.toLowerCase()}`, pem);
  return true;
}

/** Drop every cached certificate for a node (all pins). A force-repin must not
 *  leave the old, pin-verified cert behind, or the next call keeps talking to
 *  the box the operator is trying to re-anchor away from. */
export function forgetCerts(nodeId: string): number {
  let n = 0;
  for (const key of Array.from(store.certs.keys())) {
    if (key.startsWith(`${nodeId}|`)) {
      store.certs.delete(key);
      n += 1;
    }
  }
  return n;
}

function credentialsFor(caPem: string, identity: PanelClientIdentity): ChannelCredentials {
  // The agent cert is the only root we trust, so chain verification IS the
  // pin. Hostname/SAN verification is skipped on purpose: the cert is
  // self-signed with no SAN and nodes are dialled by IP.
  return credentials.createSsl(Buffer.from(caPem), Buffer.from(identity.key), Buffer.from(identity.cert), {
    checkServerIdentity: () => undefined,
  });
}

function clientFor(host: string, address: string, port: number, caPem: string, identity: PanelClientIdentity): Client {
  // The trust anchor is part of the identity of a channel: keying only by
  // host:port would hand a cached, already-trusted channel to a caller that
  // passed a DIFFERENT certificate, silently skipping the pin check.
  const key = `${endpointKey(host, port)}|${sha256hex(Buffer.from(caPem))}|${sha256hex(Buffer.from(identity.cert))}`;
  const existing = store.clients.get(key);
  if (existing) return existing;
  const client = new Client(`${address}:${port}`, credentialsFor(caPem, identity), {
    // JSON compresses very well; this is the whole point of the transport.
    "grpc.default_compression_algorithm": GZIP,
    // Account pushes for a big fleet are megabytes of JSON.
    "grpc.max_receive_message_length": 64 * 1024 * 1024,
    "grpc.max_send_message_length": 64 * 1024 * 1024,
    // Keep the channel warm between admin actions without hammering an idle
    // node, and notice a dead peer instead of hanging on a zombie socket.
    "grpc.keepalive_time_ms": 60_000,
    "grpc.keepalive_timeout_ms": 10_000,
    "grpc.keepalive_permit_without_calls": 1,
    // Self-signed, no SAN.
    "grpc.ssl_target_name_override": "grvpn-node",
    "grpc.default_authority": "grvpn-node",
  });
  store.clients.set(key, client);
  return client;
}


function verifyReply(meta: Metadata, body: Buffer, secret: string): boolean {
  if (!secret) return false;
  const pick = (k: string) => {
    const v = meta.get(k);
    return v.length ? String(v[0]) : "";
  };
  const ts = pick("x-node-timestamp");
  const sig = pick("x-node-signature");
  const sig512 = pick("x-node-signature-512");
  if (!ts || !(sig || sig512)) return false;
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (!Number.isFinite(skew) || skew > 300) return false;
  return verifyBoth(secret, Buffer.concat([Buffer.from(`${ts}.`), body]), sig, sig512, false).ok;
}

/** IPv4 only — the control plane never dials AAAA records. */
async function resolve4(host: string): Promise<string> {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;
  const { address } = await dnsPromises.lookup(host, { family: 4 });
  return address;
}

export async function grpcCall(opts: {
  nodeId: string;
  host: string;
  /** gRPC port (agent port + 1). */
  port: number;
  method: string;
  /** JSON body, identical to the HTTPS transport. */
  body: string;
  bearer?: string;
  nodeSecret: string;
  timeoutMs: number;
  /** Pin-verified agent certificate PEM. */
  caPem: string;
}): Promise<GrpcResult> {
  const address = await resolve4(opts.host);
  const identity = await panelClientIdentity(opts.nodeId);
  const client = clientFor(opts.host, address, opts.port, opts.caPem, identity);

  const meta = new Metadata();
  meta.set("x-rpc-method", opts.method);
  if (opts.bearer) meta.set("authorization", `Bearer ${opts.bearer}`);
  if (opts.nodeSecret) {
    const ts = String(Math.floor(Date.now() / 1000));
    meta.set("x-timestamp", ts);
    const sigs = signBoth(opts.nodeSecret, `${ts}.${opts.body}`);
    meta.set("x-signature", sigs.sig256);
    meta.set("x-signature-512", sigs.sig512);
  }

  const payload = Buffer.from(opts.body, "utf8");

  return new Promise<GrpcResult>((resolve, reject) => {
    let replyMeta = new Metadata();
    let value: Buffer | null = null;
    let failed: Error | null = null;
    let settled = false;
    const pickMeta = (m: Metadata | undefined) => {
      if (!m) return;
      for (const key of ["x-node-timestamp", "x-node-signature", "x-node-signature-512", "x-rpc-status"]) {
        const v = m.get(key);
        if (v.length && replyMeta.get(key).length === 0) replyMeta.set(key, String(v[0]));
      }
    };
    // grpc-js invokes the unary callback from its own internal 'status'
    // listener, so ours runs afterwards — settle there, once trailers (which
    // may carry the agent's response signature) are known.
    const settle = () => {
      if (settled) return;
      settled = true;
      if (failed || !value) {
        reject(failed ?? new Error("empty gRPC reply"));
        return;
      }
      const rawStatus = replyMeta.get("x-rpc-status");
      const status = rawStatus.length ? Number(rawStatus[0]) || 200 : 200;
      resolve({
        status,
        body: value.toString("utf8"),
        secretVerified: verifyReply(replyMeta, value, opts.nodeSecret),
      });
    };
    const call = client.makeUnaryRequest<Buffer, Buffer>(
      GRPC_METHOD,
      (b) => b,
      (b) => b,
      payload,
      meta,
      { deadline: Date.now() + opts.timeoutMs },
      (err, reply) => {
        failed = err ?? null;
        value = reply ?? null;
      },
    );
    call.on("metadata", pickMeta);
    call.on("status", (s) => { pickMeta(s.metadata); settle(); });
    call.on("error", (e: Error) => { failed = failed ?? e; settle(); });
  });
}