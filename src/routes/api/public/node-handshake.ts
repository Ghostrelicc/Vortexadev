// Signed handshake endpoint. Nodes POST their server cert fingerprint on
// install (and periodically thereafter) so the panel can pin them on
// subsequent RPC calls. Request must be HMAC-signed with the node's secret
// (NODE_SECRET_<slug> override, else NODE_SHARED_SECRET), same scheme as
// heartbeat.

import { createFileRoute } from "@tanstack/react-router";
import { verifyNodeHmac, requireAdmin, acceptsGzipUplink, getNodeSecret } from "@/lib/panel-security";
import { panelClientIdentity } from "@/lib/node-mtls.server";
import { signBoth } from "@/lib/node-sig.server";
import { persist } from "@/lib/panel-store.server";
import { mayEnrollPin } from "@/lib/node-pin-policy";

interface HandshakePayload {
  caps?: string[];
  nodeId?: string;
  /** Stable node identity minted on the box. See PinEntry.nodeUuid. */
  nodeUuid?: string;
  fingerprint?: string;         // sha256 hex of server cert PEM/DER
  agentPort?: number;
  version?: string;
}

interface PinEntry {
  /** The node's immutable uuid, reported by the agent. `nodeId` is a
   *  renameable, reusable label — record the uuid so the panel can later
   *  detect "same label, different box" and refuse to hand it the old
   *  ledger/pin. */
  nodeUuid?: string;
  fingerprint: string;
  agentPort: number;
  pairedAt: number;
  updatedAt: number;
  version: string;
}

// Module-level pin table. Task 1 mirrors every write to the panel-store
// persistence layer, so a process restart reloads pins from disk (when a
// durable driver is configured) instead of forcing every node to re-handshake.
// The exports below are the public read/write surface — call these, do NOT
// mutate `pins` directly.
const g = globalThis as unknown as { __nodePins?: Map<string, PinEntry> };
if (!g.__nodePins) g.__nodePins = new Map();
const pins = g.__nodePins;

export function getNodePin(nodeId: string): PinEntry | undefined {
  return pins.get(nodeId);
}

/** Find a pin after a node label has changed. Pins are stored under the label
 * reported during handshake, while panel RPC may already use the node's new
 * label. The stable UUID is the safe bridge between those two names. */
export function getNodePinByUuid(nodeUuid: string): PinEntry | undefined {
  const uuid = String(nodeUuid || "").trim();
  if (!uuid) return undefined;
  // An agent that identifies itself by its stable UUID stores the pin under
  // the UUID *as the key*, with no nodeUuid field on the entry. Scanning only
  // entry.nodeUuid missed exactly that case, so a genuinely pinned node kept
  // answering "not paired" to every panel-side push. Try the key first.
  const direct = pins.get(uuid);
  if (direct?.fingerprint) return direct;
  for (const entry of pins.values()) {
    if (entry.nodeUuid === uuid) return entry;
  }
  return undefined;
}

/**
 * Re-pin a node outside the handshake POST. Heartbeats carry the same
 * fingerprint, so a process that lost its in-memory pin table (cold start /
 * redeploy) recovers within one beat instead of failing every RPC with
 * "node not paired". Also called from node-heartbeat.ts's hydration path
 * to warm the pin table from disk at boot.
 */
export function setNodePin(
  nodeId: string,
  fingerprint: string,
  agentPort?: number,
  version?: string,
  nodeUuid?: string,
  restoreOnly = false,
): void {
  const fp = (fingerprint || "").toLowerCase();
  if (!nodeId || !/^[0-9a-f]{64}$/.test(fp)) return;
  const now = Date.now();
  const existing = pins.get(nodeId);
  if (!restoreOnly && !mayEnrollPin(existing?.fingerprint, fp)) return;
  const previous = existing;
  const entry: PinEntry = {
    nodeUuid: (nodeUuid || existing?.nodeUuid || "") || undefined,
    fingerprint: fp,
    agentPort: Number(agentPort) || existing?.agentPort || 0,
    pairedAt: existing?.pairedAt ?? now,
    updatedAt: now,
    version: version || existing?.version || "",
  };
  pins.set(nodeId, entry);
  persist.savePin(nodeId, entry);
  // Also file the pin under the node's stable uuid. rehydratePins() looks the
  // durable row up by BOTH the current label and the uuid; without this second
  // row a process that never received a beat (and whose label differs from the
  // one the agent reports, e.g. after a rename) could never rehydrate and every
  // RPC answered 409 "not paired" forever.
  if (entry.nodeUuid && entry.nodeUuid !== nodeId) {
    persist.savePin(entry.nodeUuid, entry);
  }
  // Boot hydration only restores the pin table; it must not fire a push for
  // every node while the rest of the panel state is still loading.
  if (!restoreOnly) reanchorAfterPin(nodeId, previous, entry);
}

/**
 * Everything "Force re-pin" used to do by hand, done automatically.
 *
 * A fresh install re-uses the node label but mints a NEW server certificate.
 * The pin above is updated, but the gRPC transport still holds the old
 * pin-verified certificate and the registry row still carries the old
 * `mTlsFingerprint`, so every push failed until an operator pressed
 * "Force re-pin". Drop both the moment the fingerprint actually changes.
 *
 * And when a node pairs for the FIRST time, immediately push its user set so
 * the accounts an operator already assigned land without another click — that
 * is the "queued for first heartbeat (node not paired yet)" reply becoming
 * real on its own.
 */
function reanchorAfterPin(nodeId: string, previous: PinEntry | undefined, entry: PinEntry): void {
  const prevFp = (previous?.fingerprint || "").toLowerCase();
  const changed = Boolean(prevFp) && prevFp !== entry.fingerprint;
  const firstPair = !prevFp;
  if (!changed && !firstPair) return;

  void (async () => {
    const keys = [nodeId, entry.nodeUuid].filter(
      (k, i, a): k is string => Boolean(k) && a.indexOf(k) === i,
    );
    if (changed) {
      try {
        const { forgetCerts } = await import("@/lib/node-grpc.server");
        for (const key of keys) forgetCerts(key);
      } catch {
        /* transport not loaded in this process */
      }
      try {
        const { findSyncNode, upsertSyncNode } = await import("@/lib/node-sync.server");
        for (const key of keys) {
          const row = findSyncNode(key);
          if (row && (row.mTlsFingerprint || "").toLowerCase() !== entry.fingerprint) {
            upsertSyncNode({ ...row, mTlsFingerprint: entry.fingerprint });
            break;
          }
        }
      } catch {
        /* memory-only store — the pin rewrite above is the decisive part */
      }
    }

    try {
      const { findSyncNode, pushUsersToNode } = await import("@/lib/node-sync.server");
      const row = keys.map((k) => findSyncNode(k)).find(Boolean);
      if (row) await pushUsersToNode(row);
    } catch {
      /* the node's next heartbeat still carries the mirrored user set */
    }
  })();
}


/** Forget a node completely: deleting a node must not leave its pin behind,
 *  otherwise a re-installed box with the same id inherits a stale pin.
 *
 *  The durable delete used to run ONLY when this process happened to hold the
 *  pin in memory. The panel runs web + worker, so a force-repin issued in the
 *  process that never saw the handshake deleted nothing at all and the node
 *  re-resolved the same stale fingerprint one call later — "force repin does
 *  nothing". Always purge the durable rows, under the label and under any uuid
 *  we can associate with it. */
export function deleteNodePin(nodeId: string, nodeUuid?: string): boolean {
  const entry = pins.get(nodeId);
  const had = pins.delete(nodeId);
  const keys = [nodeId, entry?.nodeUuid, nodeUuid]
    .map((k) => String(k ?? "").trim())
    .filter((k, i, a) => k && a.indexOf(k) === i);
  for (const key of keys) {
    pins.delete(key);
    try {
      persist.deletePin(key);
    } catch {
      /* no durable driver configured */
    }
  }
  return had || keys.length > 0;
}


export const Route = createFileRoute("/api/public/node-handshake")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rawBody = await request.text();
        let peekId = "";
        try { peekId = String((JSON.parse(rawBody) as { nodeId?: unknown })?.nodeId ?? ""); } catch { /* ignore */ }
        const bad = verifyNodeHmac(request, rawBody, peekId);
        if (bad) return bad;

        let body: HandshakePayload = {};
        try { body = JSON.parse(rawBody) as HandshakePayload; } catch { /* ignore */ }
        const fingerprint = (body.fingerprint || "").toLowerCase();
        if (!body.nodeId || !fingerprint || !/^[0-9a-f]{64}$/.test(fingerprint)) {
          return new Response(JSON.stringify({ ok: false, error: "missing/invalid fingerprint" }), {
            status: 400, headers: { "Content-Type": "application/json" },
          });
        }

        const now = Date.now();
        if (!mayEnrollPin(getNodePin(body.nodeId)?.fingerprint, fingerprint)) {
          return Response.json({ ok: false, error: "Node certificate changed; verify it before explicit re-enrollment" }, { status: 409 });
        }
        // Single write path: setNodePin() also drops the stale cached cert /
        // registry fingerprint when a re-installed box presents a new one, and
        // pushes the assigned accounts the first time the node pairs.
        setNodePin(
          body.nodeId,
          fingerprint,
          Number(body.agentPort) || undefined,
          body.version,
          String(body.nodeUuid || "").trim() || undefined,
        );
        const entry = pins.get(body.nodeId) as PinEntry;



        let enrollment: Record<string, string> = {};
        if (body.caps?.includes("mtls-client-pin")) {
          let identity;
          try {
            identity = await panelClientIdentity(body.nodeId);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.error(`[node-handshake] client identity for ${body.nodeId} failed: ${reason}`);
            return Response.json({ ok: false, error: `panel client identity unavailable: ${reason}` }, { status: 503 });
          }
          enrollment = { panelClientCert: identity.cert, panelClientCertSig512: signBoth(getNodeSecret(body.nodeId), `mtls:${body.nodeId}:${identity.cert}`).sig512 };
        }
        return Response.json({
          ok: true,
          ...enrollment,
          nodeId: body.nodeId,
          nodeUuid: entry.nodeUuid ?? null,
          fingerprint,
          acceptedAt: new Date(now).toISOString(),
          // Phase F: advertise gzip-uplink support at handshake time too, so a
          // freshly paired node can compress from its first full beat onward.
          acceptGzip: acceptsGzipUplink(),
        });
      },

      // Panel-side lookup so the browser can render "paired ✓" without
      // exposing the fingerprint (only whether one exists + when).
      // Admin-only: node ids, agent ports and versions are fleet topology,
      // not public information.
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const url = new URL(request.url);
        const nodeId = url.searchParams.get("nodeId") || "";
        const entry = pins.get(nodeId);
        if (!entry) return Response.json({ paired: false });

        return Response.json({
          paired: true,
          agentPort: entry.agentPort,
          pairedAt: entry.pairedAt,
          updatedAt: entry.updatedAt,
          version: entry.version,
        });
      },
    },
  },
});
