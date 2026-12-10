// Node NIC-quota enforcement — backend only, no browser involved.
//
// Providers bill on total physical NIC traffic (VPS all-time RX+TX). This
// pass runs inside the panel process on a timer, so a node that hits its
// plan cap is disabled and told to stop serving traffic even when no admin
// has the panel open. It used to live in a React hook
// (use-node-nic-quota-watcher), which meant enforcement only happened while
// a browser tab was up — and the node registry it mutated lived in that
// browser's localStorage.
//
// Everything here reads and writes the durable server store:
//   nodes.v1            — fleet registry (source of truth)
//   nodeQuotaState.v1   — last verdict per node, for repeat suppression

import { kvGet, kvPut } from "@/lib/panel-store.server";
import { readFleetBeats as readBeats } from "@/lib/agent-beats.server";
import { getNodeBearer } from "@/lib/node-secret-vault.server";
import { internalAuthToken } from "@/lib/panel-security";


// Browser KV routes persist under the panel:kv: namespace; the bare name is
// always empty, which silently disabled this whole enforcement pass.
const NODES_KEY = "panel:kv:nodes.v1";
const STATE_KEY = "nodeQuotaState.v1";

interface Row {
  id: string;
  isMaster?: boolean;
  status?: string;
  lastError?: string;
  trafficLimitGiB?: number;
  panelDomain?: string;
  ip?: string;
  agentPort?: number;
}

export interface NodeQuotaVerdict {
  nodeId: string;
  usedBytes: number;
  limitBytes: number;
  pct: number;
  action: "none" | "warn" | "disabled";
  at: number;
}

type State = Record<string, { action: string; at: number; baseline?: number }>;

function readState(): State {
  const v = kvGet(STATE_KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as State) : {};
}

function readRows(): Row[] {
  const v = kvGet(NODES_KEY);
  return Array.isArray(v) ? (v as Row[]).filter((r) => r && typeof r.id === "string") : [];
}

function gib(bytes: number): string {
  const g = bytes / 1024 ** 3;
  return `${g.toFixed(g < 10 ? 2 : 1)} GiB`;
}

function panelOrigin(): string {
  const port = process.env.PORT || process.env.PANEL_PORT || "8080";
  return process.env.PANEL_ORIGIN || `http://127.0.0.1:${port}`;
}

/** Tell the node's agent to stop the VPN planes. The agent itself stays up so
 *  we can keep reading NIC counters and resume it later. */
async function haltNode(row: Row, reason: string): Promise<boolean> {
  const host = (row.panelDomain || row.ip || "").trim();
  if (!host) return false;
  try {
    const res = await fetch(`${panelOrigin()}/api/public/node-rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": internalAuthToken(),
      },
      body: JSON.stringify({
        nodeId: row.id,
        host,
        port: Number(row.agentPort) || 8443,
        bearer: getNodeBearer(row.id) || undefined,
        method: "vpn.halt",
        payload: { reason },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * One enforcement pass over the whole fleet. Returns every node whose state
 * changed in this pass.
 */
export async function runNodeQuotaPass(): Promise<NodeQuotaVerdict[]> {
  const rows = readRows();
  if (!rows.length) return [];
  const beats = readBeats() as Record<string, { vpsRxBytes?: number; vpsTxBytes?: number } | undefined>;
  const state = readState();
  const now = Date.now();
  const changed: NodeQuotaVerdict[] = [];
  const toHalt: Array<{ row: Row; reason: string }> = [];
  let mutated = false;

  for (const row of rows) {
    if (row.isMaster) continue;
    const limitBytes = Math.max(0, Number(row.trafficLimitGiB) || 0) * 1024 ** 3;
    if (!limitBytes) {
      if (state[row.id]) { delete state[row.id]; mutated = true; }
      continue;
    }
    const beat = beats[row.id];
    const raw = Math.max(0, Number(beat?.vpsRxBytes ?? 0)) + Math.max(0, Number(beat?.vpsTxBytes ?? 0));
    if (!raw) continue;

    // `vpsRxBytes/vpsTxBytes` are the NIC's *lifetime* counters. A freshly
    // installed (or reinstalled) VPS often reports counters far above the
    // plan cap from day one, which used to disable + halt the node roughly
    // one automation tick after install. Anchor a baseline on first sight and
    // only count traffic accumulated after it. A counter reset (reboot or NIC
    // rename) re-anchors instead of underflowing.
    const prev = state[row.id];
    let baseline = typeof prev?.baseline === "number" ? prev.baseline : undefined;
    if (baseline === undefined || raw < baseline) {
      baseline = raw;
      state[row.id] = { action: prev?.action ?? "none", at: now, baseline };
      mutated = true;
      if (baseline === raw && prev?.baseline === undefined) continue;
    }
    const used = Math.max(0, raw - baseline);
    if (!used) continue;
    const pct = (used / limitBytes) * 100;
    const action: NodeQuotaVerdict["action"] = pct >= 100 ? "disabled" : pct >= 80 ? "warn" : "none";

    if (action === "disabled" && row.status !== "disabled") {
      row.status = "disabled";
      row.lastError = `NIC quota reached: ${gib(used)} / ${row.trafficLimitGiB} GiB — node disabled`;
      mutated = true;
      toHalt.push({ row, reason: `nic quota ${row.trafficLimitGiB} GiB reached` });
    }

    if (state[row.id]?.action !== action) {
      state[row.id] = { action, at: now, baseline };
      mutated = true;
      changed.push({ nodeId: row.id, usedBytes: used, limitBytes, pct, action, at: now });
    }

  }

  if (mutated) {
    kvPut(NODES_KEY, rows);
    kvPut(STATE_KEY, state);
  }
  for (const { row, reason } of toHalt) {
    try { await haltNode(row, reason); } catch { /* node unreachable — row is already disabled */ }
  }
  return changed;
}

/** Latest verdict per node, for the panel to render (read-only). */
export function readNodeQuotaState(): State {
  return readState();
}
