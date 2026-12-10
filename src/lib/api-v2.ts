// Phase 2 — client for the resource-scoped v2 API.
//
// Rules this client enforces on every call site:
//   • Same-origin. These routes are served by the panel web process itself,
//     not by the legacy Python agent, so no baseUrl rewriting.
//   • Always paginated. `limit` is clamped server-side to 200; ask for what
//     the screen renders, not for "everything".
//   • Never a snapshot. Each helper returns one resource collection.

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  nextOffset: number | null;
}

export interface NodeRow {
  id: string;
  name: string;
  address: string;
  status: string;
  liveStatus: string;
  version: string;
  country: string;
  isMaster: boolean;
  agentPort: number;
  lastSeenAt: number;
  installedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface UserRow {
  id: string;
  username: string;
  status: string;
  expireAt: number | null;
  trafficLimitBytes: number;
  ipLimit: number;
  telegramId: string | null;
  upBytes?: number;
  downBytes?: number;
  totalBytes?: number;
}

export interface UsageBucket {
  bucketStart: number;
  up: number;
  down: number;
}

export interface HostRow {
  id: string;
  nodeId: string | null;
  address: string;
  port: number;
  protocol: string;
  remark: string;
  enabled: boolean;
  updatedAt: number;
}

export interface EventRow {
  id: string;
  nodeId: string;
  kind: string;
  ts: number;
  username: string | null;
  service: string | null;
  reason: string | null;
}

/** Thrown when the panel is running without its relational database. */
export class DatabaseUnavailableError extends Error {
  constructor(detail: string) {
    super(detail || "The panel database is unavailable");
    this.name = "DatabaseUnavailableError";
  }
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api/v2${path}`, {
    credentials: "include",
    headers: { accept: "application/json" },
  });
  if (res.status === 503) {
    const body = (await res.json().catch(() => null)) as { detail?: string } | null;
    throw new DatabaseUnavailableError(body?.detail ?? "");
  }
  if (!res.ok) {
    throw new Error((await res.text().catch(() => "")) || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export interface PageQuery {
  limit?: number;
  offset?: number;
  q?: string;
}

export function listNodes(opts: PageQuery & { status?: string } = {}) {
  return get<{ ok: true } & Page<NodeRow> & { summary: Record<string, number> }>(
    `/nodes${qs({ ...opts })}`,
  );
}

export function getNode(id: string, opts: { usage?: boolean; days?: number } = {}) {
  return get<{ ok: true; node: NodeRow; usage?: Page<UsageBucket> }>(
    `/nodes/${encodeURIComponent(id)}${qs({ usage: opts.usage ? 1 : undefined, days: opts.days })}`,
  );
}

export function listUsers(opts: PageQuery & { status?: string; sort?: string } = {}) {
  return get<{ ok: true } & Page<UserRow> & { summary: Record<string, number> }>(
    `/users${qs({ ...opts })}`,
  );
}

export function userUsage(username: string, opts: PageQuery & { days?: number } = {}) {
  return get<{ ok: true; username: string } & Page<UsageBucket>>(
    `/users${qs({ username, usage: 1, ...opts })}`,
  );
}

export function listHosts(
  opts: PageQuery & { nodeId?: string; protocol?: string; enabled?: boolean } = {},
) {
  return get<{ ok: true } & Page<HostRow>>(`/hosts${qs({ ...opts })}`);
}

export function listEvents(opts: PageQuery & { nodeId?: string; kind?: string; since?: number } = {}) {
  return get<{ ok: true } & Page<EventRow>>(`/events${qs({ ...opts })}`);
}

export interface TrafficTotals {
  up: number;
  down: number;
  total: number;
}

export function fleetTraffic(days?: number) {
  return get<{
    ok: true;
    at: number;
    today: TrafficTotals;
    week: TrafficTotals;
    month: TrafficTotals;
    custom?: TrafficTotals & { days: number };
  }>(`/traffic${qs({ days })}`);
}
