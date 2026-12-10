// Per-node concurrency history (active users + unique source IPs).
//
// Traffic buckets never carried session counts, so the node "Concurrency" chart
// could only ever plot the live sample on its last point and drew a flat zero
// line for every earlier bucket. This store keeps a small rolling record of the
// peak concurrency seen in each hour, per node, so the chart has real history.

const KEY = "grvpn.concurrency.history.v1";
const HOUR = 3_600_000;
const KEEP_MS = 45 * 86_400_000; // 45 days of hourly peaks is plenty

/** Peak users / peak unique IPs observed inside one hour bucket. */
export interface ConcurrencyPoint { t: number; users: number; ips: number }

type Store = Record<string, ConcurrencyPoint[]>;

function load(): Store {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function save(store: Store) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch { /* quota — drop this sample rather than break the page */ }
}

/** Record the current concurrency sample for a node (hourly peak semantics). */
export function recordConcurrency(
  nodeId: string | null | undefined,
  users: number,
  ips: number,
  at: number = Date.now(),
) {
  if (!nodeId) return;
  const u = Math.max(0, Math.round(Number(users) || 0));
  const i = Math.max(0, Math.round(Number(ips) || 0));
  const bucket = Math.floor(at / HOUR) * HOUR;
  const store = load();
  const list = (store[nodeId] ?? []).filter((p) => at - p.t <= KEEP_MS);
  const existing = list.find((p) => p.t === bucket);
  if (existing) {
    // A bucket only ever grows: it is the peak seen during that hour.
    if (u <= existing.users && i <= existing.ips) {
      store[nodeId] = list;
      save(store);
      return;
    }
    existing.users = Math.max(existing.users, u);
    existing.ips = Math.max(existing.ips, i);
  } else {
    list.push({ t: bucket, users: u, ips: i });
  }
  list.sort((a, b) => a.t - b.t);
  store[nodeId] = list;
  save(store);
}

/** All retained concurrency samples for a node, oldest first. */
export function readConcurrency(nodeId: string | null | undefined): ConcurrencyPoint[] {
  if (!nodeId) return [];
  return load()[nodeId] ?? [];
}

/** Peak concurrency inside an arbitrary bucket window, for chart zero-filling. */
export function concurrencyInRange(
  points: ConcurrencyPoint[],
  from: number,
  to: number,
): { users: number; ips: number } {
  let users = 0, ips = 0;
  for (const p of points) {
    if (p.t < from || p.t >= to) continue;
    users = Math.max(users, p.users);
    ips = Math.max(ips, p.ips);
  }
  return { users, ips };
}
