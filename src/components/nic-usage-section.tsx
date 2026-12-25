import { CountryFlag } from "@/components/ui/country-flag";
import { useEffect } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { readNodeHistory, useFleetHistory, absorbServerNodeHistory, type FleetBucket } from "@/lib/fleet-history-store";
import { type NodeRow } from "@/lib/nodes-store";
import { useServerNodeHistoryQuery } from "@/lib/panel-queries";
import { formatBytes } from "@/lib/api";
import { monthNicUsage } from "@/lib/node-earnings";

export function NicUsageSection({ nodes }: { nodes: NodeRow[] }) {
  useFleetHistory();
  const { data: serverHist } = useServerNodeHistoryQuery(undefined, 20_000);
  useEffect(() => {
    if (serverHist) absorbServerNodeHistory(serverHist as Record<string, FleetBucket[]>);
  }, [serverHist]);
  return (
    <Card className="overflow-hidden p-0">
      <CardHeaderRow title="NIC usage" meta={<Badge variant="outline">This month</Badge>} />
      <div className="overflow-x-auto">
        <div className="grid min-w-[460px] grid-cols-[minmax(180px,1fr)_1fr_1fr] gap-4 border-b border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
          <span>Node</span><span className="text-right">NIC used</span><span className="text-right">Traffic remaining</span>
        </div>
        {nodes.map((node) => {
          const history = (serverHist as Record<string, FleetBucket[]> | undefined)?.[node.id] ?? readNodeHistory(node.id);
          const usage = monthNicUsage(history, node.trafficLimitGiB);
          return <div key={node.id} className="grid min-w-[460px] grid-cols-[minmax(180px,1fr)_1fr_1fr] items-center gap-4 border-b border-border px-4 py-4 last:border-0">
            <div className="min-w-0"><div className="truncate text-sm font-medium"><CountryFlag code={node.country} /> {node.tag || node.id}</div><div className="mono text-xs text-muted-foreground">{node.id}</div></div>
            <span className="mono text-right text-sm tabular-nums">{formatBytes(usage.used)}</span>
            <div className="text-right"><div className={`mono text-sm tabular-nums ${usage.remaining === 0 ? "text-destructive" : "text-success"}`}>{usage.remaining === null ? "Unlimited" : formatBytes(usage.remaining)}</div>{usage.limit > 0 && <div className="text-xs text-muted-foreground">of {formatBytes(usage.limit)}</div>}</div>
          </div>;
        })}
      </div>
      {!nodes.length && <EmptyState inset title="No nodes registered" />}
    </Card>
  );
}
