// Phase-3 per-node hosts overrides. The master node (`local-01`) continues
// to use `settings.hostsMatrix` on the backend so nothing regresses; every
// additional node keeps its own matrix here until the master → node RPC
// bus lands and merges them server-side.

export type Transport = "tcp" | "ws" | "xhttp" | "httpupgrade" | "grpc";
export type Mode = "tls" | "ntls";
export type CdnEntry = { name: string; host: string; mode: Mode };
export type Row = { tls?: string; ntls?: string; cdn?: CdnEntry[] };
export type Matrix = Partial<Record<Transport, Row>>;

const KEY = "grvpn.nodeHosts.v1";
// Mirrored to the panel's server-side KV: a per-node host matrix that lives
// only in one admin's browser looks like it was "reset" after any reload,
// cache clear or node update, and is invisible to every other admin.
const KV_KEY = "nodeHosts.v1";

function read(): Record<string, Matrix> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Record<string, Matrix>) : {};
  } catch { return {}; }
}
function write(all: Record<string, Matrix>) {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
  if (typeof window !== "undefined") {
    void import("./panel-kv").then(({ kvPut }) => { void kvPut(KV_KEY, all); }).catch(() => {});
  }
}

let hydrated = false;
function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  void (async () => {
    try {
      const { kvGet, kvPut } = await import("./panel-kv");
      const remote = await kvGet<Record<string, Matrix>>(KV_KEY);
      if (remote && typeof remote === "object" && Object.keys(remote).length) {
        try { localStorage.setItem(KEY, JSON.stringify(remote)); } catch { /* quota */ }
        window.dispatchEvent(new Event("grvpn:node-hosts"));
      } else {
        const local = localStorage.getItem(KEY);
        if (local) void kvPut(KV_KEY, JSON.parse(local));
      }
    } catch { /* preview / unauth — keep the local snapshot */ }
  })();
}
if (typeof window !== "undefined") hydrate();


export function getNodeMatrix(nodeId: string): Matrix {
  return read()[nodeId] ?? {};
}
export function saveNodeMatrix(nodeId: string, m: Matrix) {
  const all = read();
  all[nodeId] = m;
  write(all);
}
