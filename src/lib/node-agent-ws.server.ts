import { signBoth } from "@/lib/node-sig.server";
import { panelClientIdentity } from "@/lib/node-mtls.server";
import { getNodeBearer } from "@/lib/node-secret-vault.server";
import { getNodePin } from "@/routes/api/public/node-handshake";
import { certFingerprints } from "@/lib/node-cert-fingerprint";
import { getVerifiedCert } from "@/lib/node-grpc.server";
import { Agent as HttpsAgent } from "node:https";
import { getNodeSecret } from "./panel-security";
import { ownsNode, shardInfo } from "./fleet-shard.server";
import { isWorker, role } from "./runtime-flags.server";

/**
 * Server-side WebSocket client to connect the Panel to Node Agents.
 * This connects to the node's /rpc/ws endpoint to receive real-time deltas.
 *
 * OWNERSHIP: these sockets are stateful and live in a module-level Map, so
 * exactly ONE process may own them. That process is the worker (ROLE=worker,
 * or ROLE=all on a single-process install). A ROLE=web replica must never
 * open its own socket — with N web replicas that would mean N duplicate
 * connections per node agent and N× duplicate delta ingestion, with no
 * leader election to dedupe them. Web replicas receive the same data over
 * Redis pub/sub (src/lib/realtime.server.ts) after the worker ingests it.
 */

const connections = new Map<string, any>();
const backoff = new Map<string, number>();
const retries = new Map<string, ReturnType<typeof setTimeout>>();

function retryConnection(nodeId: string, agentUrl: string) {
  if (retries.has(nodeId)) return;
  const attempt = (backoff.get(nodeId) || 0) + 1;
  backoff.set(nodeId, attempt);
  retries.set(nodeId, setTimeout(() => {
    retries.delete(nodeId);
    void connectToNodeAgent(nodeId, agentUrl);
  }, Math.min(2000 * Math.pow(2, Math.min(attempt, 5)), 60000)));
}

/** True only in the process allowed to hold node-agent sockets. */
export function ownsNodeAgentSockets(): boolean {
  return isWorker();
}

/** Ownership of ONE node: role gate plus the deterministic shard gate. With
 *  PANEL_WORKER_SHARDS=1 (the default) this is identical to the role gate. */
export function ownsNodeAgentSocket(nodeId: string): boolean {
  return ownsNode(nodeId);
}

export async function connectToNodeAgent(nodeId: string, agentUrl: string) {
  if (!ownsNodeAgentSockets()) {
    console.log(`[WS] role=${role()} does not own node-agent sockets; skipping ${nodeId}`);
    return;
  }
  // Consulted on every attempt (including reconnects), so a future shard
  // rebalance drops sockets this process no longer owns.
  if (!ownsNodeAgentSocket(nodeId)) {
    const s = shardInfo();
    console.log(`[WS] node ${nodeId} belongs to another shard (this=${s.index}/${s.shards})`);
    return;
  }
  if (connections.has(nodeId)) return;
  const secret = getNodeSecret(nodeId);
  if (!secret) {
    console.warn(`[WS] No secret for ${nodeId}, skipping WS connection`);
    return;
  }


  try {
    const wsUrl = `${agentUrl.replace(/^http/, "ws")}/rpc/ws`;
    const identity = await panelClientIdentity(nodeId);
    const { default: WebSocket } = await import("ws");
    const pin = getNodePin(nodeId)?.fingerprint;
    if (!pin || !wsUrl.startsWith("wss://")) return;
    const trustedCert = getVerifiedCert(nodeId, pin);
    if (!trustedCert) {
      retryConnection(nodeId, agentUrl);
      return; // Never send auth headers before verifying the peer.
    }
    const ws = new WebSocket(wsUrl, {
      agent: new HttpsAgent({
        cert: identity.cert,
        key: identity.key,
        ca: trustedCert,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, certificate) => certificate.raw && certFingerprints(certificate.raw).includes(pin) ? undefined : new Error("Node certificate pin mismatch"),
      }),
      headers: {
        "User-Agent": "GRVPN-Vortexa-Master/1.0",
        ...(getNodeBearer(nodeId) ? { Authorization: `Bearer ${getNodeBearer(nodeId)}` } : {}),
      },
    });
    ws.on("upgrade", (response) => {
      const socket = response.socket as import("node:tls").TLSSocket;
      const peer = socket.getPeerCertificate();
      if (!peer.raw || !certFingerprints(peer.raw).includes(pin)) {
        ws.terminate();
      }
    });

    ws.onopen = () => {
      console.log(`[WS] Connected to agent: ${nodeId}`);
      backoff.delete(nodeId);
      // Send handshake
      const ts = Math.floor(Date.now() / 1000);
      const { sig256: sig, sig512 } = signBoth(secret, String(ts));
      ws.send(JSON.stringify({ ts, sig, sig512 }));
    };

    ws.onmessage = (event: any) => {
      try {
        const data = JSON.parse(event.data);
        if (data.event === "delta") {
          handleAgentDelta(nodeId, data.payload);
        }
      } catch (e) {
        console.error(`[WS] Error parsing message from ${nodeId}:`, e);
      }
    };

    ws.onclose = () => {
      connections.delete(nodeId);
      const attempt = (backoff.get(nodeId) || 0) + 1;
      backoff.set(nodeId, attempt);
      
      // Exponential backoff: 2s, 4s, 8s, 16s... capped at 60s
      const base = Math.min(2000 * Math.pow(2, attempt - 1), 60000);
      // Jitter: ±20%
      const jitter = base * 0.2 * (Math.random() * 2 - 1);
      const delay = Math.max(1000, base + jitter);
      
      console.log(`[WS] Disconnected from agent: ${nodeId}. Retrying in ${Math.round(delay/1000)}s (attempt ${attempt})`);
      setTimeout(() => connectToNodeAgent(nodeId, agentUrl), delay);
    };

    ws.onerror = (err: any) => {
      console.error(`[WS] Error on connection to ${nodeId}:`, err);
    };

    connections.set(nodeId, ws);
  } catch (err) {
    console.error(`[WS] Failed to connect to agent ${nodeId}:`, err);
    retryConnection(nodeId, agentUrl);
  }
}

function handleAgentDelta(_nodeId: string, _payload: any) {
  // ACCOUNTING IS NOT DONE HERE — do not resurrect it.
  //
  // This used to call ingestNodeDelta() with the agent's self-reported
  // per-user deltas. Those very same bytes arrive again in the signed
  // heartbeat as CUMULATIVE totals, which the panel diffs idempotently
  // against its own watermark. Booking the socket deltas too billed every
  // byte twice (and a reconnect/replay billed them again), which is why a
  // node read ~2x its users' real usage and kept climbing after a session
  // ended. The socket is a presence/liveness channel only.
}
