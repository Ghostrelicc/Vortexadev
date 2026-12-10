// Node liveness alerts (offline / service down / recovered).
//
// These used to fire as side toasts, which pulled the admin's attention away
// from whatever they were doing. They now live in the dashboard's alert
// section instead: raised while the condition holds, cleared when the node
// recovers. Persisted so a page reload does not lose an active incident.

import { useSyncExternalStore } from "react";

// v2: v1 could hold stale "restart failed" / "recovering" incidents raised by
// the old escalation logic (which no longer exists). Bumping the key drops them.
const KEY = "grvpn.nodes.alerts.v2";
const LEGACY_KEYS = ["grvpn.nodes.alerts.v1"];
const EVT = "grvpn:node-alerts";

export type NodeAlertSeverity = "warning" | "critical";

export type NodeAlert = {
  /** Stable key — one alert per node + kind, so re-raising just updates it. */
  id: string;
  nodeId: string;
  severity: NodeAlertSeverity;
  label: string;
  detail: string;
  at: number;
};

function read(): NodeAlert[] {
  if (typeof localStorage === "undefined") return [];
  try {
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    // Defensive: never resurrect incidents from the removed restart escalation.
    return (raw as NodeAlert[]).filter(
      (a) => !/restart failed|recovering|restarted:/i.test(`${a?.label ?? ""} ${a?.detail ?? ""}`),
    );
  } catch {
    return [];
  }
}

let cache: NodeAlert[] = read();
let snapshot = JSON.stringify(cache);

function write(next: NodeAlert[]) {
  const serialized = JSON.stringify(next);
  if (serialized === snapshot) return;
  cache = next;
  snapshot = serialized;
  try { localStorage.setItem(KEY, serialized); } catch { /* quota / private mode */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVT));
}

export function listNodeAlerts(): NodeAlert[] {
  return cache;
}

/** Raise (or refresh) one alert. Same id ⇒ replaced, never duplicated. */
export function raiseNodeAlert(alert: Omit<NodeAlert, "at"> & { at?: number }) {
  const prev = cache.find((a) => a.id === alert.id);
  const next = cache.filter((a) => a.id !== alert.id);
  const row = { ...alert, at: prev?.at ?? alert.at ?? Date.now() };
  next.push(row);
  write(next.sort((a, b) => b.at - a.at).slice(0, 40));
  if (!prev || prev.detail !== alert.detail || prev.severity !== alert.severity) {
    notifyAdmin(row);
  }
}

function notifyAdmin(alert: NodeAlert) {
  if (typeof fetch === "undefined") return;
  fetch("/api/system/admin-notify", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: alert.label,
      message: alert.detail,
      level: alert.severity === "critical" ? "error" : "warn",
    }),
  }).catch(() => {});
}

/** Clear one alert, or every alert whose id starts with the given prefix. */
export function clearNodeAlert(idOrPrefix: string) {
  write(cache.filter((a) => a.id !== idOrPrefix && !a.id.startsWith(`${idOrPrefix}:`)));
}

/** Drop every alert belonging to a node (used when a node is deleted). */
export function clearNodeAlertsFor(nodeId: string) {
  write(cache.filter((a) => a.nodeId !== nodeId));
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const handler = () => { cache = read(); snapshot = JSON.stringify(cache); cb(); };
  window.addEventListener(EVT, cb);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVT, cb);
    window.removeEventListener("storage", handler);
  };
}

export function useNodeAlerts(): NodeAlert[] {
  return useSyncExternalStore(subscribe, () => cache, () => []);
}
