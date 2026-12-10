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

  deleteNodePin(id, row?.uuid);
  if (row?.uuid && row.uuid !== id) deleteNodePin(row.uuid, id);

  let certsDropped = 0;
  for (const key of [id, row?.id, row?.uuid]) {
    if (!key) continue;
    certsDropped += forgetCerts(key);
  }

  let registryCleared = false;
  if (row?.mTlsFingerprint) {
    try {
      upsertSyncNode({ ...row, mTlsFingerprint: "" });
      registryCleared = true;
    } catch {
      /* memory-only store — the pin delete above is still the decisive part */
    }
  }

  return { nodeId: id, hadPin, certsDropped, registryCleared };
}
