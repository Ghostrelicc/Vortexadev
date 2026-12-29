import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Package, RefreshCw } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/patterns/section-card";
import { req } from "@/lib/api";
import { getNodeServiceJob, liveStatus, manageNodeService, nodeRpc, type NodeRow, type ServiceJob } from "@/lib/nodes-store";
import { peekFeed, protocolUpdateLabels, subscribeFeed, type ProtocolUpdates, type UpgradableProtocol } from "@/lib/node-feed";

const protocols = Object.keys(protocolUpdateLabels) as UpgradableProtocol[];
type UpdatesByNode = Record<string, ProtocolUpdates>;

async function limited<T>(rows: T[], run: (row: T) => Promise<void>) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
    for (let index = cursor++; index < rows.length; index = cursor++) await run(rows[index]);
  }));
}

async function fetchUpdates(row: NodeRow): Promise<ProtocolUpdates | undefined> {
  try {
    if (row.isMaster) return (await req<{ updates?: ProtocolUpdates }>("/protocol/updates")).updates;
    const result = await nodeRpc(row, "protocol.updates");
    return result.ok ? (result.data?.node ?? result.data)?.updates : undefined;
  } catch {
    return undefined;
  }
}

async function upgrade(row: NodeRow, protocol: UpgradableProtocol) {
  const started = row.isMaster
    ? await req<{ ok: boolean; error?: string }>(`/protocol/upgrade/${protocol}`, { method: "POST" })
    : await manageNodeService(row, protocol, "upgrade");
  if (!started.ok) throw new Error(("detail" in started ? started.detail : started.error) || "Could not start");
  const deadline = Date.now() + 12 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const result = await (row.isMaster
      ? req<{ ok: boolean; job: ServiceJob }>("/protocol/upgrade-status")
      : getNodeServiceJob(row)).catch(() => undefined);
    const job = result?.job;
    if (!result?.ok || job?.action !== "upgrade" || job.service !== protocol || job.state === "running") continue;
    if (job.state === "ok") return;
    if (job.state === "failed") throw new Error(job.error || "Upgrade failed");
  }
  throw new Error("The node has not confirmed the update. Check its service job before retrying.");
}

export function FleetProtocolManager({ rows }: { rows: NodeRow[] }) {
  const [updates, setUpdates] = useState<UpdatesByNode>(() => peekFeed()?.xrayUpdate?.protocols ?? {});
  const [refreshing, setRefreshing] = useState(false);
  const [reports, setReports] = useState<Record<string, string>>({});
  const [unreachable, setUnreachable] = useState<string[]>([]);
  const [busy, setBusy] = useState<UpgradableProtocol>();
  const requested = useRef(new Set<string>());
  const checking = useRef(false);
  const checkedAt = useRef(peekFeed()?.xrayUpdate?.checkedAt ?? 0);
  useEffect(() => subscribeFeed((snapshot) => {
    const feed = snapshot.xrayUpdate;
    if (feed?.protocols && feed.checkedAt > checkedAt.current) {
      checkedAt.current = feed.checkedAt;
      setUpdates(feed.protocols);
    }
  }), []);

  const reachable = useMemo(() => rows.filter((row) => row.status !== "disabled" &&
    (row.isMaster || liveStatus(row) === "online")), [rows]);
  const refresh = useCallback(async (nodes: NodeRow[]) => {
    if (checking.current || !nodes.length) return;
    checking.current = true;
    setRefreshing(true);
    checkedAt.current = Date.now();
    try {
      const failures: string[] = [];
      await limited(nodes, async (row) => {
        const result = await fetchUpdates(row);
        if (result) setUpdates((previous) => ({ ...previous, [row.id]: result }));
        else failures.push(row.tag || row.id);
      });
      setUnreachable(failures);
    } finally {
      checking.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (refreshing || busy) return;
    const missing = reachable.filter((row) => !updates[row.id] && !requested.current.has(row.id));
    for (const row of missing) requested.current.add(row.id);
    void refresh(missing);
  }, [reachable, updates, refreshing, busy, refresh]);

  const apply = async (protocol: UpgradableProtocol, targets: NodeRow[]) => {
    if (busy || !targets.length || !window.confirm(`Update ${protocolUpdateLabels[protocol]} on ${targets.length} eligible nodes?`)) return;
    setBusy(protocol);
    checkedAt.current = Date.now();
    setReports({});
    try {
      await limited(targets, async (row) => {
        const key = `${protocol}|${row.id}`;
        setReports((previous) => ({ ...previous, [key]: "Updating…" }));
        try {
          await upgrade(row, protocol);
          setReports((previous) => ({ ...previous, [key]: "Updated" }));
          const result = await fetchUpdates(row);
          setUpdates((previous) => ({ ...previous, [row.id]: result ?? {
            ...previous[row.id], [protocol]: undefined,
          } }));
        } catch (error) {
          setReports((previous) => ({ ...previous, [key]: error instanceof Error ? error.message : "Update failed" }));
        }
      });
      toast.info("Update run finished. Check each node’s result below.");
    } finally {
      setBusy(undefined);
    }
  };

  return <SectionCard icon={Package} title="Other protocol updates" meta={
    <Button size="sm" variant="outline" disabled={refreshing || !!busy || !reachable.length} onClick={() => void refresh(reachable)}>
      <RefreshCw className={refreshing ? "size-4 animate-spin" : "size-4"} />Check versions
    </Button>
  }>
    {!!unreachable.length && <p role="status" className="text-sm text-warning">Version check failed on {unreachable.join(", ")}. Check the node connection and agent version.</p>}
    <div className="grid gap-3 lg:grid-cols-3">
      {protocols.map((protocol) => {
        const installed = rows.filter((row) => updates[row.id]?.[protocol]);
        const targets = reachable.filter((row) => updates[row.id]?.[protocol]?.available);
        return <section key={protocol} className="min-w-0 space-y-3 rounded-xl border bg-background/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{protocolUpdateLabels[protocol]}</h3>
            {!!targets.length && <Badge variant="warning">{targets.length} available</Badge>}
          </div>
          <Button type="button" size="sm" variant="outline" disabled={!!busy || refreshing || !targets.length} onClick={() => void apply(protocol, targets)}>
            {busy === protocol ? "Updating…" : "Update eligible nodes"}
          </Button>
          <ul className="max-h-44 divide-y overflow-auto text-xs" aria-live="polite">
            {installed.map((row) => {
              const found = updates[row.id][protocol]!;
              const result = reports[`${protocol}|${row.id}`];
              return <li key={row.id} className="min-w-0 space-y-1 py-2">
                <p className="break-words font-medium">{row.tag || row.id}</p>
                <p className="break-words text-muted-foreground">{result || (found.available ? `${found.current} → ${found.latest}` : [found.current, found.detail].filter(Boolean).join(" · ") || "Up to date")}</p>
              </li>;
            })}
          </ul>
          {!installed.length && <p className="text-xs text-muted-foreground">Waiting for node version reports. Select Check versions to retry.</p>}
        </section>;
      })}
    </div>
  </SectionCard>;
}
