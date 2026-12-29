import { CountryFlag } from "@/components/ui/country-flag";
// "Benchmark All Nodes" bulk action — measures latency, throughput, and
// records a live CPU/RAM/disk sample per node. One node's failure never
// stops the run; progress is shown per node as it completes.

import { useMemo, useState } from "react";
import { CheckCircle2, Gauge, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/lib/toast";
import { type NodeRow } from "@/lib/nodes-store";
import { getBeats } from "@/lib/node-feed";
import {
  benchmarkAllNodes, fmtMbps, SPEEDTEST_PRESETS, type SpeedtestPreset, type SysSample,
} from "@/lib/node-bench-store";

interface Row {
  nodeId: string;
  phase: "queued" | "probe" | "speedtest" | "sys" | "done" | "error";
  ok?: boolean;
  detail?: string;
}

export function BenchmarkAllNodesPanel({ nodes }: { nodes: NodeRow[] }) {
  const [preset, setPreset] = useState<SpeedtestPreset>("light");
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [done, setDone] = useState(0);

  const eligible = useMemo(() => nodes.filter((n) => n.status !== "disabled"), [nodes]);

  const runAll = async () => {
    if (running || eligible.length === 0) return;
    setRunning(true);
    setDone(0);
    setRows(Object.fromEntries(eligible.map((n) => [n.id, { nodeId: n.id, phase: "queued" } as Row])));
    try {
      // A live heartbeat sample per node — the only source of truth for
      // "what is CPU/RAM/disk right now"; never invented.
      const beats = await getBeats<{ cpu?: number; ram?: number; disk?: number; ramTotalBytes?: number; ramUsedBytes?: number; diskTotalBytes?: number; diskUsedBytes?: number; lastSeenAt?: number }>();
      const sysByNodeId: Record<string, SysSample | undefined> = {};
      for (const n of eligible) {
        const b = beats[n.id];
        if (!b) continue;
        const ramTotal = Number(b.ramTotalBytes ?? 0);
        const ramUsed = Number(b.ramUsedBytes ?? 0);
        const diskTotal = Number(b.diskTotalBytes ?? 0);
        const diskUsed = Number(b.diskUsedBytes ?? 0);
        sysByNodeId[n.id] = {
          cpu: Math.round(Number(b.cpu ?? 0)),
          ram: ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : Math.round(Number(b.ram ?? 0)),
          disk: diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : Math.round(Number(b.disk ?? 0)),
          measuredAt: Date.now(),
        };
      }

      const results = await benchmarkAllNodes(eligible, {
        bytes: preset,
        sysByNodeId,
        onProgress: (p) => {
          setRows((cur) => ({ ...cur, [p.nodeId]: { nodeId: p.nodeId, phase: p.phase, ok: p.ok, detail: p.detail } }));
          if (p.phase === "done" || p.phase === "error") setDone((d) => d + 1);
        },
      });
      const failCount = results.filter((r) => !r.ok).length;
      const label = `${results.length} node${results.length === 1 ? "" : "s"}`;
      if (failCount === 0) toast.success(`Benchmarked ${label}`, { important: true });
      else toast.warning(`Benchmarked ${label} — ${failCount} had issues`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-display text-sm text-foreground">
            <Gauge className="h-4 w-4 shrink-0 text-primary" /> Benchmark all nodes
          </h3>
          <p className="mt-0.5 text-caption leading-snug text-muted-foreground sm:truncate">
            Latency, throughput and a live CPU/RAM/disk sample, one node at a time.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div className="hidden gap-1 sm:flex">
            {(["light", "standard", "thorough"] as const).map((p) => (
              <Button key={p} size="sm" variant={preset === p ? "secondary" : "ghost"} className="h-7 px-2 text-caption" disabled={running} onClick={() => setPreset(p)}>
                {p}
              </Button>
            ))}
          </div>
          <Button size="sm" className="flex-1 sm:flex-none" disabled={running || eligible.length === 0} onClick={() => void runAll()}>
            {running ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Gauge className="mr-1.5 h-3.5 w-3.5" />}
            {running ? `Benchmarking ${done}/${eligible.length}…` : `Benchmark ${eligible.length} node${eligible.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>

      {Object.keys(rows).length > 0 && (
        <div className="mt-3 max-h-64 divide-y divide-border/40 overflow-y-auto rounded-lg border border-border/50">
          {eligible.map((n) => {
            const r = rows[n.id];
            if (!r) return null;
            return (
              <div key={n.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-caption sm:flex">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0"><CountryFlag code={n.country} /></span>
                  <span className="mono min-w-0 truncate text-foreground">{n.tag || n.id}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  {r.phase === "done" && r.ok !== false && <><CheckCircle2 className="h-3.5 w-3.5 text-success" /> Done</>}
                  {(r.phase === "error" || (r.phase === "done" && r.ok === false)) && (
                    <Badge variant="outline" className="gap-1 border-destructive/40 text-destructive"><XCircle className="h-3 w-3" /> {r.detail || "failed"}</Badge>
                  )}
                  {r.phase !== "done" && r.phase !== "error" && (
                    <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {r.phase}</>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-2 text-micro text-muted-foreground">
        Serving budget updates automatically from these results — nothing here is estimated.
      </p>
    </Card>
  );
}
