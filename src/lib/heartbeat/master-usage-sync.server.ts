// Server-side master (local node) usage collector.
//
// Why this exists: the local/master node runs no Python node agent, so nothing
// ever POSTs a heartbeat for it. The only thing that mirrored its per-account
// SSH + Xray counters into the fleet ledger was src/lib/master-beat.ts, which
// runs IN THE BROWSER. The scheduler's "master-beat" maintenance job called
// fetchMasterBeat() server-side, where it returns {} immediately
// (`typeof window === "undefined"`), so it was a no-op.
//
// Consequence: with no admin tab open, the local node's usage was never
// sampled. Totals eventually caught up (the snapshot is cumulative), but every
// byte moved while the panel was closed got credited to the minute/hour the
// tab was finally opened — so LAST HOUR / TODAY / graphs under-reported for
// hours and then over-reported in one spike, while remote nodes (which report
// on their own 1 s/60 s cadence) were accurate.
//
// This module pulls the panel's own authoritative account counters directly
// from the local panel API and feeds them to the exact same ledger entry point
// the browser bridge uses (syncMasterUserUsage). Same baseline, same
// never-regress and never-double-count rules — it just no longer depends on a
// human having the dashboard open.

import { readNodeRows } from "@/lib/fleet.server";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { syncMasterUserUsage } from "@/lib/heartbeat/ssh-ingest.server";

interface PanelAccount {
  id?: string;
  username?: string;
  protocol?: string;
  localUsedBytes?: number;
  local_used_bytes?: number;
}

/** Base URL of the panel's own API (Python backend on the panel VPS). */
function panelApiBase(): string {
  const raw = process.env["PANEL_API_URL"] ?? process.env["PANEL_BACKEND_URL"] ?? "http://127.0.0.1:8002";
  return raw.replace(/\/+$/, "");
}

/** Id of the master row, falling back to the installer's default. */
function masterNodeId(): string {
  const rows = readNodeRows();
  return rows.find((r) => r.isMaster)?.id ?? "local-01";
}

async function fetchPanelAccounts(): Promise<PanelAccount[] | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(`${panelApiBase()}/api/accounts`, {
      headers: { accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    const rows = Array.isArray(body)
      ? body
      : Array.isArray((body as { accounts?: unknown })?.accounts)
        ? ((body as { accounts: unknown[] }).accounts)
        : null;
    // A failed / unexpected read must NEVER become an empty snapshot: posting
    // [] would look like "every account moved nothing" to the ledger.
    return rows ? (rows as PanelAccount[]) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sample the local node's per-account SSH + Xray counters and credit the
 * measured increase into the fleet ledger. Safe to call on any cadence: the
 * ledger keeps a durable per-user baseline, so repeated calls cannot re-bill
 * traffic, and a skipped call is caught up by the next one (the source is
 * cumulative).
 */
export async function syncMasterUsageFromPanel(): Promise<{
  ok: boolean;
  users?: number;
  bytes?: number;
  skipped?: string;
}> {
  const accounts = await fetchPanelAccounts();
  if (!accounts) return { ok: false, skipped: "panel api unavailable" };
  if (!accounts.length) return { ok: true, users: 0, bytes: 0, skipped: "no accounts" };

  const nodeId = masterNodeId();
  const rows = accounts
    .map((a) => ({
      accountId: String(a.id ?? "").trim().slice(0, 64),
      username: String(a.username ?? "").trim().slice(0, 64),
      protocol: String(a.protocol ?? "xray"),
      usedBytes: Math.max(0, Number(a.localUsedBytes ?? a.local_used_bytes ?? 0)),
    }))
    .filter((r) => r.accountId || r.username);
  if (!rows.length) return { ok: true, users: 0, bytes: 0, skipped: "no identifiable accounts" };

  const res = syncMasterUserUsage(nodeId, rows);
  markServerSample();
  return { ok: true, ...res };
}

// ── single-writer guard ──────────────────────────────────────────────────
//
// The master snapshot must have exactly ONE writer per sampling window.
// The ledger's baseline lives in process memory, so if the browser bridge
// (web process) and this sampler (worker process) both credited the same
// cumulative snapshot, each would diff against its OWN baseline and book the
// same bytes twice into the shared hourly buckets. Whoever samples first owns
// the master for the next window; the other side backs off.
//
// The marker is written to the DURABLE store, not process memory: with the
// queue on, the sampler runs in the worker process while the HTTP bridge runs
// in the web process, and an in-memory flag is invisible across them. It is
// also only set after a sample actually credited, so a sampler that never
// runs (or cannot reach the panel API) never claims ownership and the bridge
// keeps reporting usage.

const MARKER_KEY = "grvpn.masterUsage.sampler.v1";
const OWNER_TTL_MS = 180_000;

function markServerSample(): void {
  try {
    kvPut(MARKER_KEY, { at: Date.now() });
  } catch {
    /* marker is an optimisation; never fail a successful sample over it */
  }
}

/** True when a server-side sample ran recently — the HTTP bridge must skip. */
export function serverSamplerActive(): boolean {
  try {
    const raw = kvGet(MARKER_KEY) as { at?: number } | null;
    const at = Number(raw?.at ?? 0);
    return at > 0 && Date.now() - at < OWNER_TTL_MS;
  } catch {
    return false;
  }
}

