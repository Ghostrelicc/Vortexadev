/**
 * One place that performs a FULL force re-pin for a node.
 *
 * "Force re-pin" used to only drop the in-memory pin, so the very next call
 * re-resolved the same fingerprint from either the cached certificate or the
 * mirrored registry row — the operator pressed the button and nothing changed.
 * A real re-pin has to forget all three at once:
 *
 *   1. the durable/in-memory pin (under the label AND the uuid),
 *   2. the pin-verified certificate cached for the gRPC transport,
 *   3. the `mTlsFingerprint` mirrored on the registry row.
 */

import { deleteNodePin, getNodePin } from "@/routes/api/public/node-handshake";
import { forgetCerts } from "@/lib/node-grpc.server";
import { findSyncNode, upsertSyncNode } from "@/lib/node-sync.server";

export interface ForceRepinResult {
  nodeId: string;
  hadPin: boolean;
  certsDropped: number;
  registryCleared: boolean;
}

export async function forceRepinNode(nodeId: string): Promise<ForceRepinResult> {
  const id = String(nodeId ?? "").trim();
  const row = findSyncNode(id);
  const hadPin = Boolean(getNodePin(id)?.fingerprint || row?.mTlsFingerprint);

  const keys = new Set([id, row?.id, row?.uuid].filter((key): key is string => Boolean(key)));
  for (const key of keys) deleteNodePin(key, row?.uuid);

  let certsDropped = 0;
  for (const key of keys) {
    certsDropped += forgetCerts(key);
  }

  let registryCleared = false;
  if (row?.mTlsFingerprint) {
    try {
      upsertSyncNode(row, { clearFingerprint: true });
      registryCleared = true;
    } catch {
      /* memory-only store — the pin delete above is still the decisive part */
    }
  }

  return { nodeId: id, hadPin, certsDropped, registryCleared };
}
