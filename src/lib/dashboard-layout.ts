import { useEffect, useState } from "react";

/**
 * Dashboard widget layout (order + visibility), stored locally under `ui:`.
 * `ui:` keys are not mirrored to the panel, so layout stays per-browser.
 */
export const DASHBOARD_WIDGETS = [
  { id: "status", label: "Live status ribbon", description: "Nodes online, sessions, throughput, renewals and payment queue" },
  { id: "traffic", label: "Network traffic", description: "Traffic history chart with deltas and forecast" },
  { id: "accountHealth", label: "Account health", description: "Lifecycle counts and protocol mix" },
  { id: "usagePeriods", label: "Usage by period", description: "Hour, day, week, month, year and lifetime totals" },
  { id: "protocolUsage", label: "Usage by protocol", description: "Xray, SSH and ZiVPN traffic split" },
  { id: "revenue", label: "Revenue", description: "This month's revenue and daily trend" },
  { id: "topConsumers", label: "Top consumers", description: "Accounts using the most data" },
  { id: "nodes", label: "Nodes", description: "Node status and online users" },
  { id: "panelVitals", label: "Panel server", description: "CPU, memory, disk and services on the panel host" },
  { id: "liveFeed", label: "Live event feed", description: "Fleet events and alerts as they happen" },
  { id: "activity", label: "Recent activity", description: "Latest top-ups, purchases, accounts and incidents" },
  { id: "retention", label: "Retention watchlist", description: "Expiring accounts and near-quota accounts" },
  { id: "liveSessions", label: "Busiest sessions", description: "Live sessions grouped per account" },
] as const;

export type DashboardWidgetId = (typeof DASHBOARD_WIDGETS)[number]["id"];

export type DashboardLayout = {
  order: DashboardWidgetId[];
  hidden: DashboardWidgetId[];
};

const KEY = "ui:dashboard:layout:v1";
const EVENT = "ui:dashboard-layout-change";
const IDS = DASHBOARD_WIDGETS.map((w) => w.id) as DashboardWidgetId[];

export function defaultDashboardLayout(): DashboardLayout {
  return { order: [...IDS], hidden: [] };
}

function normalize(raw: unknown): DashboardLayout {
  const base = defaultDashboardLayout();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as { order?: unknown; hidden?: unknown };
  const valid = new Set<string>(IDS);
  const order: DashboardWidgetId[] = [];
  if (Array.isArray(input.order)) {
    for (const id of input.order) {
      if (typeof id === "string" && valid.has(id) && !order.includes(id as DashboardWidgetId)) {
        order.push(id as DashboardWidgetId);
      }
    }
  }
  // New widgets shipped after the layout was saved go to the end, visible.
  for (const id of IDS) if (!order.includes(id)) order.push(id);
  const hidden: DashboardWidgetId[] = Array.isArray(input.hidden)
    ? input.hidden.filter((id): id is DashboardWidgetId => typeof id === "string" && valid.has(id))
    : [];
  return { order, hidden };
}

export function readDashboardLayout(): DashboardLayout {
  if (typeof window === "undefined") return defaultDashboardLayout();
  try {
    const raw = localStorage.getItem(KEY);
    return normalize(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultDashboardLayout();
  }
}

function writeDashboardLayout(next: DashboardLayout) {
  const normalized = normalize(next);
  try { localStorage.setItem(KEY, JSON.stringify(normalized)); } catch { /* quota / private mode */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
  return normalized;
}

export function resetDashboardLayout() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
  return defaultDashboardLayout();
}

export function useDashboardLayout() {
  const [layout, setLayout] = useState<DashboardLayout>(defaultDashboardLayout);

  useEffect(() => {
    const sync = () => setLayout(readDashboardLayout());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = (fn: (prev: DashboardLayout) => DashboardLayout) => {
    const next = writeDashboardLayout(fn(readDashboardLayout()));
    setLayout(next);
    return next;
  };

  return {
    layout,
    hidden: new Set(layout.hidden),
    setHidden(id: DashboardWidgetId, hidden: boolean) {
      update((prev) => ({
        ...prev,
        hidden: hidden
          ? Array.from(new Set([...prev.hidden, id]))
          : prev.hidden.filter((x) => x !== id),
      }));
    },
    move(id: DashboardWidgetId, direction: -1 | 1) {
      update((prev) => {
        const order = [...prev.order];
        const index = order.indexOf(id);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= order.length) return prev;
        [order[index], order[target]] = [order[target], order[index]];
        return { ...prev, order };
      });
    },
    showAll() {
      update((prev) => ({ ...prev, hidden: [] }));
    },
    reset() {
      setLayout(resetDashboardLayout());
    },
  };
}
