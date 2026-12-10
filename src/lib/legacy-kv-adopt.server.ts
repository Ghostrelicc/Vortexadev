// One-time handover of browser KV values that older panels saved in the
// FastAPI `settings` table.
//
// Until this release the VPS gateway answered single `/api/panel/kv/<key>`
// reads and writes from FastAPI's own table, while `/api/panel/kv-batch` and
// every server job used this process's `panel:kv:<key>` store. Admin edits
// saved through the single-key route therefore never reached the server
// store. Now that every KV request reaches this process, adopt what only the
// old table holds — once per key — without overwriting newer server values.

import { kvGet, kvPut } from "@/lib/panel-store.server";

/** Browser KV keys that were mirrored through the single-key route. */
export const LEGACY_KV_KEYS = [
  "nodes.v1",
  "nodes.deleted.v1",
  "accountScopes.v1",
  "nodeConfigs.v1",
  "accountConfigs.v1",
  "addressProfiles.v1",
  "accountOutbounds.v1",
  "nodeProtoRoots.v1",
  "nodeSlotDomains.v1",
  "nodeSlotOpts.v1",
  "nodeHosts.v1",
  "nodeHostEntries.v1",
  "ports",
] as const;

const DONE_KEY = "panel:kv:legacyKvAdopted.v1";
const LOCAL_NODE_ID = "local-01";

/** Admin-owned node fields a blank server value may take from the old copy. */
const NODE_FILL_FIELDS = [
  "vpnDomain", "panelDomain", "tag", "ip", "agentPort", "sshPort", "sshWsTlsPorts",
  "sshWsPlainPorts", "trafficLimitGiB", "providerId", "providerPlanId", "billingStartAt",
  "country", "city",
] as const;
/** Fields an admin edit carries; a newer edit in the old copy supplies them. */
const NODE_EDIT_FIELDS = [
  "vpnDomain", "panelDomain", "tag", "country", "city", "trafficLimitGiB",
  "sshPort", "sshWsTlsPorts", "sshWsPlainPorts", "providerId", "providerPlanId",
] as const;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isBlank = (v: unknown) =>
  v === undefined || v === null || v === "" || v === 0 || (Array.isArray(v) && v.length === 0);
const stamp = (v: unknown): number => {
  if (!isObj(v)) return 0;
  return Math.max(Number(v.adminEditedAt) || 0, Number(v.updatedAt) || 0);
};
const rowId = (v: unknown): string => (isObj(v) && typeof v.id === "string" ? v.id : "");

/** Newer stamped entry wins; without stamps the server copy is kept. */
function pickEntry(server: unknown, legacy: unknown): unknown {
  return stamp(legacy) > stamp(server) ? legacy : server;
}

function mergeRows(server: unknown[], legacy: unknown[]): unknown[] {
  if (!server.every((r) => rowId(r)) || !legacy.every((r) => rowId(r))) {
    return server.length ? server : legacy;
  }
  const out = [...server];
  const at = new Map(out.map((r, i) => [rowId(r), i]));
  for (const row of legacy) {
    const i = at.get(rowId(row));
    if (i === undefined) { at.set(rowId(row), out.length); out.push(row); }
    else out[i] = pickEntry(out[i], row);
  }
  return out;
}

function mergeNodeRow(server: Obj, legacy: Obj): Obj {
  const out: Obj = { ...server };
  for (const f of NODE_FILL_FIELDS) if (isBlank(out[f]) && !isBlank(legacy[f])) out[f] = legacy[f];
  if ((Number(legacy.adminEditedAt) || 0) > (Number(server.adminEditedAt) || 0)) {
    for (const f of NODE_EDIT_FIELDS) out[f] = legacy[f];
    out.adminEditedAt = legacy.adminEditedAt;
  }
  // Heartbeat facts (lastSeenAt, version, services, pin) stay server-owned.
  return out;
}

function mergeNodes(server: unknown, legacy: unknown[], isDeleted: (id: string) => boolean): unknown {
  const rows = Array.isArray(server) ? (server as unknown[]).filter(isObj) : [];
  const out = [...rows];
  const at = new Map(out.map((r, i) => [rowId(r), i]));
  for (const row of legacy) {
    if (!isObj(row) || !rowId(row)) continue;
    const id = rowId(row);
    const i = at.get(id);
    if (i !== undefined) out[i] = mergeNodeRow(out[i] as Obj, row);
    else if (!isDeleted(id)) { at.set(id, out.length); out.push(row); }
  }
  return out;
}

/**
 * Pure: the value to store for `key` given the server copy and the old
 * FastAPI copy. Returns `server` itself when nothing should change.
 */
export function adoptLegacyValue(
  key: string,
  server: unknown,
  legacy: unknown,
  opts: { isDeleted?: (id: string) => boolean } = {},
): unknown {
  if (legacy === null || legacy === undefined) return server;
  if (key === "nodes.v1") {
    if (!Array.isArray(legacy)) return server;
    return mergeNodes(server, legacy, opts.isDeleted ?? (() => false));
  }
  if (key === "nodes.deleted.v1") {
    if (!isObj(legacy)) return server;
    const out: Obj = isObj(server) ? { ...server } : {};
    // The panel's own node is permanent; an old tombstone must never hide it.
    for (const [id, at] of Object.entries(legacy)) if (id !== LOCAL_NODE_ID && !(id in out)) out[id] = at;
    return out;
  }
  if (server === null || server === undefined) return legacy;
  if (Array.isArray(server) && Array.isArray(legacy)) return mergeRows(server, legacy);
  if (isObj(server) && isObj(legacy)) {
    const out: Obj = { ...server };
    for (const [k, v] of Object.entries(legacy)) {
      if (!(k in out)) out[k] = v;
      else if (Array.isArray(out[k]) && Array.isArray(v)) out[k] = mergeRows(out[k] as unknown[], v);
      else if (isObj(out[k]) && isObj(v)) out[k] = pickEntry(out[k], v);
    }
    return out;
  }
  return server;
}

function same(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/** One pass. Returns true once every key was read from the agent. */
export async function runLegacyKvAdopt(): Promise<boolean> {
  const done = (isObj(kvGet(DONE_KEY)) ? kvGet(DONE_KEY) : {}) as Obj;
  const pending = LEGACY_KV_KEYS.filter((k) => !done[k]);
  if (!pending.length) return true;
  const { agentFetch, internalAgentCall } = await import("@/lib/fleet.server");
  const call = internalAgentCall();
  if (!call.internalToken) return false;
  const { isNodeTombstoned } = await import("@/lib/node-tombstone.server");
  const browserDeleted = kvGet("panel:kv:nodes.deleted.v1");
  const isDeleted = (id: string) =>
    id !== LOCAL_NODE_ID && ((isObj(browserDeleted) && !!browserDeleted[id]) || isNodeTombstoned(id));

  let allRead = true;
  const marks: Obj = { ...done };
  for (const key of pending) {
    // Internal path (no /api): answered by FastAPI's legacy handler.
    const res = await agentFetch<{ ok?: boolean; value?: unknown }>(call, `/panel/kv/${encodeURIComponent(key)}`);
    if (!res || res.ok !== true) { allRead = false; continue; }
    const server = kvGet(`panel:kv:${key}`);
    let next = adoptLegacyValue(key, server, res.value ?? null, { isDeleted });
    if (!same(next, server)) {
      if (key === "nodes.v1") {
        const { stashNodeSecrets } = await import("@/lib/node-secret-vault.server");
        next = stashNodeSecrets(next);
      }
      kvPut(`panel:kv:${key}`, next);
      if (key === "nodes.v1") {
        try {
          const { projectNodeRows } = await import("@/lib/db/registry-project.server");
          projectNodeRows(next);
        } catch { /* projection is best effort */ }
      }
      console.log(`[legacy-kv] adopted values for ${key} from the previous panel store`);
    }
    marks[key] = Date.now();
  }
  kvPut(DONE_KEY, marks);
  return allRead;
}

const g = globalThis as unknown as { __legacyKvAdoptTimer?: ReturnType<typeof setTimeout> };

/** Runs on installs with a separate FastAPI agent; retries until it answers. */
export function startLegacyKvAdopt(): void {
  if (g.__legacyKvAdoptTimer || !(process.env["AGENT_URL"] || "").trim()) return;
  let attempts = 0;
  const tick = async () => {
    attempts += 1;
    let finished = false;
    try { finished = await runLegacyKvAdopt(); }
    catch (err) { console.warn("[legacy-kv] pass failed:", err); }
    if (!finished && attempts < 40) {
      g.__legacyKvAdoptTimer = setTimeout(() => void tick(), 15_000);
      (g.__legacyKvAdoptTimer as unknown as { unref?: () => void }).unref?.();
    }
  };
  g.__legacyKvAdoptTimer = setTimeout(() => void tick(), 3_000);
  (g.__legacyKvAdoptTimer as unknown as { unref?: () => void }).unref?.();
}
