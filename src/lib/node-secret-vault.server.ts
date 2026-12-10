// Server-only vault for per-node bearer secrets.
//
// Phase 3 of the Bug-6 fix. Until now the node registry blob (`nodes.v1`)
// round-tripped `bearerSecret` through the browser: every admin tab held the
// plaintext agent credential for every node in localStorage, and any XSS in
// the panel could exfiltrate the whole fleet in one read.
//
// Now:
//   • On PUT of `nodes.v1` the server lifts every non-empty `bearerSecret`
//     out of the blob into this vault (KV key `nodes.secrets.v1`) and stores
//     the registry with a sentinel in its place.
//   • On GET the blob is served with the sentinel — never the real secret.
//   • `/api/public/node-rpc` resolves the real bearer here by nodeId, so the
//     browser never needs to know it.
//
// The sentinel (not "") is deliberate: it tells the client "a secret exists
// server-side", so UI that shows "configured / not configured" still works,
// and a client write-back of the sentinel is understood as "keep what you
// have" rather than "clear it".

import { kvGet, kvPut } from "./panel-store.server";

/** Placeholder the client sees instead of a real bearer secret. */
export const SECRET_SENTINEL = "__stored__";

const VAULT_KEY = "nodes.secrets.v1";

type Vault = Record<string, { bearerSecret?: string }>;

function readVault(): Vault {
  const raw = kvGet(VAULT_KEY);
  return raw && typeof raw === "object" ? (raw as Vault) : {};
}

function writeVault(v: Vault): void {
  kvPut(VAULT_KEY, v);
}

/** True when the value is a real secret rather than the redaction sentinel. */
function isRealSecret(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v !== SECRET_SENTINEL;
}

interface RegistryRow { id?: unknown; bearerSecret?: unknown; [k: string]: unknown }

function rows(value: unknown): RegistryRow[] | null {
  return Array.isArray(value) ? (value as RegistryRow[]) : null;
}

/**
 * Split an incoming `nodes.v1` blob into (vault, redacted registry).
 *
 * Returns the value that should actually be persisted under `nodes.v1`.
 * Non-array payloads pass through untouched.
 */
export function stashNodeSecrets(value: unknown): unknown {
  const list = rows(value);
  if (!list) return value;

  const vault = readVault();
  let mutated = false;

  const redacted = list.map((row) => {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) return row;
    if (isRealSecret(row.bearerSecret)) {
      if (vault[id]?.bearerSecret !== row.bearerSecret) {
        vault[id] = { ...vault[id], bearerSecret: row.bearerSecret };
        mutated = true;
      }
      return { ...row, bearerSecret: SECRET_SENTINEL };
    }
    // Sentinel write-back: the client is echoing a redacted row, keep the
    // stored secret. An explicit "" from a client that never saw a secret
    // must not wipe the vault either — only deleteNodeSecret does that.
    if (vault[id]?.bearerSecret) return { ...row, bearerSecret: SECRET_SENTINEL };
    return row;
  });

  // Deliberately NO pruning here. A registry PUT is just "one browser tab's
  // snapshot"; a stale tab that omits a node used to silently delete that
  // node's bearer secret, after which every RPC to it authenticated with "" —
  // no users.apply landed and Xray/VLESS closed the connection right after the
  // WS upgrade. Secrets are removed only through deleteNodeSecret(), i.e. an
  // explicit node delete.

  if (mutated) writeVault(vault);
  return redacted;
}

/** Belt-and-braces: never serve a real bearer secret to a browser. */
export function redactNodeSecrets(value: unknown): unknown {
  const list = rows(value);
  if (!list) return value;
  return list.map((row) =>
    isRealSecret(row.bearerSecret) ? { ...row, bearerSecret: SECRET_SENTINEL } : row,
  );
}

/** Resolve the real bearer for a node. "" when none is stored. */
export function getNodeBearer(nodeId: string): string {
  if (!nodeId) return "";
  const stored = readVault()[nodeId]?.bearerSecret;
  return isRealSecret(stored) ? stored : "";
}

/** Record a secret learned server-side (install / handshake flows). */
export function setNodeBearer(nodeId: string, secret: string): void {
  if (!nodeId || !isRealSecret(secret)) return;
  const vault = readVault();
  vault[nodeId] = { ...vault[nodeId], bearerSecret: secret };
  writeVault(vault);
}

export function deleteNodeSecret(nodeId: string): void {
  if (!nodeId) return;
  const vault = readVault();
  if (!(nodeId in vault)) return;
  delete vault[nodeId];
  writeVault(vault);
}
