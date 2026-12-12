// Infrastructure providers (Hetzner, Vultr, OVH, DigitalOcean, ...).
// Each provider hosts one or more billing plans (e.g. "CX22 · 2 vCPU · 4 GiB").
// Nodes are assigned to a provider + plan so admins can see infrastructure
// spend (this month, previous months, all-time) alongside earnings.
//
// Storage: localStorage until the master DB lands. Shape mirrors planned
// server schema so migration is drop-in.

import type { NodeRow } from "./nodes-store";

export type BillingCycle = "monthly" | "yearly";

export interface InfraPlan {
  id: string;
  name: string;            // e.g. "CX22"
  priceUsd: number;        // billed per cycle
  cycle: BillingCycle;
  cores?: number;          // vCPU cores
  ramGb?: number;          // RAM in GiB
  diskGb?: number;         // disk in GB
  bandwidth?: string;      // e.g. "unlimited", "20 TB"
}

export interface InfraProvider {
  id: string;
  name: string;            // e.g. "Hetzner"
  url: string;             // e.g. https://hetzner.com
  logoUrl: string;         // admin-supplied logo URL; empty means render initials
  notes: string;
  plans: InfraPlan[];
  createdAt: number;
}

const KEY = "grvpn.infra.providers.v1";

function read(): InfraProvider[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as InfraProvider[]) : [];
  } catch { return []; }
}
function write(rows: InfraProvider[]) {
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch {}
}

export function listProviders(): InfraProvider[] { return read(); }

export function saveProvider(p: InfraProvider) {
  const rows = read();
  const idx = rows.findIndex((r) => r.id === p.id);
  if (idx >= 0) rows[idx] = p; else rows.push(p);
  write(rows);
  return rows;
}
export function deleteProvider(id: string) {
  write(read().filter((p) => p.id !== id));
}
export function providerId(name: string): string {
  return `pv-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}-${Math.random().toString(36).slice(2, 6)}`;
}
export function planId(name: string): string {
  return `pl-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 20)}-${Math.random().toString(36).slice(2, 6)}`;
}

// Provider logos are never fetched from third-party favicon services (Google
// s2 / DuckDuckGo ip3): they leak the panel's provider list, break behind a
// CDN or firewall, and often serve a generic globe. A provider either has a
// logo URL the admin supplied, or the UI renders its initials locally.
// Without an admin logo, load the provider site's own favicon straight from
// its domain (no third-party favicon service).
function siteOrigin(url: string): string {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".") ? u.origin : "";
  } catch { return ""; }
}
export function fallbackLogo(url: string): string {
  const o = siteOrigin(url);
  return o ? `${o}/favicon.ico` : "";
}
export function fallbackLogoAlt(url: string): string {
  const o = siteOrigin(url);
  return o ? `${o}/apple-touch-icon.png` : "";
}

/** Compact human summary of a plan's specs. */
export function planSpecSummary(pl: InfraPlan): string {
  const parts: string[] = [];
  if (pl.cores) parts.push(`${pl.cores} vCPU`);
  if (pl.ramGb) parts.push(`${pl.ramGb} GiB RAM`);
  if (pl.diskGb) parts.push(`${pl.diskGb} GB disk`);
  if (pl.bandwidth) parts.push(pl.bandwidth);
  return parts.join(" · ");
}

/** Return the vCPU/RAM/Disk capacity for a node — from its assigned plan, or sane defaults. */
export function nodeCapacity(node: NodeRow, providers: InfraProvider[] = read()): { cores: number; ramGb: number; diskGb: number } {
  const p = providers.find((x) => x.id === node.providerId);
  const pl = p?.plans.find((x) => x.id === node.providerPlanId);
  return {
    cores:  pl?.cores  ?? 2,
    ramGb:  pl?.ramGb  ?? 4,
    diskGb: pl?.diskGb ?? 40,
  };
}

// -- costing ---------------------------------------------------------------

/** Return the equivalent monthly USD cost for a node's assigned plan. */
export function monthlyCostForNode(node: NodeRow, providers: InfraProvider[] = read()): number {
  if (!node.providerId || !node.providerPlanId) return 0;
  const p = providers.find((x) => x.id === node.providerId);
  const pl = p?.plans.find((x) => x.id === node.providerPlanId);
  if (!pl) return 0;
  return pl.cycle === "yearly" ? pl.priceUsd / 12 : pl.priceUsd;
}

export function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString(undefined, { year: "numeric", month: "short" });
}

/** Was this node billable during the calendar month identified by `key`? */
export function nodeActiveInMonth(node: NodeRow, key: string): boolean {
  if (!node.providerId || !node.providerPlanId) return false;
  const [y, m] = key.split("-").map(Number);
  const monthStart = new Date(y, (m || 1) - 1, 1).getTime();
  const monthEnd = new Date(y, m || 1, 1).getTime() - 1;
  const start = node.billingStartAt ?? node.createdAt;
  if (start > monthEnd) return false;
  // Decommissioned nodes stay billable for every month up to (and including)
  // the month they were removed — their past spend must not vanish from the
  // history chart.
  const end = nodeDeletedAt(node);
  if (end != null && end < monthStart) return false;
  return true;
}

/** Soft-delete timestamp for a node, if any (legacy sentinel parsed for compat). */
export function nodeDeletedAt(node: NodeRow): number | null {
  const direct = (node as NodeRow & { deletedAt?: number }).deletedAt;
  if (typeof direct === "number" && direct > 0) return direct;
  const raw = node.lastError || "";
  const m = raw.match(/__deletedAt__[:=]?\s*(\d+)/);
  if (m) {
    const ts = Number(m[1]);
    if (Number.isFinite(ts) && ts > 0) return ts;
  }
  // Sentinel present but no parseable timestamp — treat as deleted "now" so
  // only future months are excluded, never historical ones.
  if (raw.includes("__deletedAt__")) return Date.now();
  return null;
}

export interface MonthTotal { key: string; label: string; total: number; nodeCount: number; }

/** Roll spend up per calendar month using every node's assigned plan. */
export function historyByMonth(nodes: NodeRow[], months = 12): MonthTotal[] {
  const providers = read();
  const out: MonthTotal[] = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = monthKey(d.getTime());
    let total = 0;
    let count = 0;
    for (const n of nodes) {
      if (!nodeActiveInMonth(n, key)) continue;
      total += monthlyCostForNode(n, providers);
      count += 1;
    }
    out.push({ key, label: monthLabel(key), total, nodeCount: count });
  }
  return out;
}

export function currentMonthTotal(nodes: NodeRow[]): number {
  const providers = read();
  return nodes.reduce((a, n) => a + monthlyCostForNode(n, providers), 0);
}

export function allTimeSpent(nodes: NodeRow[]): number {
  // Sum every completed month since each node's billing start, plus the
  // partial current month (charged upfront by every real provider).
  const providers = read();
  const now = new Date();
  let total = 0;
  for (const n of nodes) {
    const cost = monthlyCostForNode(n, providers);
    if (cost <= 0) continue;
    const start = new Date(n.billingStartAt ?? n.createdAt);
    const months =
      (now.getFullYear() - start.getFullYear()) * 12 +
      (now.getMonth() - start.getMonth()) + 1; // inclusive of current
    total += cost * Math.max(1, months);
  }
  return total;
}
