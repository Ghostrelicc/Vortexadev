export type EarningsScope = { nodes?: string[]; restricted?: boolean; earningsNodeHistory?: string[] };

const unique = (ids: readonly string[]) => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];

export function retainEarningsHistory(previous: EarningsScope | undefined, next: EarningsScope): string[] {
  return unique([...(previous?.earningsNodeHistory ?? []), ...(previous?.restricted === false ? [] : previous?.nodes ?? []), ...(next.earningsNodeHistory ?? []), ...(next.restricted === false ? [] : next.nodes ?? [])]);
}

export function earningsAssignment(scope: EarningsScope, nodes: readonly { id: string; uuid?: string }[]): { kind: "node" | "shared" | "unassigned"; nodeIds: string[] } {
  const canonical = (id: string) => nodes.find((node) => node.id === id || node.uuid === id)?.id ?? id;
  const current = unique((scope.restricted === false ? [] : scope.nodes ?? []).map(canonical));
  const history = unique([...(scope.earningsNodeHistory ?? []), ...current].map(canonical));
  if (history.length > 1) return { kind: "shared", nodeIds: history };
  if (current.length === 1 && nodes.some((node) => node.id === current[0])) return { kind: "node", nodeIds: current };
  return { kind: "unassigned", nodeIds: [] };
}

export function monthNicUsage(rows: readonly { t: string; nicRxBytes?: number; nicTxBytes?: number }[], limitGiB: number, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const used = rows.reduce((total, row) => row.t.slice(0, 7) === month && Date.parse(row.t) <= now.getTime() ? total + Math.max(0, Number(row.nicRxBytes) || 0) + Math.max(0, Number(row.nicTxBytes) || 0) : total, 0);
  const limit = Math.max(0, Number(limitGiB) || 0) * 1024 ** 3;
  return { used, limit, remaining: limit ? Math.max(0, limit - used) : null };
}