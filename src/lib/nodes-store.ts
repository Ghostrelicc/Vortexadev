import { rpcFetch } from "@/lib/rpc-gate";
import { CLIENT_DEFAULT_TIMEOUT_MS, methodTimeoutMs } from "@/lib/node-rpc-timeouts";
// Phase-1 local store for the multi-node control plane.
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { accountKey } from "@/lib/account-identity";
import { newestSemver } from "@/lib/version-order";

// Storage model (Bug 0):
//   • SOURCE OF TRUTH = the server, at `/api/panel/kv/nodes.v1` (persisted in
//     panel-state.json / db.sqlite under the `panel:kv:nodes.v1` key, and
//     projected into `rel_nodes`). The panel installer seeds `local-01` there
//     directly, so a brand-new admin browser sees the fleet before any
//     heartbeat arrives.
//   • localStorage is only a synchronous cache in front of it. Every session
//     hydrates from the server on load / focus / every 30 s (hydrateFromServer)
//     and every local write is mirrored back, so two admins can never drift
//     into two different fleets.
// Never treat the localStorage snapshot as authoritative: writes made before
// the first hydration are queued (`__pendingPush`) and merged, never pushed.

export type NodeProtocol = "ssh" | "xray" | "zivpn";
/**
 * Optional protocols chosen per server at install time (and managed later from
 * the node page). They are not delivery planes of their own in `protocols`:
 * their accounts always name their servers explicitly.
 */
export type { AddonProtocol } from "./node-service-state";
import type { AddonProtocol } from "./node-service-state";
export const ADDON_PROTOCOLS: readonly AddonProtocol[] = ["wireguard", "amneziawg", "mtproto"];
export type XrayTransport =
  | "vless-tcp" | "vless-ws" | "vless-xhttp" | "vless-httpupgrade" | "vless-grpc" | "vless-reality-tcp" | "vless-reality-xhttp"
  | "vmess-tcp" | "vmess-ws" | "vmess-xhttp" | "vmess-httpupgrade" | "vmess-grpc"
  | "trojan-tcp" | "trojan-ws" | "trojan-xhttp" | "trojan-httpupgrade" | "trojan-grpc";
export type XhttpMode = "auto" | "packet-up" | "stream-up" | "stream-one";
/**
 * Admin-set node state.
 *   enabled     — normal, routes traffic, eligible for new accounts
 *   maintenance — reachable and monitored, but excluded from new assignments
 *   disabled    — off: services stopped, never selected
 */
export type NodeStatus = "enabled" | "maintenance" | "disabled";

export interface NodeRow {
  id: string;                // e.g. nl-ams-01 — human label, reusable after delete
  /**
   * Stable, random, never-reused primary key for state that accrues over time
   * (traffic/quota/sessions/TLS pins). Set once at creation via
   * crypto.randomUUID(); back-filled for legacy rows on first read. The panel
   * ships this on heartbeat handshake and every RPC so the server can detect a
   * recycled `id` (delete → recreate with same country/city/seq) and wipe the
   * stale keyed state before it can bleed into the fresh node.
   */
  uuid: string;
  country: string;           // ISO-2 e.g. "NL"
  city: string;              // slug e.g. "ams"
  seq: number;               // 1..n per country+city
  tag: string;               // free-form, e.g. "ams01"
  ip: string;
  panelDomain: string;       // e.g. ns-ams01-node.example.com
  vpnDomain: string;         // e.g. vpn.example.com or wildcard root
  agentPort: number;         // control-plane (master↔node RPC) port
  /** Public SSH daemon port; 22 when omitted by a legacy node. */
  sshPort?: number;
  /** Public nginx ports that expose the SSH-over-WebSocket bridge. */
  sshWsTlsPorts?: number[];
  sshWsPlainPorts?: number[];
  allowedPanelIps: string[]; // master/panel IPs allowed to reach agentPort; empty = open (not recommended)
  bearerSecret: string;      // set at install time
  mTlsFingerprint: string;   // pinned on first handshake
  protocols: NodeProtocol[];
  /** Optional protocols picked for the installer. Undefined on rows created
   *  before the choice existed — the installer then asks on the terminal. */
  addonProtocols?: AddonProtocol[];
  xrayTransports: XrayTransport[];
  xhttpMode: XhttpMode | XhttpMode[]; // legacy string OR multi-select
  trafficLimitGiB: number;   // 0 = unlimited
  trafficUsedBytes: number;
  status: NodeStatus;
  statusEditedAt?: number;
  lastSeenAt: number | null;
  /** Set when the node reported a fully completed install. null = installing. */
  installedAt?: number | null;
  /** Service planes the node reports as installed but NOT running (systemd). */
  downServices?: string[];
  lastError: string;
  version: string;
  isMaster: boolean;
  /**
   * Kept for install/readiness status. Account delivery is always explicit:
   * an account without a node assignment is not delivered anywhere.
   */
  provisioned?: boolean;
  createdAt: number;

  // Optional infra-provider attribution (added post-launch).
  providerId?: string;       // id from infra-providers-store
  providerPlanId?: string;   // plan id within provider
  billingStartAt?: number;   // epoch ms billing started (defaults to createdAt)
  deletedAt?: number;        // epoch ms soft-delete; past months stay billable
  /** Epoch ms of the newest admin edit. An older copy of the row (another tab,
   *  another browser, a background writer) never overrides newer admin values. */
  adminEditedAt?: number;
}

/** Small wrapper so we can shim crypto.randomUUID in older/SSR environments. */
function newUuid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch { /* fall through */ }
  // RFC 4122 v4 fallback — 122 bits of entropy, plenty for collision-avoidance.
  const rnd = (n: number) => {
    let s = "";
    for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  };
  return `${rnd(8)}-${rnd(4)}-4${rnd(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${rnd(3)}-${rnd(12)}`;
}


const KEY = "grvpn.nodes.v1";

// Bug 6 fix: the node registry — including per-node bearerSecret and
// mTlsFingerprint — used to live ONLY in the admin's browser localStorage.
// Two admins had two independent fleets; clearing browser data wiped every
// secret; and any XSS in the panel could exfiltrate the whole registry.
//
// Phase 1 mirrors the same JSON blob to `/api/panel/kv/nodes.v1` on the
// server, so:
//   - a fresh browser hydrates from the server on first load,
//   - every write is mirrored server-side (fire-and-forget),
//   - clearing browser data cannot lose the fleet.
// The synchronous localStorage API stays intact so the ~30 downstream
// consumers keep working unchanged. Redaction of secrets in the server
// response is a Phase-3 change; today's server just persists what the
// browser sends.
/** Fired on `window` once server-side fleet state replaces the local snapshot. */
export const NODES_HYDRATED = "grvpn:nodes-hydrated";
/** Fired on `window` whenever the local fleet registry is written. */
export const NODES_CHANGED = "grvpn:nodes-changed";
let __serverHydrated = false;
let __serverHydrating = false;
let __hydrateAttempts = 0;
let __hydrateRetry: number | undefined;
let __lastHydrateAt = 0;
/** Rows written before the server snapshot arrived; pushed after the merge. */
let __pendingPush: NodeRow[] | null = null;

/** Refresh the server copy at most this often on focus/pageshow/timer. */
const REHYDRATE_MS = 30_000;

/** Fields the admin owns. A blank/zero local value must never overwrite a
 *  stored server value — that is what made VPN/panel domains and the traffic
 *  limit come back empty after a browser restart. */
const ADMIN_FIELDS = [
  "vpnDomain", "sshPort", "sshWsTlsPorts", "sshWsPlainPorts", "panelDomain", "tag", "ip", "agentPort", "bearerSecret",
  "mTlsFingerprint", "trafficLimitGiB", "providerId", "providerPlanId",
  "billingStartAt", "country", "city", "seq", "uuid",
] as const;

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || v === "" || v === 0;
}

/** Admin-edited settings carried by `adminEditedAt`. Whichever copy holds the
 *  newer edit supplies all of them, including deliberate blanks. */
export const ADMIN_EDIT_FIELDS = [
  "vpnDomain", "panelDomain", "tag", "country", "city", "trafficLimitGiB",
  "sshPort", "sshWsTlsPorts", "sshWsPlainPorts", "providerId", "providerPlanId",
] as const;

/**
 * Merge one server row with the browser's row.
 *
 * Server is the source of truth for anything the browser does not currently
 * hold, and for backend-driven enforcement (`disabled` by the quota worker).
 * Local wins for fields the admin actually filled in this session.
 */
export function mergeNodeRow(remote: NodeRow, local: NodeRow): NodeRow {
  const out = { ...remote, ...local } as unknown as Record<string, unknown>;
  const r = remote as unknown as Record<string, unknown>;
  const l = local as unknown as Record<string, unknown>;
  for (const f of ADMIN_FIELDS) {
    if (isBlank(l[f]) && !isBlank(r[f])) out[f] = r[f];
  }
  // A stale browser copy must not undo a newer admin edit saved elsewhere:
  // that is how a freshly set node domain reverted after an update/reload.
  const remoteEdit = Number(r.adminEditedAt) || 0;
  const localEdit = Number(l.adminEditedAt) || 0;
  if (remoteEdit > localEdit) {
    for (const f of ADMIN_EDIT_FIELDS) out[f] = r[f];
    out.adminEditedAt = remoteEdit;
  }
  return finishMerge(out as unknown as NodeRow, remote, local);
}

const SEMVER = /^v?\d+\.\d+\.\d+/;
/** Newer real semver of two; without one, keeps whatever label is present. */
function newerVersion(a: string | undefined, b: string | undefined): string {
  if (SEMVER.test(String(a ?? "")) || SEMVER.test(String(b ?? ""))) return newestSemver(a, b);
  return a || b || "";
}

function finishMerge(out: NodeRow, remote: NodeRow, local: NodeRow): NodeRow {
  const fresh = (remote.lastSeenAt ?? 0) >= (local.lastSeenAt ?? 0) ? remote : local;
  out.lastSeenAt = fresh.lastSeenAt;
  out.downServices = fresh.downServices ?? [];
  // Install completion is one-way and the agent version only moves forward:
  // a browser copy saved before the install finished ("pending", no install
  // stamp) must never undo what the server already recorded.
  out.version = newerVersion(newerVersion(local.version, remote.version), fresh.version) || out.version;
  out.installedAt = remote.installedAt ?? local.installedAt ?? null;

  // Status is operator-owned. A heartbeat tells us that an agent still
  // responds, even when the operator stopped its VPN services.
  const statusIsNewer = (remote.statusEditedAt ?? 0) > (local.statusEditedAt ?? 0);
  const serverDisabled = remote.status === "disabled" &&
    (remote.statusEditedAt ?? 0) >= (local.statusEditedAt ?? 0);
  if (statusIsNewer || serverDisabled) {
    out.status = remote.status;
    out.statusEditedAt = remote.statusEditedAt;
    out.lastError = remote.lastError;
  }
  // The server flips installed, beating nodes to provisioned; a stale browser
  // copy must not flip them back.
  if (remote.provisioned === true) out.provisioned = true;
  return out;
}

export function mergeNodeLists(remote: NodeRow[], local: NodeRow[]): NodeRow[] {
  const gone = readDeleted();
  const byId = new Map<string, NodeRow>();
  for (const r of remote) if (r && r.id && !gone[r.id]) byId.set(r.id, r);
  for (const r of local) {
    if (!r || !r.id || gone[r.id]) continue;
    const prev = byId.get(r.id);
    byId.set(r.id, prev ? mergeNodeRow(prev, r) : r);
  }
  return [...byId.values()];
}

/**
 * Content comparison for the fleet registry. Order-insensitive (the merge map
 * can reshuffle rows without changing meaning) and value-based, so an
 * identical registry never triggers a PUT.
 */
function sameRegistry(a: NodeRow[], b: NodeRow[]): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const key = (r: NodeRow) => String((r as { id?: string })?.id ?? "");
  const sa = [...a].sort((x, y) => key(x).localeCompare(key(y)));
  const sb = [...b].sort((x, y) => key(x).localeCompare(key(y)));
  try {
    return JSON.stringify(sa) === JSON.stringify(sb);
  } catch {
    return false;
  }
}

function hydrateFromServer(force = false): Promise<void> {
  if (typeof window === "undefined" || __serverHydrating) return Promise.resolve();
  if (__serverHydrated && !force && Date.now() - __lastHydrateAt < REHYDRATE_MS) return Promise.resolve();
  const browser = window;
  if (__hydrateRetry !== undefined) {
    browser.clearTimeout?.(__hydrateRetry);
    __hydrateRetry = undefined;
  }
  __serverHydrating = true;
  __hydrateAttempts += 1;
  return (async () => {
    try {
      const { kvGet, kvPut } = await import("./panel-kv");
      const remote = await kvGet<NodeRow[]>("nodes.v1");
      if (typeof window === "undefined" || window !== browser) return;
      if (Array.isArray(remote)) {
        __serverHydrated = true;
        __lastHydrateAt = Date.now();
        let local: NodeRow[] = [];
        try { local = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { local = []; }
        if (__pendingPush) {
          local = mergeNodeLists(Array.isArray(local) ? local : [], __pendingPush);
          __pendingPush = null;
        }
        const mergedRows = mergeNodeLists(remote, Array.isArray(local) ? local : []);
        try { localStorage.setItem(KEY, JSON.stringify(mergedRows)); } catch { /* quota */ }
        invalidateNodesCache();
        // Only write back when the merge actually produced something the
        // server does not already have. Focus/pageshow/30s-tick hydration used
        // to PUT the whole registry every single time, which piled full-blob
        // writes onto a backend queue that was already the bottleneck.
        if (!sameRegistry(remote, mergedRows)) {
          void kvPut("nodes.v1", mergedRows);
        }
        // Hydration is async: a page that already rendered from an empty
        // snapshot (fresh browser, or the admin's first visit right after the
        // installer registered the local node) must be told to re-read.
        try { window.dispatchEvent(new CustomEvent(NODES_HYDRATED)); } catch { /* older browsers */ }
      }
    } catch { /* preview / unauth / offline — keep the local snapshot */ }
    finally {
      __serverHydrating = false;
      // Auth can settle after the route imports this module. Do not mark one
      // early 401/offline response as final, or a fresh browser stays empty
      // until a full reload even though the installer registered local-01.
      if (typeof window !== "undefined" && window === browser && !__serverHydrated && __hydrateAttempts < 12) {
        __hydrateRetry = browser.setTimeout?.(() => {
          __hydrateRetry = undefined;
          void hydrateFromServer(true);
        }, Math.min(30_000, 1_000 * __hydrateAttempts));
      }
    }
  })();
}

let __lastForcedRefresh = 0;
/** Re-read the server registry soon (throttled). Browsers never write
 *  heartbeat-derived node facts; the server does, and this pulls them in. */
export function refreshNodesFromServer(): void {
  if (typeof window === "undefined") return;
  const now = Date.now();
  if (now - __lastForcedRefresh < 5_000) return;
  __lastForcedRefresh = now;
  void hydrateFromServer(true);
}

/** True once the browser has seen the server's fleet registry. */
export function nodesHydrated(): boolean { return __serverHydrated; }

if (typeof window !== "undefined") {
  hydrateFromServer(true);
  window.addEventListener("focus", () => hydrateFromServer());
  window.addEventListener("pageshow", () => hydrateFromServer());
  if (typeof window.setInterval === "function") {
    window.setInterval(() => hydrateFromServer(), REHYDRATE_MS);
  }

}


// --- deleted-node tombstones ----------------------------------------------
//
// A deleted node's agent keeps running and keeps heartbeating, and the server
// snapshot can still hold a beat for a second or two. Without a local record
// of the delete, the discovery loop (and the server hydrate/merge below)
// re-created the row immediately — the "deleted node keeps coming back" bug.
// The key is panel-namespaced, so it mirrors to the server and every admin
// browser agrees on which ids are gone.
const DELETED_KEY = "grvpn.nodes.deleted.v1";

function readDeleted(): Record<string, number> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = JSON.parse(localStorage.getItem(DELETED_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, number>) : {};
  } catch { return {}; }
}

function writeDeleted(map: Record<string, number>): void {
  __listCache = null;
  try { localStorage.setItem(DELETED_KEY, JSON.stringify(map)); } catch { /* quota */ }
  // Mirror the tombstones server-side. The registry guard
  // (node-registry-guard.server.ts) restores any node a stale tab omits, so a
  // real delete has to be an explicit signal rather than an omission.
  if (typeof window !== "undefined") {
    void import("./panel-kv")
      .then(({ kvPut }) => kvPut("nodes.deleted.v1", map))
      .catch(() => { /* offline — local snapshot still hides the row */ });
  }
}

/** True while the panel considers this node id deleted. */
export function isNodeDeleted(id: string): boolean {
  return !!readDeleted()[id];
}

export function listDeletedNodeIds(): string[] {
  return Object.keys(readDeleted());
}

/** Record a delete. */
export function markNodeDeleted(id: string): void {
  if (!id) return;
  const map = readDeleted();
  map[id] = Date.now();
  writeDeleted(map);
}

/** Un-delete: the admin re-added (or re-installed) this id. */
export function unmarkNodeDeleted(id: string): void {
  const map = readDeleted();
  if (!map[id]) return;
  delete map[id];
  writeDeleted(map);
}

function read(): NodeRow[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    // Never surface a row for an id the admin deleted, whatever re-introduced
    // it (stale server blob, another tab, a live heartbeat).
    const gone = readDeleted();
    if (Object.keys(gone).length) {
      const kept = (arr as NodeRow[]).filter((r) => !r || !gone[r.id]);
      if (kept.length !== arr.length) {
        try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* quota */ }
        arr.length = 0;
        arr.push(...kept);
      }
    }
    // Back-fill fields added after initial ship.
    let migrated = false;
    const out = (arr as NodeRow[]).map((r) => {
      // Pre-uuid rows: mint a stable one on first read and persist it. Every
      // downstream state store (server beats, TLS pin, per-node localStorage)
      // keys off `uuid` from here on, so this one-time migration is what keeps
      // an existing fleet from suddenly "orphaning" its data.
      const uuid = r.uuid && /^[0-9a-f-]{8,}$/i.test(String(r.uuid)) ? String(r.uuid) : (migrated = true, newUuid());
      return {
        ...r,
        uuid,
        allowedPanelIps: r.allowedPanelIps ?? [],
        // Legacy rows predate the flag — treat them as already provisioned so
        // an existing fleet's unscoped accounts keep working unchanged.
        provisioned: r.provisioned === undefined ? true : !!r.provisioned,

        protocols: Array.isArray(r.protocols) ? r.protocols : ["ssh","xray","zivpn"],
        xrayTransports: Array.isArray(r.xrayTransports) && r.xrayTransports.length ? r.xrayTransports : [
          "vless-ws","vless-xhttp","vless-httpupgrade","vless-tcp","vless-grpc","vless-reality-tcp","vless-reality-xhttp",
          "vmess-ws","vmess-xhttp","vmess-httpupgrade","vmess-tcp","vmess-grpc",
          "trojan-ws","trojan-xhttp","trojan-httpupgrade","trojan-tcp","trojan-grpc",
        ],
        xhttpMode: Array.isArray(r.xhttpMode) ? r.xhttpMode : (r.xhttpMode ? [r.xhttpMode] : ["auto"]),
        tag: r.tag ?? "",
        ip: r.ip ?? "",
        panelDomain: r.panelDomain ?? "",
        // Keep exactly what the admin saved. Blanking the VPN domain whenever
        // it equalled the panel domain silently erased the field for anyone
        // who (legitimately) serves both from one hostname.
        vpnDomain: r.vpnDomain ?? "",
        sshPort: Number(r.sshPort) > 0 && Number(r.sshPort) <= 65535 ? Number(r.sshPort) : undefined,
        sshWsTlsPorts: Array.isArray(r.sshWsTlsPorts) ? r.sshWsTlsPorts.map(Number).filter((p) => p > 0 && p <= 65535) : undefined,
        sshWsPlainPorts: Array.isArray(r.sshWsPlainPorts) ? r.sshWsPlainPorts.map(Number).filter((p) => p > 0 && p <= 65535) : undefined,
        status: r.status ?? "enabled",
        lastError: r.lastError ?? "",
        version: r.version ?? "pending",
        trafficLimitGiB: r.trafficLimitGiB ?? 0,
        trafficUsedBytes: r.trafficUsedBytes ?? 0,
        downServices: Array.isArray(r.downServices) ? r.downServices : [],
      } as NodeRow;
    });
    if (migrated) {
      try { localStorage.setItem(KEY, JSON.stringify(out)); } catch { /* best effort */ }
    }
    return out;

  } catch { return []; }
}


function write(rows: NodeRow[]) {
  __listCache = null;
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch {}
  // Tell every mounted component the fleet changed, so node cards, status
  // dots and counters repaint without the admin reloading the browser.
  if (typeof window !== "undefined") {
    try { window.dispatchEvent(new CustomEvent(NODES_CHANGED)); } catch { /* older browsers */ }
  }
  // Bug 6: mirror every registry write to the server so a browser wipe or a
  // different admin's browser never loses the fleet. Fire-and-forget — a
  // network failure just means the next reload rehydrates from localStorage.
  //
  // CRITICAL: never push before the server snapshot has been read. A fresh
  // browser starts with an EMPTY registry and the heartbeat discovery loop
  // writes thin rows within seconds — pushing those wiped every stored VPN
  // root domain, panel domain and traffic limit on the server ("unmetered"
  // nodes after a re-login). Queue instead and let hydration merge.
  if (typeof window !== "undefined" && !__serverHydrated) {
    __pendingPush = rows;
    hydrateFromServer(true);
    return;
  }
  if (typeof window !== "undefined") {

    void import("./panel-kv")
      .then(async ({ kvPut }) => {
        // Retry a couple of times: a mirror that silently fails leaves the
        // server holding an older fleet, which a later reload would hydrate
        // back over the admin's edits.
        for (let attempt = 0; attempt < 3; attempt++) {
          if (await kvPut("nodes.v1", rows)) {
            try {
              const alerts = await import("./node-alerts-store");
              alerts.clearNodeAlert("registry:mirror");
            } catch { /* alert panel is best effort */ }
            return;
          }
          await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        }
        // Never swallow this: the admin's fleet edit exists only in this
        // browser, and any push targeting it will 404 server-side.
        try {
          const alerts = await import("./node-alerts-store");
          alerts.raiseNodeAlert({
            id: "registry:mirror",
            nodeId: "",
            severity: "critical",
            label: "Node registry not saved",
            detail: "The panel server did not accept the fleet change. Retry the edit — changes are local to this browser until it succeeds.",
          });
        } catch { /* alert panel is best effort */ }
      })
      .catch(() => { /* offline / unauth — local snapshot is still authoritative */ });
  }
}

/**
 * Collapse rows that describe the SAME physical box.
 *
 * The registry can accrue a second row for one server: the auto-seeded master
 * (only `ip`) plus a later row for the same box once a real domain exists
 * (only `vpnDomain`). Comparing a single "host" field misses that, because the
 * two rows have different fields populated. So: two rows are duplicates when
 * they share ANY non-empty ip / vpnDomain / panelDomain (case-insensitive)
 * within the same country.
 *
 * Survivor = the master row, else the one with the freshest lastSeenAt. Live
 * fields are folded in from whichever duplicate actually has the newest data,
 * so heartbeats that landed on the loser are not lost.
 */
export function dedupeRows(rows: NodeRow[]): { rows: NodeRow[]; merged: boolean; idMap: Record<string, string> } {
  const norm = (v?: string) => String(v ?? "").trim().toLowerCase();
  // Only per-box identifiers may collapse two rows. vpnDomain is deliberately
  // NOT one: a fleet normally serves every node under the same VPN root
  // domain, and matching on it deleted every sibling node in that country.
  const keysOf = (r: NodeRow) =>
    [r.ip, r.panelDomain].map(norm).filter(Boolean)
      .map((h) => `${norm(r.country)}|${h}`);

  const out: NodeRow[] = [];
  const idMap: Record<string, string> = {};
  let merged = false;

  // key -> index into `out`. Replaces the old O(N^2) findIndex scan, which
  // re-derived every survivor's keys for every incoming row and made
  // listNodes() quadratic in fleet size.
  const index = new Map<string, number>();

  for (const row of rows) {
    const keys = keysOf(row);
    let hitIdx = -1;
    for (const k of keys) {
      const at = index.get(k);
      if (at !== undefined) { hitIdx = at; break; }
    }
    if (hitIdx < 0) {
      const at = out.push(row) - 1;
      for (const k of keys) if (!index.has(k)) index.set(k, at);
      continue;
    }

    merged = true;
    const prev = out[hitIdx];
    // Identity: master wins, else the most recently seen row.
    const winner = prev.isMaster ? prev
      : row.isMaster ? row
        : (row.lastSeenAt ?? 0) > (prev.lastSeenAt ?? 0) ? row : prev;
    const loser = winner === prev ? row : prev;
    // Live fields come from whichever row actually reported most recently.
    const fresh = (row.lastSeenAt ?? 0) >= (prev.lastSeenAt ?? 0) ? row : prev;
    const stale = fresh === row ? prev : row;

    out[hitIdx] = {
      ...winner,
      ip: fresh.ip || stale.ip || winner.ip,
      vpnDomain: winner.vpnDomain || fresh.vpnDomain || stale.vpnDomain,
      panelDomain: winner.panelDomain || fresh.panelDomain || stale.panelDomain,
      lastSeenAt: Math.max(fresh.lastSeenAt ?? 0, stale.lastSeenAt ?? 0) || null,
      version: fresh.version && fresh.version !== "pending" ? fresh.version : winner.version,
      agentPort: fresh.agentPort || winner.agentPort || stale.agentPort,
      mTlsFingerprint: fresh.mTlsFingerprint || winner.mTlsFingerprint || stale.mTlsFingerprint,
      // Always take the FRESHEST row's service health, including an empty
      // list. Preferring a non-empty older list made "degraded" sticky: once
      // a plane blipped, no later healthy heartbeat could ever clear it.
      downServices: fresh.downServices ?? [],
      trafficUsedBytes: Math.max(fresh.trafficUsedBytes ?? 0, stale.trafficUsedBytes ?? 0),
      // The cap is admin-only and no node reports it. A rediscovered duplicate
      // is default-constructed with 0 (= unmetered); letting it win as
      // `winner` erased a configured cap, so keep whichever row actually has
      // one.
      trafficLimitGiB: Math.max(Number(winner.trafficLimitGiB) || 0, Number(fresh.trafficLimitGiB) || 0, Number(stale.trafficLimitGiB) || 0),
    };
    if (loser.id !== out[hitIdx].id) idMap[loser.id] = out[hitIdx].id;
    for (const k of keys) if (!index.has(k)) index.set(k, hitIdx);
    for (const k of keysOf(out[hitIdx])) if (!index.has(k)) index.set(k, hitIdx);
  }

  return { rows: out, merged, idMap };
}

/**
 * Guess the ISO-2 country of an auto-discovered node from its id/tag, which
 * installers conventionally shape as `<cc>-<city>-<n>` (`it-mil-01`).
 * Returns "" when nothing plausible is found, so the caller keeps "XX".
 */
function inferCountry(id: string, tag?: string): string {
  for (const src of [id, tag ?? ""]) {
    const m = /^([a-z]{2})[-_ ]/i.exec(src.trim());
    if (!m) continue;
    const cc = m[1].toUpperCase();
    if (cc === "XX") continue;
    if (COUNTRY_NAMES.some(([code]) => code === cc)) return cc;
  }
  // Fall back to a full country name written into the tag ("Italy — Milan").
  const hay = (tag ?? "").toLowerCase();
  if (hay) {
    for (const [code, name] of COUNTRY_NAMES) {
      if (code === "XX") continue;
      if (hay.includes(name.toLowerCase())) return code;
      if ((COUNTRY_ALIASES[code] ?? []).some((a) => hay.includes(a.toLowerCase()))) return code;
    }
  }
  return "";
}

/** City slug from a conventional `<cc>-<city>-<n>` node id, else "". */
function inferCity(id: string): string {
  const m = /^[a-z]{2}[-_]([a-z0-9]{2,12})(?:[-_]|$)/i.exec(id.trim());
  return m ? m[1].toLowerCase() : "";
}

/** Placeholder labels the auto-discovery path used to stamp on every node. */
const GENERIC_TAGS = new Set(["", "local", "local node", "master", "panel", "node", "xx"]);


/** Memoized output of the (expensive) read + dedupe + normalize pipeline.
 *  Keyed off the RAW localStorage payload, so any write — this tab's or
 *  another's — invalidates it automatically. Without this, every single
 *  accountUsedBytes() call re-parsed and re-deduped the whole fleet, which is
 *  what made the dashboard scale with accounts x nodes^2 per poll tick. */
let __listCache: { key: string; rows: NodeRow[] } | null = null;

/** Test/diagnostic counters: how often the heavy path actually ran. */
export const __nodesStoreStats = { listCalls: 0, pipelineRuns: 0 };

function __cacheKey(): string {
  if (typeof localStorage === "undefined") return "\u0000none";
  try {
    return `${localStorage.getItem(KEY) ?? ""}\u0000${localStorage.getItem(DELETED_KEY) ?? ""}`;
  } catch {
    return "\u0000err";
  }
}

/** Drop the memoized fleet snapshot (called on every registry write). */
export function invalidateNodesCache(): void {
  __listCache = null;
}

export function listNodes(): NodeRow[] {
  __nodesStoreStats.listCalls++;
  const ck = __cacheKey();
  if (__listCache && __listCache.key === ck) return __listCache.rows;
  __nodesStoreStats.pipelineRuns++;
  const raw = read();
  const { rows, merged, idMap } = dedupeRows(raw);
  if (merged) {
    // Self-heal storage so this collapse happens once, not on every call, and
    // carry any per-account node scope over to the surviving id — otherwise an
    // account explicitly restricted to the dropped id would silently become
    // "restricted to 0 nodes" (unusable).
    write(rows);
    if (Object.keys(idMap).length) {
      void import("./account-node-scope-store").then(({ remapScopeNodeIds }) => remapScopeNodeIds(idMap));
    }
  }
  if (rows.length === 0) {
    return [];
  }
  // Every server that runs the node agent is a REAL node — including the box
  // the panel itself lives on. Keeping a row flagged as "master" made the panel
  // skip its agent entirely (no user push, no heartbeat status, no per-user
  // usage/IP), so any row that has an agent endpoint is demoted to a normal
  // node. Country "XX" from auto-discovery is upgraded from the node id/tag
  // prefix (e.g. `it-mil-01` -> IT) so the flag is right without manual edits.
  const normalized = rows.map((r) => {
    let out = r;
    if (r.isMaster && (r.agentPort || r.mTlsFingerprint || r.version?.startsWith("node-"))) {
      out = {
        ...out,
        isMaster: false,
        tag: out.tag === "master" ? (out.id === "local-01" ? "Local Node" : out.id) : out.tag,
        version: out.version === "master" ? "node-1" : out.version,
      };
    }
    // Only the panel's own box may be presented as "Local". Auto-discovery used
    // to stamp country XX (whose display name is literally "Local"), city
    // "node" and a placeholder tag on EVERY node, which is why a whole fleet
    // rendered as local nodes with a blank flag. Recover the real identity from
    // the conventional `<cc>-<city>-<n>` id.
    const isLocalBox = out.id === "local-01";
    const inferred = inferCountry(out.id, out.tag);
    if ((!out.country || out.country.toUpperCase() === "XX") && inferred) {
      out = { ...out, country: inferred };
    }
    if (!isLocalBox) {
      const city = inferCity(out.id);
      if (city && (!out.city || GENERIC_TAGS.has(out.city.trim().toLowerCase()))) {
        out = { ...out, city };
      }
      if (GENERIC_TAGS.has((out.tag ?? "").trim().toLowerCase())) {
        out = { ...out, tag: out.id };
      }
    }
    return out;
  });

  if (normalized.some((r, i) => r !== rows[i])) write(normalized);
  // Re-derive the key: read()/write() above may have rewritten storage.
  __listCache = { key: __cacheKey(), rows: normalized };
  return normalized;
}


export function nodeFromHeartbeat(nodeId: string, beat: { agentPort?: number; ip?: string; fingerprint?: string; version?: string; lastSeenAt?: number; installed?: boolean; vpnDomain?: string; panelDomain?: string }): NodeRow {
  const now = Date.now();
  // NEVER fall back to the panel's own hostname here. Doing so made every
  // discovered node claim the panel domain as its VPN domain, which the read()
  // sanitizer then wiped (vpnDomain === panelDomain), leaving configs to
  // advertise the raw IP. The node reports its real install domains on each
  // beat; anything else stays blank until an admin fills it in.
  const fingerprint = /^[0-9a-f]{64}$/i.test(beat.fingerprint ?? "") ? String(beat.fingerprint).toLowerCase() : "";
  // Derive the real country/city from the node id (`it-mil-01`) instead of
  // stamping XX/"local" on every discovered node — XX renders as "Local" with
  // a blank flag, which made an entire fleet look like local nodes.
  const isLocalBox = nodeId === "local-01";
  const seqMatch = /(\d{1,3})$/.exec(nodeId);
  return {
    id: nodeId,
    uuid: newUuid(),
    country: isLocalBox ? "XX" : (inferCountry(nodeId) || "XX"),
    city: isLocalBox ? "local" : (inferCity(nodeId) || "node"),
    seq: seqMatch ? Number(seqMatch[1]) || 1 : 1,
    tag: isLocalBox ? "Local Node" : nodeId,

    ip: beat.ip || "",
    panelDomain: (beat.panelDomain || "").trim().toLowerCase(),
    vpnDomain: (beat.vpnDomain || "").trim().toLowerCase(),
    agentPort: Number(beat.agentPort) || 0,
    allowedPanelIps: [],
    bearerSecret: "",
    mTlsFingerprint: fingerprint,
    protocols: ["ssh", "xray", "zivpn"],
    xrayTransports: [
      "vless-ws","vless-xhttp","vless-httpupgrade","vless-tcp","vless-grpc","vless-reality-tcp","vless-reality-xhttp",
      "vmess-ws","vmess-xhttp","vmess-httpupgrade","vmess-tcp","vmess-grpc",
      "trojan-ws","trojan-xhttp","trojan-httpupgrade","trojan-tcp","trojan-grpc",
    ],
    xhttpMode: ["auto","packet-up","stream-up","stream-one"],
    trafficLimitGiB: 0,
    trafficUsedBytes: 0,
    status: "enabled",
    lastSeenAt: beat.lastSeenAt ?? now,
    installedAt: beat.installed ? (beat.lastSeenAt ?? now) : null,
    downServices: [],
    lastError: "",
    version: beat.version || "node-1",
    isMaster: false,
    // Auto-discovered nodes are NOT open to unscoped accounts until an admin
    // assigns users to them explicitly.
    provisioned: false,
    createdAt: now,
  };
}

export function saveNodes(rows: NodeRow[]) {
  // Some update/heartbeat callers hold an old complete array and historically
  // wrote it back directly. Merge its surviving rows with the freshest durable
  // copy so a background update cannot blank an admin's VPN or panel domain.
  const current = listNodes();
  const byId = new Map(current.map((row) => [row.id, row]));
  const protectedStrings = ["vpnDomain", "panelDomain", "tag", "country", "city"] as const;
  const next = rows.map((row) => {
    const prior = byId.get(row.id);
    if (!prior) return row;
    const merged = { ...row } as NodeRow;
    for (const field of protectedStrings) {
      if (!String(merged[field] ?? "").trim() && String(prior[field] ?? "").trim()) {
        (merged as any)[field] = prior[field];
      }
    }
    if ((Number(prior.adminEditedAt) || 0) > (Number(row.adminEditedAt) || 0)) {
      for (const f of ADMIN_EDIT_FIELDS) (merged as any)[f] = prior[f];
      merged.adminEditedAt = prior.adminEditedAt;
    }
    if ((prior.statusEditedAt ?? 0) > (row.statusEditedAt ?? 0)) {
      merged.status = prior.status;
      merged.statusEditedAt = prior.statusEditedAt;
      merged.lastError = prior.lastError;
    }
    return merged;
  });
  write(next);
}

export function upsertNode(row: NodeRow, opts?: { adminEdit?: boolean }) {
  // Re-adding a deleted id is an explicit un-delete.
  unmarkNodeDeleted(row.id);
  const rows = listNodes();
  const idx = rows.findIndex((r) => r.id === row.id);
  const action = idx >= 0 ? "node.update" : "node.add";
  // A brand-new node starts UNPROVISIONED: unscoped accounts must not be
  // pushed to it until an admin explicitly assigns someone (or flips the
  // "open to all users" switch). Editing an existing row never changes it.
  // Merge with the canonical row instead of replacing it. Several focused
  // editors only own one field and may be holding a heartbeat-old snapshot;
  // replacing the whole object made those saves erase domains, limits and
  // other settings written by another card moments earlier.
  const fields = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
  let next: NodeRow = idx >= 0
    ? { ...rows[idx], ...fields, provisioned: row.provisioned ?? rows[idx].provisioned ?? true }
    : { ...row, provisioned: row.provisioned ?? !!row.isMaster };
  if (opts?.adminEdit) {
    const previous = rows[idx];
    next = { ...next, adminEditedAt: Date.now() };
    if (previous && previous.status !== next.status) {
      next.statusEditedAt = Math.max(Date.now(), (previous.statusEditedAt ?? 0) + 1);
    }
  }
  if (idx >= 0 && !opts?.adminEdit) {
    const previous = rows[idx];
    if ((previous.statusEditedAt ?? 0) > (row.statusEditedAt ?? 0)) {
      next.status = previous.status;
      next.statusEditedAt = previous.statusEditedAt;
      next.lastError = previous.lastError;
    }

    // Background writes keep the canonical row's admin settings whenever it
    // holds an admin edit newer than the snapshot being written.
    const cur = rows[idx];
    if ((Number(cur.adminEditedAt) || 0) > (Number(row.adminEditedAt) || 0)) {
      const keep: Partial<NodeRow> = { adminEditedAt: cur.adminEditedAt };
      for (const f of ADMIN_EDIT_FIELDS) (keep as Record<string, unknown>)[f] = cur[f];
      next = { ...next, ...keep };
    }
  }
  if (idx >= 0 && !opts?.adminEdit) {
    // `trafficLimitGiB` and `vpnDomain` are ADMIN-ONLY, panel-local fields: no
    // node ever reports them back. Every background writer (heartbeat sync,
    // discovery backfill, the post-"Update" version merge) may be holding a
    // stale or default-constructed row where they are 0 / "". Merging that in
    // is what silently flipped a configured node to "UNMETERED" with a blank
    // VPN domain after an agent update. Background writes may only FILL these
    // fields, never blank them; a real admin edit passes { adminEdit: true }
    // and still wins (including clearing the cap back to unmetered).
    const cur = rows[idx];
    if (!Number(next.trafficLimitGiB) && Number(cur.trafficLimitGiB)) {
      next = { ...next, trafficLimitGiB: cur.trafficLimitGiB };
    }
    if (!String(next.vpnDomain ?? "").trim() && String(cur.vpnDomain ?? "").trim()) {
      next = { ...next, vpnDomain: cur.vpnDomain };
    }
    // Same reasoning for every other admin-owned, panel-local string field: a
    // background writer holding a default-constructed row must be able to FILL
    // them, never blank them. This is what made the panel domain / tag / TLS
    // inputs look emptied after pressing "Update" on a node.
    for (const field of ["panelDomain", "tag", "country", "city"] as const) {
      if (!String(next[field] ?? "").trim() && String(cur[field] ?? "").trim()) {
        next = { ...next, [field]: cur[field] };
      }
    }
  }



  if (idx >= 0) rows[idx] = next; else rows.push(next);

  write(rows);
  void import("./node-audit-store").then(({ recordAudit }) =>
    recordAudit({ nodeId: row.id, action, actor: "admin", detail: `${action === "node.add" ? "Added" : "Updated"} ${row.id} (${row.country}/${row.city})` }),
  );
  return rows;
}

/**
 * Admin-owned, panel-local fields. No node ever reports these back, so a
 * background writer must never be able to blank or zero them.
 */
const ADMIN_OWNED_FIELDS = [
  "trafficLimitGiB",
  "vpnDomain",
  "sshPort",
  "sshWsTlsPorts",
  "sshWsPlainPorts",
  "panelDomain",
  "tag",
  "country",
  "city",
  "allowedPanelIps",
  "bearerSecret",
  "protocols",
  "xrayTransports",
  "providerId",
  "providerPlanId",
] as const;

function isBlankValue(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return !v.trim();
  if (typeof v === "number") return !v;
  if (Array.isArray(v)) return !v.length;
  return false;
}

/**
 * PATCH-only writer for background sync paths (heartbeat pollers, version
 * merges, focused editors).
 *
 * `upsertNode()` takes a whole row, so any caller holding a React snapshot from
 * before an admin edit would write its stale copy of EVERY field back — which
 * is how a configured data limit / VPN domain / panel domain reverted after a
 * restart or after leaving a node detail page open. `patchNode()` re-reads the
 * canonical rows and applies only the keys it was given, and refuses to blank
 * an admin-owned field.
 */
export function patchNode(id: string, patch: Partial<NodeRow>, opts?: { adminEdit?: boolean }): NodeRow[] {
  const rows = listNodes();
  const idx = rows.findIndex((r) => r.id === id);
  if (idx < 0) return rows;
  const cur = rows[idx];
  const clean: Partial<NodeRow> = {};
  for (const [k, v] of Object.entries(patch) as Array<[keyof NodeRow, unknown]>) {
    if (k === "id" || k === "uuid") continue;
    // Admin edits may deliberately clear a field (detach provider, remove plan).
    if (!opts?.adminEdit
        && (ADMIN_OWNED_FIELDS as readonly string[]).includes(k as string)
        && isBlankValue(v) && !isBlankValue(cur[k])) continue;
    (clean as Record<string, unknown>)[k as string] = v;
  }
  if (!Object.keys(clean).length) return rows;
  let next = { ...cur, ...clean };
  if (opts?.adminEdit) next = { ...next, adminEditedAt: Date.now() };
  if (JSON.stringify(next) === JSON.stringify(cur)) return rows;
  rows[idx] = next;
  write(rows);
  return rows;
}


/** True once the node accepts unscoped ("all nodes") accounts. */
export function isNodeProvisioned(nodeId: string): boolean {
  const n = listNodes().find((r) => r.id === nodeId);
  return n ? n.provisioned !== false : false;
}

/**
 * Flip one or more nodes to provisioned. Called the moment an admin explicitly
 * assigns an account to a node, so from then on the node behaves like any
 * other member of the fleet for unscoped accounts too.
 */
export function markNodesProvisioned(ids: string[]): NodeRow[] {
  const set = new Set(ids.filter(Boolean));
  if (!set.size) return listNodes();
  const rows = listNodes();
  let touched = false;
  const next = rows.map((r) => {
    if (!set.has(r.id) || r.provisioned !== false) return r;
    touched = true;
    return { ...r, provisioned: true };
  });
  if (touched) write(next);
  return next;
}

/** Explicit admin switch: open a node to every unscoped account, or close it. */
export function setNodeProvisioned(nodeId: string, provisioned: boolean): NodeRow[] {
  const rows = listNodes().map((r) => (r.id === nodeId ? { ...r, provisioned } : r));
  write(rows);
  return rows;
}


/** Push the edited row to the running node agent so the daemons pick up the
 * new protocol/transport/status without a re-install. Master runs in-process
 * (no agent) so we skip it. The RPC is proxied through /api/public/node-rpc
 * so the panel can enforce TLS cert pinning against the node's self-signed
 * server cert (the browser can't pin certs directly).
 *
 * Admin decision: node config is ONLY applied to the local/master node. Remote
 * nodes added later keep their own on-box config — the panel stores the edit
 * but never pushes `node.config` to them. */
export async function pushNodeConfig(row: NodeRow): Promise<{ ok: boolean; detail: string }> {
  if (row.isMaster) return { ok: true, detail: "master (in-process)" };
  if (row.id.trim().toLowerCase() !== "local-01") {
    return { ok: true, detail: "remote node — config push disabled (local node only)" };
  }
  const host = row.panelDomain || row.ip;
  if (!host || !row.agentPort) {
    return { ok: false, detail: "missing panelDomain / agentPort" };
  }
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id,
        host,
        port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "node.config",
        payload: {
          nodeId: row.id,
          // Stable primary key — the agent echoes this back on every heartbeat
          // so the panel can detect a recycled `nodeId` label after a delete.
          nodeUuid: row.uuid,

          protocols: row.protocols,
          xrayTransports: row.xrayTransports,
          xhttpMode: row.xhttpMode,
          trafficLimitGiB: row.trafficLimitGiB,
          status: row.status,
          vpnDomain: row.vpnDomain,
          // One shared OBFS password across the whole fleet.
        },
      }),
    });
    const j = await res.json().catch(() => ({} as { ok?: boolean; error?: string; status?: number; node?: { applied?: string[] } }));
    if (!res.ok || !j.ok) {
      return { ok: false, detail: j.error || `HTTP ${j.status ?? res.status}` };
    }
    const applied = j.node && typeof j.node === "object" && Array.isArray((j.node as { applied?: string[] }).applied)
      ? (j.node as { applied: string[] }).applied
      : null;
    return { ok: true, detail: applied ? `applied: ${applied.join(", ") || "none"} · TLS-pinned` : "ok · TLS-pinned" };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error" };
  }
}


export function deleteNode(id: string) {
  // local-01 is the panel's permanent control-plane node. It must never be
  // tombstoned merely because a stale UI row lost its `isMaster` bit; doing so
  // also erased its assignments on the next scope purge.
  if (id.trim().toLowerCase() === "local-01") return listNodes();
  // Tombstone first: listNodes()/read() and the server-merge both honour it,
  // so nothing can re-add the row while the background purge runs.
  markNodeDeleted(id);
  const rows = listNodes().filter((r) => r.id !== id || r.isMaster);
  // The master row is never removable — don't leave it tombstoned.
  if (rows.some((r) => r.id === id)) unmarkNodeDeleted(id);
  write(rows);
  void import("./node-audit-store").then(({ recordAudit }) =>
    recordAudit({ nodeId: id, action: "node.delete", actor: "admin", detail: `Deleted ${id}` }),
  );
  return rows;
}

export function bulkUpdate(ids: string[], patch: Partial<NodeRow>) {
  const set = new Set(ids);
  const now = Date.now();
  const rows = listNodes().map((row) => {
    if (!set.has(row.id)) return row;
    const updated = { ...row, ...patch };
    if (patch.status !== undefined && (row.status !== patch.status || !row.statusEditedAt)) {
      updated.statusEditedAt = Math.max(now, (row.statusEditedAt ?? 0) + 1);
      if (patch.status === "enabled" && patch.lastError === undefined) updated.lastError = "";
    }
    return updated;
  });
  write(rows);
  void import("./node-audit-store").then(({ recordAudit }) =>
    recordAudit({ nodeId: ids.length === 1 ? ids[0] : "*", action: "node.bulk", actor: "admin", detail: `Patched ${ids.length} node(s)`, meta: { ids, patch } }),
  );
  return rows;
}

// --- helpers ---------------------------------------------------------------

// ISO-3166-1 alpha-2 → regional indicator symbol emoji.
function iso2Flag(code: string): string {
  const c = code.toUpperCase();
  if (c === "XX") return "🏳️";
  if (!/^[A-Z]{2}$/.test(c)) return "🏳️";
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + (ch.charCodeAt(0) - 65)));
}

// Full ISO-3166-1 country list. Names shortened where common.
const COUNTRY_NAMES: Array<[string, string]> = [
  ["AF","Afghanistan"],["AX","Åland Islands"],["AL","Albania"],["DZ","Algeria"],["AS","American Samoa"],
  ["AD","Andorra"],["AO","Angola"],["AI","Anguilla"],["AQ","Antarctica"],["AG","Antigua & Barbuda"],
  ["AR","Argentina"],["AM","Armenia"],["AW","Aruba"],["AU","Australia"],["AT","Austria"],
  ["AZ","Azerbaijan"],["BS","Bahamas"],["BH","Bahrain"],["BD","Bangladesh"],["BB","Barbados"],
  ["BY","Belarus"],["BE","Belgium"],["BZ","Belize"],["BJ","Benin"],["BM","Bermuda"],
  ["BT","Bhutan"],["BO","Bolivia"],["BA","Bosnia & Herzegovina"],["BW","Botswana"],["BV","Bouvet Island"],["BR","Brazil"],
  ["IO","British Indian Ocean Ter."],["VG","British Virgin Islands"],["BN","Brunei"],["BG","Bulgaria"],["BF","Burkina Faso"],
  ["BI","Burundi"],["KH","Cambodia"],["CM","Cameroon"],["CA","Canada"],["CV","Cape Verde"],["BQ","Caribbean Netherlands"],
  ["KY","Cayman Islands"],["CF","Central African Republic"],["TD","Chad"],["CL","Chile"],["CN","China"],
  ["CX","Christmas Island"],["CC","Cocos (Keeling) Islands"],["CO","Colombia"],["KM","Comoros"],["CG","Congo"],
  ["CD","Congo (DRC)"],["CK","Cook Islands"],["CR","Costa Rica"],["CI","Côte d'Ivoire"],["HR","Croatia"],
  ["CU","Cuba"],["CW","Curaçao"],["CY","Cyprus"],["CZ","Czechia"],["DK","Denmark"],
  ["DJ","Djibouti"],["DM","Dominica"],["DO","Dominican Republic"],["EC","Ecuador"],["EG","Egypt"],
  ["SV","El Salvador"],["GQ","Equatorial Guinea"],["ER","Eritrea"],["EE","Estonia"],["SZ","Eswatini"],
  ["ET","Ethiopia"],["FK","Falkland Islands"],["FO","Faroe Islands"],["FJ","Fiji"],["FI","Finland"],
  ["FR","France"],["GF","French Guiana"],["PF","French Polynesia"],["TF","French Southern Territories"],["GA","Gabon"],["GM","Gambia"],
  ["GE","Georgia"],["DE","Germany"],["GH","Ghana"],["GI","Gibraltar"],["GR","Greece"],
  ["GL","Greenland"],["GD","Grenada"],["GP","Guadeloupe"],["GU","Guam"],["GT","Guatemala"],
  ["GG","Guernsey"],["GN","Guinea"],["GW","Guinea-Bissau"],["GY","Guyana"],["HT","Haiti"],
  ["HM","Heard & McDonald Islands"],["HN","Honduras"],["HK","Hong Kong"],["HU","Hungary"],["IS","Iceland"],["IN","India"],
  ["ID","Indonesia"],["IR","Iran"],["IQ","Iraq"],["IE","Ireland"],["IM","Isle of Man"],
  ["IL","Israel"],["IT","Italy"],["JM","Jamaica"],["JP","Japan"],["JE","Jersey"],
  ["JO","Jordan"],["KZ","Kazakhstan"],["KE","Kenya"],["KI","Kiribati"],["XK","Kosovo"],
  ["KW","Kuwait"],["KG","Kyrgyzstan"],["LA","Laos"],["LV","Latvia"],["LB","Lebanon"],
  ["LS","Lesotho"],["LR","Liberia"],["LY","Libya"],["LI","Liechtenstein"],["LT","Lithuania"],
  ["LU","Luxembourg"],["MO","Macau"],["MG","Madagascar"],["MW","Malawi"],["MY","Malaysia"],
  ["MV","Maldives"],["ML","Mali"],["MT","Malta"],["MH","Marshall Islands"],["MQ","Martinique"],
  ["MR","Mauritania"],["MU","Mauritius"],["YT","Mayotte"],["MX","Mexico"],["FM","Micronesia"],
  ["MD","Moldova"],["MC","Monaco"],["MN","Mongolia"],["ME","Montenegro"],["MS","Montserrat"],
  ["MA","Morocco"],["MZ","Mozambique"],["MM","Myanmar"],["NA","Namibia"],["NR","Nauru"],
  ["NP","Nepal"],["NL","Netherlands"],["NC","New Caledonia"],["NZ","New Zealand"],["NI","Nicaragua"],
  ["NE","Niger"],["NG","Nigeria"],["NU","Niue"],["NF","Norfolk Island"],["KP","North Korea"],
  ["MK","North Macedonia"],["MP","Northern Mariana Is."],["NO","Norway"],["OM","Oman"],["PK","Pakistan"],
  ["PW","Palau"],["PS","Palestine"],["PA","Panama"],["PG","Papua New Guinea"],["PY","Paraguay"],
  ["PE","Peru"],["PH","Philippines"],["PN","Pitcairn"],["PL","Poland"],["PT","Portugal"],
  ["PR","Puerto Rico"],["QA","Qatar"],["RE","Réunion"],["RO","Romania"],["RU","Russia"],
  ["RW","Rwanda"],["BL","Saint Barthélemy"],["SH","Saint Helena"],["KN","Saint Kitts & Nevis"],["LC","Saint Lucia"],
  ["MF","Saint Martin"],["PM","Saint Pierre & Miquelon"],["VC","Saint Vincent"],["WS","Samoa"],["SM","San Marino"],
  ["ST","São Tomé & Príncipe"],["SA","Saudi Arabia"],["SN","Senegal"],["RS","Serbia"],["SC","Seychelles"],
  ["SL","Sierra Leone"],["SG","Singapore"],["SX","Sint Maarten"],["SK","Slovakia"],["SI","Slovenia"],
  ["SB","Solomon Islands"],["SO","Somalia"],["ZA","South Africa"],["GS","South Georgia"],["KR","South Korea"],
  ["SS","South Sudan"],["ES","Spain"],["LK","Sri Lanka"],["SD","Sudan"],["SR","Suriname"],
  ["SJ","Svalbard & Jan Mayen"],["SE","Sweden"],["CH","Switzerland"],["SY","Syria"],["TW","Taiwan"],
  ["TJ","Tajikistan"],["TZ","Tanzania"],["TH","Thailand"],["TL","Timor-Leste"],["TG","Togo"],
  ["TK","Tokelau"],["TO","Tonga"],["TT","Trinidad & Tobago"],["TN","Tunisia"],["TR","Türkiye"],
  ["TM","Turkmenistan"],["TC","Turks & Caicos"],["TV","Tuvalu"],["UG","Uganda"],["UA","Ukraine"],
  ["AE","United Arab Emirates"],["GB","United Kingdom"],["US","United States"],["UM","U.S. Outlying Islands"],["UY","Uruguay"],["UZ","Uzbekistan"],
  ["VU","Vanuatu"],["VA","Vatican City"],["VE","Venezuela"],["VN","Vietnam"],
  ["VI","U.S. Virgin Islands"],["WF","Wallis & Futuna"],["EH","Western Sahara"],["YE","Yemen"],["ZM","Zambia"],["ZW","Zimbabwe"],
  ["XX","Local"],
];

const COUNTRY_ALIASES: Record<string, string[]> = {
  AE: ["UAE", "United Arab Emirates", "Emirates", "Dubai", "Abu Dhabi"],
  BQ: ["Bonaire", "Sint Eustatius", "Saba", "Caribbean Netherlands"],
  CD: ["Democratic Republic of the Congo", "DRC", "Congo Kinshasa"],
  CG: ["Republic of the Congo", "Congo Brazzaville"],
  CI: ["Ivory Coast", "Cote d'Ivoire"],
  CZ: ["Czech Republic"],
  FK: ["Malvinas"],
  GB: ["UK", "Great Britain", "England", "Scotland", "Wales"],
  HM: ["Heard Island", "McDonald Islands"],
  KR: ["Korea", "Republic of Korea"],
  KP: ["DPRK"],
  MK: ["Macedonia"],
  MM: ["Burma"],
  NL: ["Holland"],
  PS: ["Palestinian Territory"],
  RU: ["Russian Federation"],
  SZ: ["Swaziland"],
  TR: ["Turkey"],
  TW: ["Taiwan, Province of China"],
  TZ: ["Tanzania, United Republic of"],
  US: ["USA", "United States of America", "America"],
  VA: ["Holy See"],
  VI: ["Virgin Islands US", "US Virgin Islands"],
  VG: ["Virgin Islands British"],
  VN: ["Viet Nam"],
  XX: ["Master", "Panel", "Local Node"],
};

export const COUNTRIES: { code: string; name: string; flag: string; aliases: string[] }[] =
  COUNTRY_NAMES
    .map(([code, name]) => ({ code, name, flag: flagFor(code), aliases: COUNTRY_ALIASES[code] ?? [] }))
    .sort((a, b) => (a.code === "XX" ? 1 : b.code === "XX" ? -1 : a.name.localeCompare(b.name)));

export function flagFor(code: string): string {
  const c = code.toUpperCase();
  if (c === "XX") return "🏳️";
  if (!/^[A-Z]{2}$/.test(c)) return "🏳️";
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + (ch.charCodeAt(0) - 65)));
}



export function countryName(code: string): string {
  const c = COUNTRIES.find((x) => x.code === code.toUpperCase());
  return c?.name ?? code.toUpperCase();

}

// Deterministic node attribution for a live session key.
//
// A session may only be credited to a node that can actually serve it:
//   • node is not disabled and is currently online (fresh heartbeat / master)
//   • the requested protocol's service is installed AND running on that node
//   • the account's scope (if given) allows that node
// If no node qualifies we return null — the UI then shows "—" instead of
// pinning the user onto a node that has no Xray/SSH/ZIVPN at all.
export function nodeForKey(
  key: string,
  opts?: { protocol?: NodeProtocol; accountId?: string },
): NodeRow | null {
  let rows = listNodes().filter((r) => r.status === "enabled" && liveStatus(r) === "online");

  const proto = opts?.protocol;
  if (proto) {
    rows = rows.filter((r) => nodeRunsService(r, proto));
  }
  if (opts?.accountId) {
    const allowed = rows.filter((r) => accountScopeAllowsNode(opts.accountId!, r.id));
    if (allowed.length) rows = allowed;
  }
  if (rows.length === 0) return null;

  let h = 2166136261 >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return rows[h % rows.length];
}

/** True when `svc` is installed and switched on for this node. Master always
 *  serves everything (it runs the in-panel stack). */
export function nodeServesProtocol(nodeId: string, svc: NodeProtocol): boolean {
  const row = listNodes().find((r) => r.id === nodeId);
  if (!row) return false;
  if (liveStatus(row) !== "online") return false;
  return nodeRunsService(row, svc);
}

/**
 * Does this node ACCEPT `svc` for delivery purposes?
 *
 * `nodeServesProtocol()` answers a runtime question ("is the service installed
 * and switched on right now?") from a browser-local map (`grvpn.nodeServices`)
 * that is empty on a freshly added node, on a second admin's browser and after
 * clearing site data. Using it to count accounts made every node card read
 * "0 / 0" even while the panel was happily pushing accounts there.
 *
 * Delivery uses the node ROW's protocol list (with the same all-three fallback
 * the server builder applies) and honours an explicit per-account assignment,
 * exactly like buildNodeUserSet() in node-sync.server.ts. Counting must use
 * this function so the UI and the pusher can never disagree.
 */
export function nodeAcceptsProtocol(
  row: NodeRow | undefined,
  svc: NodeProtocol,
  explicit = false,
): boolean {
  if (!row) return false;
  // ZIVPN is never inherited from the node's generic protocol list: it lives
  // only on nodes the account is explicitly assigned to (node-sync.server.ts).
  if (svc === "zivpn") return explicit;
  if (explicit) return true;
  const list = row.protocols?.length ? row.protocols : (["ssh", "xray", "zivpn"] as NodeProtocol[]);
  return list.includes(svc);
}

function nodeRunsService(row: NodeRow, svc: NodeProtocol): boolean {
  if (row.isMaster) return true;
  if (typeof localStorage === "undefined") return false;
  try {
    const raw = localStorage.getItem("grvpn.nodeServices.v1");
    if (!raw) return false;
    const store = JSON.parse(raw) as Record<string, Record<string, { installed?: boolean; on?: boolean }>>;
    const st = store?.[row.id]?.[svc];
    return Boolean(st?.installed && st?.on);
  } catch { return false; }
}

/** Reads the per-account node scope without importing it (avoids a cycle). */
function accountScopeAllowsNode(accountId: string, nodeId: string): boolean {
  if (typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem("grvpn.accountNodeScope.v1");
    if (!raw) return true;
    const all = JSON.parse(raw) as Record<string, { nodes?: string[] }>;
    const entry = all?.[accountId];
    const nodes = entry?.nodes;
    if (!nodes || !nodes.length) return true;
    return nodes.includes(nodeId);
  } catch { return true; }
}


export function nodeId(country: string, city: string, seq: number): string {
  const s = String(seq).padStart(2, "0");
  return `${country.toLowerCase()}-${city.toLowerCase()}-${s}`;
}

export function nextSeq(country: string, city: string): number {
  const rows = listNodes();
  const used = rows
    .filter((r) => r.country.toUpperCase() === country.toUpperCase() && r.city.toLowerCase() === city.toLowerCase())
    .map((r) => r.seq);
  let n = 1;
  while (used.includes(n)) n += 1;
  return n;
}

// Port ownership now lives in the global registry (src/lib/port-registry.ts)
// so reservations for in-flight installs and non-agent ports count too. These
// re-exports keep the existing call sites working.
export {
  RESERVED_PORTS,
  isReservedPort,
  allocateAgentPort,
  releaseNodePorts,
  activatePort,
  releasePort,
  portOwner,
  syncPortsFromNodes,
  hydratePorts,
} from "@/lib/port-registry";

import {
  isPortFree as registryPortFree,
  isReservedPort as registryReserved,
  syncPortsFromNodes as registrySync,
} from "@/lib/port-registry";

/**
 * True when `port` cannot be handed to `exceptId`. Checks both live node rows
 * and the registry, so a port held by a pending install is rejected too.
 */
export function portInUse(port: number, exceptId?: string): boolean {
  if (!port || port <= 0) return false;
  if (registryReserved(port)) return true;
  const rows = listNodes();
  // Import legacy agent ports before answering, otherwise a fleet created
  // before the registry existed would look entirely free.
  registrySync(rows.map((r) => ({ id: r.id, agentPort: r.agentPort })));
  if (rows.some((r) => r.agentPort === port && r.id !== exceptId)) return true;
  return !registryPortFree(port, exceptId);
}



export type LiveStatus = "online" | "offline" | "disabled" | "maintenance" | "pending" | "installing";

/** Service planes whose systemd unit must be active for a node to be healthy. */
export const CORE_SERVICES = ["ssh", "xray", "zivpn", "nginx"] as const;

/** Extract the installed-but-stopped planes out of a heartbeat `services` map. */
export function downServicesOf(
  services?: Record<string, { installed?: boolean; running?: boolean }> | null,
): string[] {
  if (!services) return [];
  return CORE_SERVICES.filter((s) => {
    const st = services[s];
    return !!st && st.installed === true && st.running !== true;
  });
}

/** How long a node may stay silent before the panel calls it offline. */
export const OFFLINE_AFTER_MS = 100_000;

export function isNodeUp(status: LiveStatus): boolean {
  return status === "online";
}

// Freshest heartbeat facts this browser has seen on the live feed, per node.
// The stored registry row is written by the panel server and can lag behind
// (or never advance, when its mirror of the node reports is not running) while
// the feed already shows the node beating. Judging status from the row alone
// is what showed the panel's own server (local-01) as "Offline" on the
// dashboard while it was serving users.
const liveBeatFacts = new Map<string, { lastSeenAt: number; downServices: string[]; installedAt: number | null; version: string }>();

/** Record the latest live-feed beat per node (called by the feed watcher). */
export function noteLiveBeats(
  beats: Record<string, { lastSeenAt?: number; installed?: boolean; version?: string; services?: Record<string, { installed?: boolean; running?: boolean }> } | undefined>,
): void {
  for (const [id, b] of Object.entries(beats ?? {})) {
    if (!b) continue;
    const seen = Number(b.lastSeenAt ?? 0);
    if (!Number.isFinite(seen) || seen <= 0) continue;
    const prev = liveBeatFacts.get(id);
    if (prev && prev.lastSeenAt > seen) continue;
    liveBeatFacts.set(id, {
      lastSeenAt: seen,
      downServices: b.services ? downServicesOf(b.services) : (prev?.downServices ?? []),
      // Install completion is one-way: once any beat reported it, it stays.
      installedAt: prev?.installedAt ?? (b.installed ? seen : null),
      version: newerVersion(prev?.version, b.version),
    });
  }
}

/** Row with the freshest of (stored registry, live feed) heartbeat facts.
 *
 *  Install completion and the agent version come from the live feed too, not
 *  only from the stored copy: the list re-reads the stored copy after every
 *  refresh, and while that copy still said "not installed / vpending" a freshly
 *  installed node flipped Online → Installing → Online every few seconds. */
export function withLiveFacts(row: NodeRow): NodeRow {
  const live = liveBeatFacts.get(row.id);
  if (!live) return row;
  let out = row;
  if (live.installedAt != null && row.installedAt == null) out = { ...out, installedAt: live.installedAt };
  const version = newerVersion(row.version, live.version);
  if (live.version && version !== row.version) out = { ...out, version };
  if (live.lastSeenAt > (row.lastSeenAt ?? 0)) {
    out = { ...out, lastSeenAt: live.lastSeenAt, downServices: live.downServices };
  }
  return out;
}

/** Agent version to display: the newest of the stored row and the live feed. */
export function displayVersion(row: NodeRow): string {
  const v = String(withLiveFacts(row).version || "").replace(/^v/i, "");
  return v && v !== "node-1" ? v : "pending";
}

export function liveStatus(input: NodeRow): LiveStatus {
  const row = withLiveFacts(input);
  if (row.status === "disabled") return "disabled";
  // Maintenance still reports pending until the node has ever checked in —
  // a node you have not installed yet is not "under maintenance".
  if (row.status === "maintenance") return row.lastSeenAt ? "maintenance" : "pending";
  // Master runs in the same process as the panel — if this code is executing,
  // the master is online by definition. No RPC heartbeat required.
  if (row.isMaster) return servicesDownSettled(row) ? "offline" : "online";
  if (!row.lastSeenAt) return "pending";
  // The agent starts beating mid-install, but install.sh restarts nginx, the
  // agent and the VPN planes several times, so beats legitimately gap for
  // minutes. Judging that window with the normal 150s staleness rule is what
  // made a healthy install flash "offline". While the completion marker is
  // missing (and the node is young), stay in "installing" and only fall back
  // to "offline" after a long silence.
  const installing = row.installedAt === null && Date.now() - (row.createdAt ?? row.lastSeenAt) < 600_000;
  const silence = Date.now() - row.lastSeenAt;
  if (installing) return silence > 600_000 ? "offline" : "installing";
  // Agents beat at most every 45s (deep idle), so allow 2 missed beats before
  // flipping a node offline. The old 150s window is what made every status
  // badge feel minutes behind reality.
  if (silence > OFFLINE_AFTER_MS) return "offline";

  // A reachable node with a stopped core service (Xray / SSH / ZiVPN / Nginx)
  // is NOT healthy — surface it instead of showing a green "online".
  if (servicesDownSettled(row)) return "offline";
  return "online";
}

/** How long a core service must stay reported as stopped before the badge
 *  turns red. Agents sample services mid-restart (config apply, user push,
 *  cert reload), and a single such beat flipped a node Online/Offline. */
export const SERVICE_DOWN_SETTLE_MS = 30_000;
const downSince = new Map<string, { key: string; since: number }>();

function servicesDownSettled(row: NodeRow, now = Date.now()): boolean {
  const down = row.downServices ?? [];
  if (down.length === 0) {
    downSince.delete(row.id);
    return false;
  }
  const key = [...down].sort().join(",");
  const prev = downSince.get(row.id);
  if (!prev || prev.key !== key) {
    // A different set of planes failed: that is a new fault, so its settle
    // window starts now. (Carrying the old timestamp over turned the very
    // first beat of a second outage red while the first was still settling.)
    downSince.set(row.id, { key, since: now });
    return false;
  }
  return now - prev.since >= SERVICE_DOWN_SETTLE_MS;
}

// -------------------------------------------------------------------------
// pushNodeUsers — plug-and-play user sync.
// Called after an admin creates / edits an account (or edits a node scope).
// Gathers every account whose scope allows this node + protocol and pushes
// the full set to the agent via RPC method `users.apply`. Master node runs
// in-process so we skip it.
// -------------------------------------------------------------------------
export interface PushUsersResult { ok: boolean; detail: string; applied?: boolean; mirrored?: boolean; held?: boolean; needsAssignment?: boolean; unassigned?: string[]; counts?: { xray: number; ssh: number; zivpn: number } }
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _obfsFallback = ""; // kept for backwards-compat with older stubs

/** Status codes a CDN / reverse proxy answers with when the panel itself never replied. */
export function isGatewayStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 527);
}

export async function pushNodeUsers(
  row: NodeRow,
  opts?: { allowEmpty?: boolean; freshOutbounds?: boolean },
): Promise<PushUsersResult> {
  // SINGLE SOURCE OF TRUTH.
  //
  // This used to build the whole user set in the browser — accounts, scopes,
  // fleet usage, per-node policy — and RPC it to the node itself. The panel
  // process built the very same set for its own (worker / heartbeat) pushes.
  // Two builders reading two caches is how nodes ended up with duplicated
  // usage figures and stale account data depending on who pushed last.
  //
  // The browser now only *asks* for a push. The panel computes the set from
  // durable state, mirrors it (so the node can self-heal on heartbeat) and
  // performs the apply. The UI keeps the same result shape and still records
  // push status / alerts so nothing in the interface changes.
  type PushedUsers = { xray: string[]; ssh: string[]; zivpn: string[] };
  const record = async (
    ok: boolean,
    detail: string,
    counts?: PushUsersResult["counts"],
    users?: PushedUsers,
    state?: { applied?: boolean; mirrored?: boolean; held?: boolean; needsAssignment?: boolean; unassigned?: string[] },
  ) => {
    try {
      const { recordPushStatus } = await import("./node-push-status-store");
      recordPushStatus(row.id, {
        ok,
        applied: state?.applied === true,
        mirrored: state?.mirrored === true,
        held: state?.held === true,
        needsAssignment: state?.needsAssignment === true,
        unassigned: state?.unassigned ?? [],
        detail,
        counts: counts ?? { xray: 0, ssh: 0, zivpn: 0 },
        // The panel owns the set now and reports back exactly which names it
        // shipped, so the node page still shows who landed on the box.
        users: users ?? { xray: [], ssh: [], zivpn: [] },
      });
    } catch { /* non-fatal */ }
  };

  const setAlert = async (mode: "clear" | "warning" | "critical", detail = "") => {
    try {
      const alerts = await import("./node-alerts-store");
      if (mode === "clear") {
        alerts.clearNodeAlert(`push:${row.id}`);
        return;
      }
      alerts.raiseNodeAlert({
        id: `push:${row.id}`,
        nodeId: row.id,
        severity: mode,
        label: mode === "critical" ? "Config push failed" : "Config push waiting",
        detail,
      });
    } catch { /* alert panel is best effort */ }
  };

  // Send the row we have. If the panel's registry mirror hasn't landed yet
  // (fire-and-forget write), the endpoint adopts this payload instead of
  // answering 404 "unknown node".
  // Carry this browser's account->node assignments. The panel adopts only the
  // ones its own map is missing, which closes the "the account page shows this
  // node ticked but the push says the account has no assigned node" gap caused
  // by a scope mirror write that never landed.
  let scopes: Record<string, unknown> = {};
  try {
    const { allScopes, whenScopesPersisted } = await import("./account-node-scope-store");
    await whenScopesPersisted().catch(() => false);
    scopes = allScopes();
  } catch { /* no local scopes — panel map is used as-is */ }

  const post = () =>
    fetch(`/api/nodes/${encodeURIComponent(row.id)}/push-users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      // allowEmpty: an explicit revocation (account deleted / unassigned) may
      // legitimately leave a node with zero users; without it the server's
      // wipe protection refuses the push and the deleted credentials keep
      // working on the box.
      body: JSON.stringify({ node: row, allowEmpty: opts?.allowEmpty === true, freshOutbounds: opts?.freshOutbounds === true, scopes }),
      // Applying a set creates real system users / xray clients on the box, so
      // it can legitimately take a while on a node with many accounts.
      signal: AbortSignal.timeout(90_000),
    });

  try {
    // A dropped connection ("Failed to fetch") usually means the request
    // reached the panel and was applied, but the response was lost (proxy
    // idle cut, VPN toggle). Retry once; the push is idempotent.
    let res: Response;
    try {
      res = await post();
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || (e as Error)?.name === "TimeoutError") throw e;
      await new Promise((r) => setTimeout(r, 2000));
      res = await post();
    }
    // A CDN / reverse-proxy error page (502-504, Cloudflare 520-526) means the
    // request never got a panel answer, not that the push failed. Retry once,
    // then report it as a dropped connection instead of a bare "HTTP 521".
    if (isGatewayStatus(res.status)) {
      await new Promise((r) => setTimeout(r, 3000));
      try { res = await post(); } catch { /* handled below */ }
      if (isGatewayStatus(res.status)) {
        const detail = `panel connection interrupted (HTTP ${res.status}) — check status`;
        await record(false, detail);
        await setAlert("warning", detail);
        return { ok: false, detail };
      }
    }
    if (res.status === 404) {
      // Client/server registry desync. Pull the authoritative fleet, then
      // decide: gone server-side -> drop it locally; still there -> it was a
      // race, retry once instead of raising a red alert.
      await hydrateFromServer(true).catch(() => {});
      const stillKnown = listNodes().some((n) => n.uuid === row.uuid || n.id === row.id);
      if (!stillKnown) {
        await setAlert("clear");
        return { ok: false, detail: "node no longer exists" };
      }
      res = await post();
    }
    const j = (await res.json().catch(() => ({}))) as {
      ok?: boolean; detail?: string; mirrored?: boolean; applied?: boolean;
      held?: boolean; needsAssignment?: boolean; unassigned?: string[];
      counts?: { xray: number; ssh: number; zivpn: number };
      users?: PushedUsers;
    };
    const counts = j.counts;
    const detail = j.detail || (res.ok ? "" : `HTTP ${res.status}`);

    if (res.ok && j.ok) {
      await record(true, detail || "synced", counts, j.users, { applied: j.applied === true, mirrored: j.mirrored === true });
      // The panel reports a stored-but-not-delivered push in its detail text;
      // keep a warning up in that case so it never reads as a clean sync.
      // Exception: a node that simply hasn't handshaked yet is not a failure —
      // the set is mirrored and the node pulls it on its first heartbeat, so it
      // is shown as-is instead of raising a "Config push waiting" alert.
      const queuedForHandshake = /not paired|waiting for handshake|queued for first heartbeat/i.test(detail);
      await setAlert(
        queuedForHandshake ? "clear" : detail.startsWith("saved for heartbeat") ? "warning" : "clear",
        detail,
      );
      return { ok: true, detail: detail || "synced", counts, applied: j.applied === true, mirrored: j.mirrored === true };
    }

    // A HELD push is not a delivery failure: the node is still serving its last
    // good set and nothing was lost. Recording it as "critical / will retry"
    // was what produced a permanently red node with no next step, so it is a
    // warning that names the actual fix instead.
    const held = j.held === true;
    await record(false, detail || "push failed", counts, undefined, {
      applied: false,
      mirrored: j.mirrored === true,
      held,
      needsAssignment: j.needsAssignment === true,
      unassigned: j.unassigned ?? [],
    });
    await setAlert(held ? "warning" : "critical", detail || "push failed");
    return {
      ok: false,
      detail: detail || "push failed",
      counts,
      held,
      needsAssignment: j.needsAssignment === true,
      unassigned: j.unassigned ?? [],
    };
  } catch (e) {
    const raw = (e as Error).message || "network error";
    const network = /failed to fetch|networkerror|load failed|network error/i.test(raw);
    const detail = network ? "connection to panel dropped — check status" : raw;
    await record(false, detail);
    // A lost response is not a confirmed failure; the delivery report decides.
    await setAlert(network ? "warning" : "critical", detail);
    return { ok: false, detail };
  }
}


/** Push the authoritative user set after an account lifecycle change.
 *
 * The server owns both target selection and set construction. Sending one
 * request per browser-cached node used to skip newly-added nodes when the tab's
 * registry lagged behind the durable registry, and it made account scope logic
 * exist in two places. */
export function syncAccountToNodes(
  accountId: string,
  opts?: {
    instant?: boolean;
    /** Canonical account UUID. Preferred over the legacy `vless-xxxx` id. */
    accountUuid?: string;
    /** Credential UUID alias used by older stored scopes. */
    uuid?: string;
    nodeIds?: string[];
    onDone?: (r: { node: NodeRow; result: PushUsersResult }[]) => void;
  },
) {
  // The nodes this push was meant for, so a request that never completes can
  // still be reported per node instead of as an empty (silent) result list.
  let intendedNodeIds: string[] = [];
  void import("./account-node-scope-store").then(async ({
    getScope, allScopes, whenScopesPersisted, scopesHydrated, refreshScopesFromServer,
  }) => {
    // A fresh browser tab has an empty localStorage scope map until hydration
    // finishes. Reading it early produced an empty scope override, which the
    // panel adopted and used to wipe the account's real node assignment.
    if (!scopesHydrated()) await refreshScopesFromServer().catch(() => {});
    // Hard ordering guarantee: the panel computes each node's user set from the
    // persisted scope, so no push may start while an assignment write is still
    // in flight. This is a real completion signal, not a delay.
    await whenScopesPersisted().catch(() => false);
    // Address the account by its UUID when we have one: the legacy
    // `vless-<hex>` id is a display key that no longer exists on panels that
    // migrated to account UUIDs, which is what produced 404s on push.
    const key = String(opts?.accountUuid || accountId || "").trim();
    const scope = getScope({
      id: accountId,
      accountUuid: opts?.accountUuid,
      uuid: opts?.uuid,
      planNodeIds: opts?.nodeIds,
    });
    intendedNodeIds = Array.isArray(scope?.nodes) ? scope.nodes.slice() : [];
    const res = await fetch(`/api/accounts/${encodeURIComponent(key)}/push-users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ scope, scopes: allScopes() }),
      signal: AbortSignal.timeout(90_000),
    });
    if (res.status === 404 || res.status === 405) {
      // Older panel build (or a proxy that does not know this route yet):
      // fall back to the per-node push, which computes the same server-owned
      // user set. Never leave the account undelivered because of a 404.
      const fallback = await Promise.all(
        listNodes()
          .filter((node) => node.status !== "disabled")
          .map(async (node) => ({ node, result: await pushNodeUsers(node) })),
      );
      opts?.onDone?.(fallback);
      return;
    }
    const body = (await res.json().catch(() => ({}))) as {
      results?: Array<{ nodeId: string; ok: boolean; detail: string; applied?: boolean; mirrored?: boolean; counts?: PushUsersResult["counts"]; users?: { xray: string[]; ssh: string[]; zivpn: string[] } }>;
    };
    const nodes = listNodes();
    const results = (body.results ?? []).map((result) => ({
      node: nodes.find((node) => node.id === result.nodeId || node.uuid === result.nodeId) ?? ({ id: result.nodeId } as NodeRow),
      result,
    }));
    // Record the outcome for every targeted node RIGHT NOW. Account-level
    // pushes used to leave the per-node push status untouched, so the node
    // page kept showing the pre-push state until a heartbeat (or a manual
    // "Push users") refreshed it — even though the account had already been
    // applied on the box seconds earlier.
    try {
      const [{ recordPushStatus, getPushStatus }, alerts] = await Promise.all([
        import("./node-push-status-store"),
        import("./node-alerts-store"),
      ]);
      for (const { node, result } of results) {
        const nodeId = node.id || result.nodeId;
        if (!nodeId) continue;
        recordPushStatus(nodeId, {
          ok: result.ok === true,
          applied: result.applied === true,
          mirrored: result.mirrored === true,
          detail: result.detail || (result.ok ? "synced" : "push failed"),
          counts: result.counts ?? { xray: 0, ssh: 0, zivpn: 0 },
          // The account endpoint reports counts, not names. Keep the last
          // known name list rather than blanking the node page's user list.
          users:
            result.users ??
            getPushStatus(nodeId)?.users ?? { xray: [], ssh: [], zivpn: [] },
        });
        if (result.ok) alerts.clearNodeAlert(`push:${nodeId}`);
        else
          alerts.raiseNodeAlert({
            id: `push:${nodeId}`,
            nodeId,
            severity: "critical",
            label: "Config push failed",
            detail: result.detail || "push failed",
          });
      }
    } catch { /* status/alert panels are best effort */ }
    opts?.onDone?.(results);
    // Every node the admin ticked must be accounted for. A target that comes
    // back with no result at all (registry mismatch, a node the panel dropped
    // from the request) used to disappear from the report entirely, which is
    // how "the account only landed on local-01" looked like a success.
  }).catch((error: unknown) => {
    const detail = (error as Error)?.message || "the panel did not answer the delivery request";
    const nodes = listNodes();
    const scoped = intendedNodeIds;
    opts?.onDone?.(
      scoped.map((nodeId) => ({
        node: nodes.find((n) => n.id === nodeId || n.uuid === nodeId) ?? ({ id: nodeId } as NodeRow),
        result: { ok: false, detail, counts: { xray: 0, ssh: 0, zivpn: 0 } } as PushUsersResult,
      })),
    );
  });

}

/** Re-push the current user set + enforcement policy (ports, DNS, blocklist,
 * outbounds, per-user IP / speed limits) to every enabled node. Called after a
 * routing / outbound change so every node stays identical to the panel host. */
const policyTargets = new Set<string>();
let policyTimer: ReturnType<typeof setTimeout> | undefined;
let syncAllPolicies = false;
let policyPushRunning = false;

async function drainPolicyPushes() {
  if (policyPushRunning) return;
  policyPushRunning = true;
  try {
    while (syncAllPolicies || policyTargets.size) {
      const targets = listNodes().filter(
        (node) => node.status !== "disabled" && (syncAllPolicies || policyTargets.has(node.id)),
      );
      policyTargets.clear();
      syncAllPolicies = false;
      let next = 0;
      await Promise.allSettled(Array.from({ length: Math.min(targets.length, 4) }, async () => {
        for (let node = targets[next++]; node; node = targets[next++]) {
          await pushNodeUsers(node, { freshOutbounds: true }).catch(() => {});
        }
      }));
    }
  } finally {
    policyPushRunning = false;
  }
}
export function syncPolicyToNodes(nodeId?: string) {
  if (nodeId) policyTargets.add(nodeId);
  else syncAllPolicies = true;
  if (policyTimer || policyPushRunning) return;
  policyTimer = setTimeout(() => {
    policyTimer = undefined;
    void drainPolicyPushes();
  }, 0);
}

/**
 * Strip every user from a node in real time. Called just before a node is
 * deleted from the panel so the box stops accepting the accounts' credentials
 * immediately, instead of serving them until someone runs the uninstall
 * script. Best effort — the node may already be unreachable.
 */
export async function clearNodeUsers(row: NodeRow): Promise<PushUsersResult> {
  if (row.isMaster) return { ok: true, detail: "master (in-process)" };
  const host = row.panelDomain || row.ip;
  if (!host || !row.agentPort) return { ok: false, detail: "missing panelDomain / agentPort" };
  const counts = { xray: 0, ssh: 0, zivpn: 0 };
  let policy: import("./node-policy").NodePolicyPayload;
  try {
    const { EMPTY_NODE_POLICY } = await import("./node-policy");
    policy = EMPTY_NODE_POLICY;
  } catch (e) {
    return { ok: false, detail: `module load failed: ${(e as Error).message || "unknown"}` };
  }
  // Blank the panel mirror too, so a heartbeat can't re-push the old set.
  // Both calls are hard-bounded: deleting a node must never hang on an
  // unreachable box.
  try {
    await fetch(`/api/nodes/${encodeURIComponent(row.id)}/user-set`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ xray: [], ssh: [], zivpn: [], policy }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { /* best effort */ }
  try {
    // The abort budget must only start once the request actually leaves the
    // client-side concurrency gate (rpc-gate.ts), not the moment this call is
    // queued. `AbortSignal.timeout()` starts counting immediately, so on a
    // busy node page (several RPCs already holding the gate's limited slots)
    // this fired BEFORE the request was even dispatched, and every call here
    // failed with a bare "TimeoutError: timed out" that had nothing to do
    // with the node's actual response time. Arm the timer in `onStart`,
    // exactly like `nodeRpc()` does, so queue wait time never counts against
    // the node's response budget.
    const ac = new AbortController();
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: ac.signal,
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "users.apply",
        payload: { xray: [], ssh: [], zivpn: [], policy },
        timeoutMs: 10_000,
      }),
    }, { onStart: () => setTimeout(() => ac.abort(), 15_000) });
    const j = await res.json().catch(() => ({} as { ok?: boolean; error?: string; status?: number }));
    if (!res.ok || !j.ok) return { ok: false, detail: j.error || `HTTP ${j.status ?? res.status}`, counts };
    return { ok: true, detail: "all users removed from node", counts };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", counts };
  }
}



/** Pull recent service logs (xray / zivpn / ssh / nginx / agent / certificate)
 * from a node agent, proxied through the TLS-pinning RPC route. */
export async function fetchNodeLogs(
  row: NodeRow,
  opts?: { units?: string[]; lines?: number },
): Promise<{ ok: boolean; detail: string; logs: Record<string, string> }> {
  const host = row.panelDomain || row.vpnDomain || row.ip;
  // The master/local node has no agent host+port to dial — its services run on
  // the same box as the panel, so read the journal directly instead of
  // reporting "missing host / agentPort" forever.
  if (row.isMaster || row.id === "local-01" || !host || !row.agentPort) {
    try {
      const j = await api.system.logs(opts?.units, opts?.lines ?? 60);
      return { ok: true, detail: "ok · local journal", logs: (j?.logs ?? {}) as Record<string, string> };
    } catch (e) {
      return { ok: false, detail: (e as Error).message || "journal unavailable", logs: {} };
    }
  }
  // Ask for exactly the units the caller wants. Requesting the whole stack in
  // one call is what made old agents (sequential journal reads) blow past the
  // RPC deadline with "TimeoutError: timed out"; if the wide call still fails
  // we retry with a single unit and fewer lines so the card shows something.
  const attempt = async (units: string[] | undefined, lines: number) => {
    // Same bug as clearNodeUsers()/pushUsers() above: without a bounded
    // client-side abort, a queued/hung request never resolves and the card
    // spins on "loading…" forever; with a pre-armed AbortSignal.timeout it
    // aborted before the request even left the gate queue. Arm it in
    // `onStart`, sized just above the server's own `logs` deadline
    // (methodTimeoutMs), so it only fires for a genuinely unresponsive node.
    const ac = new AbortController();
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: ac.signal,
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "logs",
        payload: { units, lines },
      }),
    }, { onStart: () => setTimeout(() => ac.abort(), methodTimeoutMs("logs", undefined, CLIENT_DEFAULT_TIMEOUT_MS) + 1_000) });
    const j = await res.json().catch(() => ({} as { ok?: boolean; error?: string; status?: number; node?: { logs?: Record<string, string> } }));
    if (!res.ok || !j.ok) return { ok: false, detail: j.error || `HTTP ${j.status ?? res.status}`, logs: {} };
    return { ok: true, detail: "ok · TLS-pinned", logs: (j.node?.logs ?? {}) as Record<string, string> };
  };
  try {
    const first = await attempt(opts?.units, opts?.lines ?? 60);
    if (first.ok) return first;
    const one = opts?.units?.[0];
    if (one) {
      const retry = await attempt([one], Math.min(40, opts?.lines ?? 60));
      if (retry.ok) return { ...retry, detail: "ok · partial (slow node)" };
    }
    return first;
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", logs: {} };
  }
}


/**
 * Ask the node's agent to issue (or renew) a single SAN certificate that covers
 * every hostname the node must terminate TLS for — the root VPN domain plus any
 * per-protocol / per-transport domain overrides. The agent runs acme.sh with
 * the nginx http-01 webroot and reloads xray / zivpn / nginx afterwards.
 */
export async function issueNodeCerts(
  row: NodeRow,
  domains: string[],
  remove: string[] = [],
): Promise<{ ok: boolean; detail: string; log: string; issued: string[] }> {
  const list = [...new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  if (list.length === 0) return { ok: false, detail: "no domains configured", log: "", issued: [] };
  if (row.isMaster) {
    return { ok: false, detail: "master panel manages its own certificate", log: "", issued: [] };
  }
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (!host || !row.agentPort) return { ok: false, detail: "missing host / agentPort", log: "", issued: [] };
  try {
    async function call(payload: Record<string, unknown>, timeoutMs: number) {
      const res = await rpcFetch("/api/public/node-rpc", {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs + 5_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
          bearer: row.bearerSecret || undefined, method: "cert.issue", timeoutMs, payload,
        }),
      });
      const reply = await res.json().catch(() => ({}));
      const result = reply.node ?? reply.data ?? reply;
      if (!res.ok || !reply.ok || result.ok === false) {
        return { ok: false, error: result.error || reply.error || `HTTP ${reply.status ?? res.status}`, log: result.log };
      }
      return result;
    }
    const request = { domains: list, ...(remove.length ? { remove } : {}), background: true };
    const deadline = Date.now() + 330_000;
    let node = await call(request, 300_000);
    while (node.pending && Date.now() < deadline) {
      const jobId = node.jobId;
      const waitOnly = node.differentRequest === true;
      do {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        node = await call({ jobId }, 10_000);
      } while (node.pending && Date.now() < deadline);
      if (waitOnly && !node.pending && Date.now() < deadline) node = await call(request, 15_000);
    }
    if (node.pending || node.ok === false) {
      return { ok: false, detail: node.error || "Certificate job is still running. Retry to check its result.", log: node.log ?? "", issued: [] };
    }
    return {
      ok: true,
      detail: `${node.kind ?? "letsencrypt"} · ${(node.issued ?? list).length} domain(s)`,
      log: node.log ?? "",
      issued: node.issued ?? list,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", log: "", issued: [] };
  }
}

/**
 * Fetch the PUBLIC certificate chain a node is serving so an admin can paste
 * it into a CDN's origin-certificate field. The private key never leaves the
 * node — the agent only reads fullchain.pem.
 */
export async function exportNodeCert(
  row: NodeRow,
): Promise<{ ok: boolean; detail: string; fullchain: string; issuedAt?: number; domains?: string[] }> {
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (!host || !row.agentPort) return { ok: false, detail: "missing host / agentPort", fullchain: "" };
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "cert.export",
        payload: {},
      }),
    });
    const j = await res.json().catch(() => ({} as any));
    const node = (j?.node ?? {}) as { fullchain?: string; issuedAt?: number; domains?: string[]; error?: string };
    if (!res.ok || !j?.ok || !node.fullchain) {
      return { ok: false, detail: node.error || j?.error || `HTTP ${j?.status ?? res.status}`, fullchain: "" };
    }
    return { ok: true, detail: "certificate exported", fullchain: node.fullchain, issuedAt: node.issuedAt, domains: node.domains };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", fullchain: "" };
  }
}



/**
 * Restart one systemd-managed service on a specific node (xray / nginx /
 * zivpn / ssh). Panel-wide restarts are gone — maintenance is per node.
 */
export async function restartNodeService(
  row: NodeRow,
  service: "xray" | "nginx" | "zivpn" | "ssh",
): Promise<{ ok: boolean; detail: string }> {
  if (row.isMaster) {
    try {
      const { api } = await import("@/lib/api");
      await api.system.restartService(service === "ssh" ? "autoscript-ssh-ws" : service);
      return { ok: true, detail: "restarted (master)" };
    } catch (e) {
      return { ok: false, detail: (e as Error).message || "failed" };
    }
  }
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (!host || !row.agentPort) return { ok: false, detail: "missing host / agentPort" };
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "service.restart",
        payload: { service },
      }),
    });
    const j = await res.json().catch(() => ({} as any));
    if (!res.ok || !j.ok) return { ok: false, detail: j?.error || `HTTP ${j?.status ?? res.status}` };
    return { ok: true, detail: "restarted · TLS-pinned" };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error" };
  }
}

/** Low-level signed RPC to one node. Returns the agent's JSON answer.
 *  Exported so callers can invoke methods that don't have a dedicated
 *  wrapper (e.g. `node.config` from the detail page's Enable/Disable). */
export async function nodeRpc(
  row: NodeRow,
  method: string,
  payload: Record<string, unknown> = {},
  opts: { timeoutMs?: number } = {},
): Promise<{ ok: boolean; detail: string; data?: any }> {
  const domainConfigured = Boolean(row.panelDomain.trim());
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (!host || !row.agentPort) return { ok: false, detail: "missing panel domain / agent port — configure the node panel domain before retrying" };
  // Keep the IP fallback for recovery, but never hide a missing management domain.
  const domainWarning = domainConfigured ? "" : " (panel domain missing; using raw IP)";
  // Client-side deadline slightly above the server's own per-method timeout, so
  // a hung connection can never leave a UI spinner stuck forever. The timer is
  // armed by the gate once the request actually starts, so queue wait time does
  // not eat into the node's response budget.
  //
  // The default comes from the SHARED per-method table the proxy enforces —
  // hard-coding 15 s here meant `agent.update` (300 s server budget) was aborted
  // by the browser after 16 s and reported as "Node update failed ·
  // TimeoutError: timed out" while the node was still rebuilding fine.
  const ac = new AbortController();
  const effectiveTimeoutMs = methodTimeoutMs(method, opts.timeoutMs, CLIENT_DEFAULT_TIMEOUT_MS);
  const budget = effectiveTimeoutMs + 1_000;

  let timer: ReturnType<typeof setTimeout> | undefined;
  // Long methods (users.push 90s, agent.update / node.rebuild 300s) legitimately
  // sit pending. Without a signal that is indistinguishable from a hang, so the
  // node is marked "slow to respond" after SLOW_RPC_MS and cleared on reply.
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      signal: ac.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method, payload,
        timeoutMs: effectiveTimeoutMs,
      }),
    }, { onStart: () => {
      timer = setTimeout(() => ac.abort(), budget);
      slowTimer = setTimeout(() => markRpcSlow(row.id, method), slowThresholdFor(method));
    } });


    const j = await res.json().catch(() => ({} as any));
    if (!res.ok || !j.ok) {
      // The node-rpc proxy wraps the agent's own reply under `node`. When the
      // proxy call itself succeeded but the agent returned `{ok:false, error}`
      // (e.g. `agent.update` with no updater installed), the useful message is
      // in j.node.error — surfacing only j.error made those failures look
      // like a generic "HTTP 200" to the operator.
      const nodeErr = (j?.node && typeof j.node === "object" && "error" in j.node)
        ? String((j.node as { error?: unknown }).error ?? "")
        : "";
      const detail = j?.error || nodeErr || `HTTP ${j?.status ?? res.status}`;
      return { ok: false, detail };
    }
    return { ok: true, detail: `ok · TLS-pinned${domainWarning}`, data: j.data ?? j.result ?? j };
  } catch (e) {
    const err = e as Error;
    if (err?.name === "AbortError") return { ok: false, detail: `timeout after ${budget}ms` };
    return { ok: false, detail: err.message || "network error" };
  } finally {
    if (timer) clearTimeout(timer);
    if (slowTimer) clearTimeout(slowTimer);
    clearRpcSlow(row.id);
  }
}

// ── Slow-RPC visibility (Fix 4) ───────────────────────────────────────────
// A node-rpc call can legitimately stay open for 90–300s. The UI must be able
// to say "this node is busy" instead of leaving the operator with a silently
// pending request that looks identical to a hang.
export const SLOW_RPC_MS = 6_000;
// Some methods are SUPPOSED to take a long time — a speedtest holds the socket
// for the whole measurement, an update reinstalls the agent. Flagging those as
// "slow to respond" after 6s was pure noise ("waiting on net.speedtest" on every
// node page). They get their own threshold and their own wording.
export const LONG_RPC_MS: Record<string, number> = {
  "net.speedtest": 60_000,
  "net.probe": 30_000,
  "users.push": 45_000,
  "users.apply": 45_000,
  "agent.update": 150_000,
  "node.rebuild": 240_000,
  "net.paths.heal": 180_000,
  "node.resync_config": 120_000,
  "node.restart": 60_000,
};
/** Human wording for the methods that are expected to run long. */
export const LONG_RPC_LABELS: Record<string, string> = {
  "net.speedtest": "measuring this node's uplink",
  "net.probe": "probing this node's network",
  "users.push": "applying accounts on the node",
  "users.apply": "applying accounts on the node",
  "agent.update": "updating the node agent",
  "node.rebuild": "rebuilding the node",
  "net.paths.heal": "repairing client paths",
  "node.resync_config": "rebuilding node config",
  "node.restart": "restarting node services",
};
function slowThresholdFor(method: string) {
  return LONG_RPC_MS[method] ?? SLOW_RPC_MS;
}
const slowNodes = new Map<string, string>(); // nodeId -> method still pending
const slowSubs = new Set<() => void>();


function emitSlow() {
  for (const fn of slowSubs) fn();
}
function markRpcSlow(nodeId: string, method: string) {
  slowNodes.set(nodeId, method);
  emitSlow();
}
function clearRpcSlow(nodeId: string) {
  if (slowNodes.delete(nodeId)) emitSlow();
}

/** Reactive: the method currently hanging on this node, or "" when healthy. */
export function useNodeRpcSlow(nodeId: string): string {
  const [v, setV] = useState(() => slowNodes.get(nodeId) ?? "");
  useEffect(() => {
    const sync = () => setV(slowNodes.get(nodeId) ?? "");
    slowSubs.add(sync);
    sync();
    return () => { slowSubs.delete(sync); };
  }, [nodeId]);
  return v;
}


/** Wipe every log the node keeps (journal, nginx, xray, auth). */
export async function purgeNodeLogs(row: NodeRow, deep = false) {
  return nodeRpc(row, "logs.purge", { deep });
}

/** Re-push the control-plane firewall allowlist to a live node. */
export async function applyNodeFirewall(row: NodeRow, allowedPanelIps?: string[]) {
  return nodeRpc(row, "firewall.apply", {
    port: row.agentPort,
    allowedPanelIps: allowedPanelIps ?? row.allowedPanelIps ?? [],
  });
}

/** Toggle BBR + re-apply the network tuning on a node without a reinstall. */
export async function tuneNode(row: NodeRow, bbr = true) {
  return nodeRpc(row, "system.tune", { bbr });
}

/** Pull a node's restorable state so the panel can archive it with its own backups. */
export async function backupNode(row: NodeRow) {
  return nodeRpc(row, "backup.snapshot", {});
}

/** Restart every service plane on a node AND the agent itself. */
export async function restartNode(row: NodeRow) {
  return nodeRpc(row, "node.restart", {});
}

/** Stop the node agent (systemctl stop autoscript-node). Node stays down
 *  until an admin starts it again — used by the bulk "Stop all" action. */
export async function stopNodeAgent(row: NodeRow) {
  return nodeRpc(row, "agent.stop", {});
}

/** Stop the traffic planes (xray/zivpn) but leave the agent running, so the
 *  panel can still read NIC counters and resume the node later. Used by the
 *  NIC-quota supervisor: marking a row "disabled" in the panel alone never
 *  stopped the box from serving traffic and blowing past the provider cap. */
export async function haltNodeTraffic(row: NodeRow, reason = "nic quota") {
  return nodeRpc(row, "vpn.halt", { reason });
}

/** Undo haltNodeTraffic — restart the planes we stopped. */
export async function resumeNodeTraffic(row: NodeRow) {
  return nodeRpc(row, "vpn.halt", { resume: true });
}

/** Cheap liveness probe — proves the agent process is actually alive. */
export async function pingNode(row: NodeRow) {
  return nodeRpc(row, "ping", {});
}

/** "Start" a node. A stopped agent cannot receive RPC (nothing is listening),
 *  so we re-enable it in the panel and then probe it: if the probe answers the
 *  node is genuinely back, otherwise we report that the remote agent is still
 *  down and needs `systemctl start autoscript-node` on the box itself. */
export async function startNodeAgent(row: NodeRow): Promise<{ ok: boolean; detail: string }> {
  const res = await pingNode(row);
  if (res.ok) return { ok: true, detail: "agent alive" };
  return { ok: false, detail: describeRpcFailure(row, res.detail) };
}

/** Machine-readable class of an RPC failure. Bug 3: everything used to collapse
 *  to "agent unreachable — run systemctl start autoscript-node", which hid the
 *  two failures that actually happen most (node clock skew and a stale TLS/
 *  bearer pin after a reinstall) behind advice that does not help. */
export type RpcFailureKind =
  | "clock-skew" | "bad-secret" | "pin-mismatch" | "not-configured" | "timeout" | "unreachable";

export function classifyRpcFailure(detail: string): RpcFailureKind {
  const d = (detail || "").toLowerCase();
  if (/clock skew|stale request|bad timestamp/.test(d)) return "clock-skew";
  if (/bad signature|bad bearer|signature required|unauthorized|\b401\b/.test(d)) return "bad-secret";
  if (/fingerprint|pin|not paired|certificate|tls/.test(d)) return "pin-mismatch";
  if (/missing host|agentport/.test(d)) return "not-configured";
  if (/timeout|timed out|abort/.test(d)) return "timeout";
  return "unreachable";
}

/** Operator-facing sentence for a failed RPC, matched to the real cause. */
export function describeRpcFailure(row: NodeRow, detail: string): string {
  const where = row.panelDomain || row.ip || row.id;
  switch (classifyRpcFailure(detail)) {
    case "clock-skew":
      return `clock out of sync on ${where} — the node rejected our signed request. Run "timedatectl set-ntp true" (or install chrony) on the node (${detail})`;
    case "bad-secret":
      return `node rejected our credentials on ${where} — the panel's bearer/shared secret no longer matches the node. Re-pair the node or re-run the node installer (${detail})`;
    case "pin-mismatch":
      return `TLS pin mismatch for ${where} — the node was reinstalled with a new certificate. Wait for the next heartbeat to re-pin, or re-pair the node (${detail})`;
    case "not-configured":
      return `node ${row.id} has no reachable address — set its panel domain/IP and agent port in Nodes → Edit (${detail})`;
    case "timeout":
      return `no answer from ${where} within the deadline — the agent port may be firewalled, or the box is IPv6-only (${detail})`;
    default:
      return `agent unreachable — run "systemctl start autoscript-node" on ${where} (${detail})`;
  }
}


/** Read the semver the agent currently runs (1.0.0 style). Empty when the
 *  node is unreachable or predates version reporting. */
export async function getNodeAgentVersion(row: NodeRow): Promise<string> {
  // Version is included in every signed heartbeat and copied into the durable
  // node row. Reading it must not serially issue `agent.version` then `ping`
  // on every card render: older agents do not implement agent.version, so
  // that double timeout made the entire node UI feel slow despite a healthy
  // heartbeat. RPC is only a recovery fallback while the first beat arrives.
  const cached = String(row.version ?? "").replace(/^v/i, "").trim();
  if (cached && cached !== "pending" && cached !== "node-1" && /^[0-9]+\.[0-9]+\.[0-9]+/.test(cached)) {
    return cached;
  }
  const probe = async (method: string) => {
    const r = await nodeRpc(row, method, {});
    if (!r.ok) return "";
    const d = r.data as any;
    const v = d?.agentVersion ?? d?.node?.agentVersion ?? "";
    const version = typeof v === "string" ? v.replace(/^v/i, "") : "";
    if (version) rememberVersion(row.id, version);
    return version;
  };
  return (await probe("agent.version")) || (await probe("ping"));
}

/** Persist the version a node reported so the fleet UI shows it immediately,
 *  without waiting for the next heartbeat. */
function rememberVersion(nodeId: string, version: string) {
  if (!version) return;
  const rows = listNodes();
  const idx = rows.findIndex((r) => r.id === nodeId);
  if (idx < 0 || rows[idx].version === version) return;
  rows[idx] = { ...rows[idx], version };
  saveNodes(rows);
}

/** Safe node update pipeline. The agent owns the on-box work: snapshot all
 *  configs, update binaries/scripts, regenerate configs, restart/reload Xray
 *  and friends, run health checks, and rollback on failure. New agents expose
 *  one atomic `agent.update_safe` RPC; older agents are driven through the same
 *  steps from the panel so bulk update can continue past individual failures.
 *
 *  The node pulls the latest published code from GitHub through the panel
 *  (`/api/public/node-agent.tar.gz`) and rebuilds itself. Afterwards we poll
 *  the agent until it answers again and report the confirmed semver. */
/** The node version this panel build ships (from /api/public/node-agent-version).
 *  Used to confirm an update actually landed on the box. */
async function getPanelNodeVersion(): Promise<string> {
  try {
    // Both FastAPI and the TanStack server handle this path now; we prefer
    // the stable /api/public/ prefix.
    const res = await fetch("/api/public/node-agent-version", { cache: "no-store" });
    if (!res.ok) {
      // Fallback for older installs where the API might be routed slightly differently
      const alt = await fetch("/api/panel/node-agent-version", { cache: "no-store" });
      if (!alt.ok) return "";
      const j = (await alt.json()) as { version?: string };
      return (j.version || "").replace(/^v/i, "").trim();
    }
    const j = (await res.json()) as { version?: string };
    const v = (j.version || "").replace(/^v/i, "").trim();
    return /^\d+\.\d+\.\d+/.test(v) ? v : "";
  } catch {
    return "";
  }
}

export async function resyncNodeConfig(row: NodeRow): Promise<{ ok: boolean; detail: string; steps?: Record<string, any> }> {
  try {
    const res = await fetch(`/api/nodes/${encodeURIComponent(row.id)}/resync-config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ node: row }),
    });
    const j = await res.json().catch(() => ({} as any));
    return { ok: res.ok && j?.ok, detail: j?.detail || j?.error || `HTTP ${res.status}`, steps: j?.steps };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error" };
  }
}

export async function updateNodeAgent(
  row: NodeRow,
): Promise<{ ok: boolean; detail: string; version?: string; previousVersion?: string }> {
  const before = (await getNodeAgentVersion(row)) || (/^\d+\.\d+\.\d+/.test(row.version || "") ? row.version : "");
  const target = await getPanelNodeVersion();

  const run = async (): Promise<{ ok: boolean; detail: string }> => {
    const safe = await nodeRpc(row, "agent.update_safe", {
      preserve: ["vpnDomain", "trafficLimitGiB", "xray", "tls", "reality", "certificates", "ports", "routing", "transports", "customConfig"],
      rebuild: true,
      healthChecks: ["agent", "xray", "api", "heartbeat", "traffic", "client-configs"],
      rollbackOnFailure: true,
    });
    // ZIVPN is an optional plane. Agents older than 2.4.1 abort update_safe
    // with "health failed: zivpn", which permanently pins those boxes to old
    // code — including the very build that fixes the check. Treat a
    // zivpn-only health failure as non-blocking and run the plain updater.
    if (!safe.ok && /health failed:\s*zivpn\s*$/i.test(safe.detail)) {
      const forced = await nodeRpc(row, "agent.update", {});
      if (forced.ok) return { ok: true, detail: "updated (zivpn plane skipped — optional)" };
      return { ok: false, detail: `zivpn health failed and update retry failed: ${forced.detail}` };
    }
    if (!safe.ok && /health failed|restart failed/i.test(safe.detail)) {
      const forced = await nodeRpc(row, "agent.update", {});
      if (forced.ok) return { ok: true, detail: `updated (pre-update check reported: ${safe.detail})` };
      return { ok: false, detail: `${safe.detail} · direct update failed: ${forced.detail}` };
    }
    if (safe.ok || !/unknown|not found|unsupported/i.test(safe.detail)) return safe;

    const steps: Array<[string, string, Record<string, unknown>]> = [
      ["backup", "backup.snapshot", { reason: "pre-update" }],
      ["update", "agent.update", {}],
      ["rebuild", "node.rebuild", { preserveLocalConfig: true, regenerateUsers: true }],
      ["restart", "node.restart", {}],
      ["health", "node.health", { requireTraffic: false }],
    ];
    const done: string[] = [];
    for (const [label, method, params] of steps) {
      const res = await nodeRpc(row, method, params);
      if (!res.ok) {
        await nodeRpc(row, "backup.restore_latest", { reason: `update failed during ${label}` })
          .catch(() => ({ ok: false, detail: "rollback rpc failed" }));
        return { ok: false, detail: `${label} failed: ${res.detail} · rollback requested` };
      }
      done.push(label);
    }
    return { ok: true, detail: `completed ${done.join(" → ")}` };
  };

  const res = await run();
  if (!res.ok) return { ...res, previousVersion: before };

  // Confirm the rebuild: wait for the agent to come back and read its version.
  let after = "";
  for (let i = 0; i < 120 && !after; i++) {  // the updater rebuilds the venv; allow ~4 min
    await new Promise((r) => setTimeout(r, 2000));
    after = await getNodeAgentVersion(row);
  }
  if (!after) {
    return {
      ok: false,
      detail: "node did not report back after rebuilding — it may still be restarting",
      previousVersion: before,
    };
  }
  rememberVersion(row.id, after);
  if (target && after !== target) {
    return {
      ok: false,
      detail:
        `node still reports v${after} but the panel ships v${target} — the box did not install the new code. ` +
        `Check /var/log/autoscript/agent-update.log on the node (the updater must be able to download ` +
        `MASTER/api/public/node-agent.tar.gz).`,
      version: after,
      previousVersion: before,
    };
  }
  const detail = before && before !== after
    ? `rebuilt from latest code · v${before} → v${after}`
    : `rebuilt from latest code · running v${after}`;
  return { ok: true, detail, version: after, previousVersion: before };
}


/** Fleet-wide helpers — every enabled, non-master node. */
/** The panel's own box. It ships with the panel, so it must never require the
 *  admin to press Update: whenever the panel is newer than what the local
 *  agent reports, the local node updates itself. Remote nodes stay manual. */
export function localNodeRow(): NodeRow | undefined {
  return listNodes().find(
    (r) => r.id === "local-01" && !r.isMaster && r.status !== "disabled" && r.agentPort > 0,
  );
}

let __localSelfUpdate: Promise<{ ok: boolean; detail: string; version?: string; skipped?: boolean }> | null = null;
/** Remembers "the local node already runs the panel's version" so revisiting
 *  the page does not re-run the updater every time. */
let __localUpToDate = "";
/** After a failed/impossible attempt, back off instead of starting another
 *  ~4-minute update run on every visit — that is what pinned the local node
 *  card to "updating…" forever. */
const LOCAL_BACKOFF_KEY = "grvpn:local-self-update-next";
let __localNextAttempt = (() => {
  try { return typeof window === "undefined" ? 0 : Number(window.sessionStorage.getItem(LOCAL_BACKOFF_KEY) ?? 0) || 0; } catch { return 0; }
})();
function setLocalBackoff(until: number) {
  __localNextAttempt = until;
  try { window.sessionStorage.setItem(LOCAL_BACKOFF_KEY, String(until)); } catch { /* ignore */ }
}

function sameVersion(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (v: string | null | undefined) => String(v ?? "").trim().replace(/^v/i, "");
  return !!n(a) && n(a) === n(b);
}

export async function autoUpdateLocalNode(opts?: {
  /** Fires ONLY when a real update run begins (never on a skip), so the UI can
   *  show its amber "updating…" badge exactly while work happens. */
  onStart?: () => void;
}): Promise<{
  ok: boolean; detail: string; version?: string; skipped?: boolean;
}> {
  if (__localSelfUpdate) return __localSelfUpdate;
  __localSelfUpdate = (async () => {
    const row = localNodeRow();
    if (!row) return { ok: true, detail: "no local agent node", skipped: true };
    const target = await getPanelNodeVersion();
    if (!target) return { ok: true, detail: "panel version unknown", skipped: true };
    if (__localUpToDate === target) return { ok: true, detail: `already on v${target}`, skipped: true };
    if (Date.now() < __localNextAttempt) {
      return { ok: true, detail: "previous self-update attempt failed — backing off", skipped: true };
    }
    const current = await getNodeAgentVersion(row);
    if (sameVersion(current, target)) {
      __localUpToDate = target;
      return { ok: true, detail: `already on v${target}`, skipped: true };
    }
    // An unreachable agent reports no version at all. Updating it cannot work
    // (the RPC never lands) and the confirm loop would spin ~4 minutes with the
    // card stuck amber. Skip and say so instead.
    if (!current) {
      setLocalBackoff(Date.now() + 10 * 60_000);
      return { ok: true, detail: "local agent is not answering — nothing to update", skipped: true };
    }
    opts?.onStart?.();
    const res = await updateNodeAgent(row);
    if (res.ok && res.version) __localUpToDate = res.version;
    // An update that ends on a different version will not converge by
    // retrying on every visit (that is what kept showing "updating…" each
    // time the page opened), so back off instead.
    if (!res.ok || !sameVersion(res.version, target)) setLocalBackoff(Date.now() + 6 * 60 * 60_000);
    return { ...res, skipped: false };
  })();
  try {
    return await __localSelfUpdate;
  } finally {
    // Allow another attempt later (next visit / after a failed run).
    setTimeout(() => { __localSelfUpdate = null; }, 60_000);
  }
}

export async function forEachNode(
  fn: (row: NodeRow) => Promise<{ ok: boolean; detail: string }>,
): Promise<{ ok: number; failed: number; details: string[] }> {
  const rows = listNodes().filter((r) => !r.isMaster && r.status !== "disabled");
  let ok = 0, failed = 0;
  const details: string[] = [];
  for (const r of rows) {
    const res = await fn(r);
    if (res.ok) ok++; else { failed++; details.push(`${r.id}: ${res.detail}`); }
  }
  return { ok, failed, details };
}


/** Human label for a node's location: city + its per-city sequence, e.g. "MIL 02". */
export function cityLabel(city?: string | null, seq?: number | null): string {
  const c = (city || "").trim();
  if (!c) return "";
  const s = typeof seq === "number" && seq > 0 ? ` ${String(seq).padStart(2, "0")}` : "";
  return `${c.toUpperCase()}${s}`;
}

/* ── Per-node Xray-core version ──────────────────────────────────────────
 * Each node pins its own Xray build. The panel reads what's running and can
 * upgrade or downgrade that node alone (official install-release.sh on the
 * node, then a service restart). Nothing is fleet-wide.
 */
export interface XrayVersionInfo {
  ok: boolean;
  detail: string;
  version: string;
  releases: string[];
}

export async function fetchNodeXrayVersion(
  row: NodeRow,
  withReleases = true,
): Promise<XrayVersionInfo> {
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (row.isMaster) return { ok: false, detail: "master Xray is managed by the panel installer", version: "", releases: [] };
  if (!host || !row.agentPort) return { ok: false, detail: "missing host / agentPort", version: "", releases: [] };
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "xray.version",
        payload: { withReleases, limit: 30 },
        timeoutMs: 15000,
      }),
    });
    const j = await res.json().catch(() => ({} as any));
    if (!res.ok || !j.ok) return { ok: false, detail: j?.error || `HTTP ${j?.status ?? res.status}`, version: "", releases: [] };
    return {
      ok: true,
      detail: "ok · TLS-pinned",
      version: String(j.node?.version ?? ""),
      releases: Array.isArray(j.node?.releases) ? (j.node.releases as string[]) : [],
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", version: "", releases: [] };
  }
}

export async function installNodeXrayVersion(
  row: NodeRow,
  version: string,
): Promise<{ ok: boolean; detail: string; before: string; after: string; log: string }> {
  const want = version.trim().replace(/^v/i, "");
  if (!want) return { ok: false, detail: "pick a version first", before: "", after: "", log: "" };
  const host = row.panelDomain || row.vpnDomain || row.ip;
  if (row.isMaster) return { ok: false, detail: "master Xray is managed by the panel installer", before: "", after: "", log: "" };
  if (!host || !row.agentPort) return { ok: false, detail: "missing host / agentPort", before: "", after: "", log: "" };
  try {
    const res = await rpcFetch("/api/public/node-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId: row.id, host, fallbackHost: row.ip || undefined, ip: row.ip || undefined, port: row.agentPort,
        bearer: row.bearerSecret || undefined,
        method: "xray.install",
        payload: { version: want },
        timeoutMs: 240000,
      }),
    });
    const j = await res.json().catch(() => ({} as any));
    const node = (j?.node ?? {}) as { ok?: boolean; before?: string; after?: string; log?: string; error?: string };
    if (!res.ok || !j?.ok || node.ok === false) {
      return {
        ok: false,
        detail: node.error || j?.error || `HTTP ${j?.status ?? res.status}`,
        before: node.before ?? "", after: node.after ?? "", log: node.log ?? "",
      };
    }
    return {
      ok: true,
      detail: `Xray ${node.before || "?"} → ${node.after || want}`,
      before: node.before ?? "", after: node.after ?? want, log: node.log ?? "",
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", before: "", after: "", log: "" };
  }
}

// -------------------------------------------------------------------------
// Reactive read hook.
//
// `listNodes()` is a synchronous snapshot: a component that called it once
// kept rendering the fleet as it was at mount, so status dots ("online" /
// "offline"), versions and traffic only changed after a manual browser
// reload. This hook re-reads the registry on every registry write, on server
// hydration, on cross-tab storage events and on a short timer (status is
// time-derived from `lastSeenAt`), and only re-renders when something really
// changed.
// -------------------------------------------------------------------------
export function useNodes(): NodeRow[] {
  const [rows, setRows] = useState<NodeRow[]>(() => (typeof window === "undefined" ? [] : listNodes()));
  const sigRef = useRef("");
  useEffect(() => {
    const sync = () => {
      const next = listNodes();
      const sig = next
        .map((n) => `${n.id}|${n.status}|${n.lastSeenAt ?? 0}|${n.version}|${(n.downServices ?? []).join(",")}|${n.tag}|${n.country}|${n.trafficUsedBytes ?? 0}`)
        .join(";");
      if (sig === sigRef.current) return;
      sigRef.current = sig;
      setRows(next);
    };
    sync();
    const t = window.setInterval(sync, 2_000);
    window.addEventListener(NODES_CHANGED, sync);
    window.addEventListener(NODES_HYDRATED, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.clearInterval(t);
      window.removeEventListener(NODES_CHANGED, sync);
      window.removeEventListener(NODES_HYDRATED, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return rows;
}

// -------------------------------------------------------------------------
// Per-protocol management on an installed node (agent >= 2.49.0).
// The node runs the job detached; the panel polls `service.manage.status`.

import { serviceActionAllowed, type ManagedService, type ServiceAction } from "./node-service-state";
export { addonInstallEnv, serviceActionAllowed } from "./node-service-state";
export type { ManagedService, ServiceAction } from "./node-service-state";

export interface ServiceJob {
  service?: ManagedService;
  action?: ServiceAction;
  state: "idle" | "running" | "ok" | "failed";
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  log?: string;
}

export async function manageNodeService(
  row: NodeRow,
  service: ManagedService,
  action: ServiceAction,
): Promise<{ ok: boolean; detail: string }> {
  if (row.isMaster) return { ok: false, detail: "the panel server's own protocols are managed by the panel installer" };
  if (!serviceActionAllowed(service, action)) {
    return { ok: false, detail: "SSH is also how you log in to this server, so it cannot be turned off or removed" };
  }
  const r = await nodeRpc(row, "service.manage", { service, action });
  const node = (r.data?.node ?? r.data ?? {}) as { ok?: boolean; error?: string };
  if (!r.ok || node.ok === false) {
    const raw = node.error || r.detail;
    // Agents before 2.49.0 have no such endpoint.
    const detail = /404|not found/i.test(raw) ? "update this server first — its agent is too old for protocol management" : raw;
    return { ok: false, detail };
  }
  return { ok: true, detail: "started" };
}

export async function getNodeServiceJob(row: NodeRow): Promise<{ ok: boolean; job: ServiceJob; off: string[]; detail: string }> {
  const r = await nodeRpc(row, "service.manage.status", {});
  const node = (r.data?.node ?? r.data ?? {}) as { job?: ServiceJob; off?: string[] };
  return {
    ok: r.ok,
    job: node.job && typeof node.job === "object" ? node.job : { state: "idle" },
    off: Array.isArray(node.off) ? node.off : [],
    detail: r.detail,
  };
}
