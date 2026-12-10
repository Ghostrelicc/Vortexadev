// Deleting a node must leave nothing of that node behind: the panel row, every
// panel-local store keyed by node id, and the server-side snapshot (heartbeat,
// per-user ledger, TLS pin) all go at once.
//
// What survives on purpose: the traffic the node already carried. The server
// folds those bytes into the fleet archive before dropping the ledger, so the
// combined / per-protocol usage totals (and over-usage accounting) never fall
// when a node disappears.

import { clearNodeAlertsFor } from "./node-alerts-store";
import { purgeRequest } from "./usage-purge-request";
import { invalidateFeed, getUserTotals } from "./node-feed";
import { retireNodeHistory } from "./fleet-history-store";
import { protocolUsage, type ProtoUsage } from "./node-user-usage-store";
import { api } from "./api";


export type NodePurgeReport = {
  cleared: string[];
  server: { ok: boolean; detail: string; archivedBytes: number };
};

function editJson<T>(key: string, fn: (v: T) => T | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    const next = fn(JSON.parse(raw) as T);
    if (next === null) return false;
    localStorage.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** Drop a node id out of every panel-local record. */
function purgeLocal(nodeId: string): string[] {
  const cleared: string[] = [];
  const mark = (label: string, changed: boolean) => { if (changed) cleared.push(label); };

  // Simple nodeId-keyed maps.
  const maps: Array<[string, string]> = [
    ["grvpn.nodeHosts.v1", "host matrix"],
    ["grvpn.nodeHostEntries.v1", "host entries"],
    ["grvpn.nodeProtoRoots.v1", "protocol roots"],
    ["grvpn.nodeSlotDomains.v1", "slot domains"],
    ["grvpn.nodeSlotOpts.v1", "slot TLS options"],
    ["grvpn.node-push-status.v1", "push status"],
    ["grvpn.node-routing.v1", "routing overrides"],
    ["grvpn.nodeServices.v1", "services"],
    ["grvpn.zivpn.nodeCfg.v1", "ZIVPN config"],
    ["grvpn.node.bench.v1", "benchmarks"],
    ["grvpn.concurrency.history.v1", "concurrency history"],
    // NOTE: "gr.node.history.v2" is intentionally NOT dropped here — it is
    // moved into the retired-node archive below so fleet usage survives.

    ["grvpn.nodes.offlineNotified.v1", "offline alerts"],
  ];
  // Liveness alerts for a deleted node must vanish from the dashboard too.
  mark("liveness alerts", (() => { clearNodeAlertsFor(nodeId); return true; })());

  // Per-node keys that are whole localStorage entries, not map members
  // (live speedtest stream + its rolling history).
  mark("speed history", (() => {
    if (typeof window === "undefined") return false;
    let touched = false;
    for (const key of [`grvpn.nodeSpeed.v2.${nodeId}`, `grvpn.nodeSpeedHist.v2.${nodeId}`]) {
      try {
        if (localStorage.getItem(key) === null) continue;
        localStorage.removeItem(key);
        touched = true;
      } catch { /* storage disabled */ }
    }
    return touched;
  })());

  // Seen-event ids are namespaced by node id, so they must not survive it.
  mark("seen events", editJson<string[]>("grvpn.nodes.events.seen.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    const next = rows.filter((id) => !String(id).split(/[:|]/).includes(nodeId));
    return next.length === rows.length ? null : next;
  }));

  // Address profiles: only the per-node overrides belong to this node — the
  // global profiles are fleet-wide and stay.
  mark("address profile overrides", editJson<Record<string, any>>("grvpn.address-profiles.v1", (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    if (!v.overrides || v.overrides[nodeId] === undefined) return null;
    delete v.overrides[nodeId];
    return v;
  }));


  for (const [key, label] of maps) {
    mark(label, editJson<Record<string, unknown>>(key, (v) => {
      if (!v || typeof v !== "object" || v[nodeId] === undefined) return null;
      delete v[nodeId];
      return v;
    }));
  }

  // Hosts: per-node addresses and slot overrides.
  mark("hosts", editJson<Array<Record<string, any>>>("grvpn.hosts.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    let touched = false;
    const next = rows.map((h) => {
      const copy = { ...h };
      if (Array.isArray(copy.nodeIds) && copy.nodeIds.includes(nodeId)) {
        copy.nodeIds = copy.nodeIds.filter((n: string) => n !== nodeId);
        touched = true;
      }
      if (copy.perNode && copy.perNode[nodeId] !== undefined) { delete copy.perNode[nodeId]; touched = true; }
      if (copy.perSlot && copy.perSlot[nodeId] !== undefined) { delete copy.perSlot[nodeId]; touched = true; }
      return copy;
    });
    return touched ? next : null;
  }));

  // Address aliases scoped to this node only vanish with it.
  mark("address aliases", editJson<Array<Record<string, any>>>("grvpn.address-aliases.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    let touched = false;
    const next: Array<Record<string, any>> = [];
    for (const a of rows) {
      const ids: string[] = Array.isArray(a.nodeIds) ? a.nodeIds : [];
      if (!ids.includes(nodeId)) { next.push(a); continue; }
      touched = true;
      const nodeIds = ids.filter((n) => n !== nodeId);
      if (nodeIds.length === 0) continue; // existed only for this node
      next.push({ ...a, nodeIds });
    }
    return touched ? next : null;
  }));

  // Regions: node membership.
  mark("regions", editJson<Array<Record<string, any>>>("grvpn.regions.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    let touched = false;
    const next = rows.map((r) => {
      const ids: string[] = Array.isArray(r.nodeIds) ? r.nodeIds : [];
      if (!ids.includes(nodeId)) return r;
      touched = true;
      return { ...r, nodeIds: ids.filter((n) => n !== nodeId) };
    });
    return touched ? next : null;
  }));

  // Per-account node scope: forget this node everywhere. Critically, the
  // `restricted` flag on each account scope must NOT be touched here — an
  // account explicitly restricted to `[node-A]` that becomes `restricted:
  // true, nodes: []` after node-A is deleted is meaningful ("admin scoped
  // this account, current picks have expired"), and collapsing it back into
  // the flagless "all nodes" default would silently re-widen the account's
  // scope. See account-node-scope-store.ts for the two-state model.
  mark("account scopes", editJson<Record<string, any>>("grvpn.accountNodeScope.v1", (v) => {
    if (!v || typeof v !== "object") return null;
    let touched = false;
    for (const key of Object.keys(v)) {
      const s = v[key];
      if (!s || typeof s !== "object") continue;
      if (Array.isArray(s.nodes) && s.nodes.includes(nodeId)) {
        s.nodes = s.nodes.filter((n: string) => n !== nodeId);
        // Deliberately do NOT clear s.restricted here.
        touched = true;
      }
      for (const field of ["protoByNode", "transportsByNode", "hiddenByNode"]) {
        if (s[field] && s[field][nodeId] !== undefined) { delete s[field][nodeId]; touched = true; }
      }
    }
    return touched ? v : null;
  }));

  // Infra plans that had this node attached.
  mark("infra attachments", editJson<Array<Record<string, any>>>("grvpn.infra.providers.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    let touched = false;
    for (const p of rows) {
      for (const pl of Array.isArray(p.plans) ? p.plans : []) {
        if (Array.isArray(pl.nodeIds) && pl.nodeIds.includes(nodeId)) {
          pl.nodeIds = pl.nodeIds.filter((n: string) => n !== nodeId);
          touched = true;
        }
      }
    }
    return touched ? rows : null;
  }));

  // Audit trail for the node.
  mark("audit log", editJson<Array<Record<string, any>>>("grvpn.nodeAudit.v1", (rows) => {
    if (!Array.isArray(rows)) return null;
    // Keep the deletion record itself as the tombstone.
    const next = rows.filter((r) => r.nodeId !== nodeId || r.action === "node.delete");
    return next.length === rows.length ? null : next;
  }));

  return cleared;
}

/** Per-protocol split of the bytes this node's users moved, so the archive
 *  keeps the Xray / SSH / ZIVPN shape instead of dumping everything on Xray. */
async function protoSplitForNode(nodeId: string): Promise<ProtoUsage> {
  try {
    const [totals, accounts] = await Promise.all([
      getUserTotals(),
      api.accounts.list().catch(() => [] as Array<{ username?: string; loginUsername?: string; protocol?: string }>),
    ]);
    return protocolUsage(totals, accounts as any, nodeId);
  } catch {
    return { xray: 0, ssh: 0, zivpn: 0 };
  }
}

/** Tell the server to forget the node — its bytes move into the fleet archive. */
async function purgeServer(nodeId: string, split: ProtoUsage): Promise<NodePurgeReport["server"]> {
  try {
    const res = await purgeRequest({ nodeId, split });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; archivedBytes?: number };
    invalidateFeed();
    if (!res.ok || !j.ok) return { ok: false, detail: j.error || `HTTP ${res.status}`, archivedBytes: 0 };
    return { ok: true, detail: "server state cleared", archivedBytes: Number(j.archivedBytes ?? 0) };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", archivedBytes: 0 };
  }
}

/** Local edits are not enough: the same stores keep a server-side copy (the
 *  panel KV blob + the panel-state mirror). Without re-publishing the pruned
 *  value, the next poll or the next admin's browser hydrates the deleted
 *  node's hosts / roots / slots straight back in. */
async function republishServerCopies(): Promise<string[]> {
  if (typeof window === "undefined") return [];
  const done: string[] = [];
  // localStorage key -> panel KV key.
  const kvPairs: Array<[string, string]> = [
    ["grvpn.nodeHosts.v1", "nodeHosts.v1"],
    ["grvpn.nodeHostEntries.v1", "nodeHostEntries.v1"],
    ["grvpn.nodeProtoRoots.v1", "nodeProtoRoots.v1"],
    ["grvpn.nodeSlotDomains.v1", "nodeSlotDomains.v1"],
    ["grvpn.nodeSlotOpts.v1", "nodeSlotOpts.v1"],
    ["grvpn.address-profiles.v1", "addressProfiles.v1"],
  ];
  try {
    const { kvPut } = await import("./panel-kv");
    await Promise.all(
      kvPairs.map(async ([localKey, kvKey]) => {
        try {
          const raw = localStorage.getItem(localKey);
          if (raw === null) return;
          await kvPut(kvKey, JSON.parse(raw));
        } catch { /* unparseable / unauth */ }
      }),
    );
    done.push("server config copies");
  } catch { /* preview */ }
  // Push the pruned localStorage snapshot (config + live tiers) immediately
  // instead of waiting for the debounced flush a reload could outrun.
  try {
    const { flushPanelMirror } = await import("./panel-mirror");
    flushPanelMirror();
    done.push("panel mirror flushed");
  } catch { /* preview */ }
  return done;
}


/**
 * Wipe every trace of a node. Call AFTER `deleteNode()` removed the row so the
 * UI never re-creates the local records from a still-present node.
 */
export async function purgeNodeEverywhere(nodeId: string): Promise<NodePurgeReport> {
  // Read the protocol split BEFORE anything is deleted — afterwards the ledger
  // is gone and Xray / SSH / ZIVPN usage could no longer be told apart.
  const split = await protoSplitForNode(nodeId);

  // Archive first: this moves the node's hourly buckets and cumulative NIC
  // counters into the fleet-wide retired archive, then removes its own rows.
  const archivedNic = await retireNodeHistory(nodeId);
  const cleared = purgeLocal(nodeId);
  if (archivedNic.rxBytes + archivedNic.txBytes > 0) cleared.push("history archived");

  const server = await purgeServer(nodeId, split);
  // Per-account outbound overrides that pointed at this node would otherwise
  // linger and could be re-applied to a recycled node id.
  try {
    const { pruneOutboundScopes } = await import("./account-outbound-store");
    const { listNodes } = await import("./nodes-store");
    pruneOutboundScopes(listNodes().map((n) => n.id).filter((id) => id !== nodeId));
    cleared.push("outbound overrides");
  } catch { /* preview */ }
  // Last: publish the pruned local stores back to their server-side copies so
  // nothing rehydrates the node on the next poll / reload / other admin.
  cleared.push(...(await republishServerCopies()));
  return { cleared, server };

}
