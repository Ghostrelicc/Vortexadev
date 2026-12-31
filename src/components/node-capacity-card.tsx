import { useEffect, useState } from "react";
import {
  Building2, Gauge, Leaf, Loader2, PlugZap, Radar, Timer, TrendingUp, Users, Zap, Clock,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { formatBytes } from "@/lib/api";
import type { NodeRow } from "@/lib/nodes-store";
import { listProviders, planSpecSummary, monthlyCostForNode } from "@/lib/infra-providers-store";
import {
  getBench, runNodeSpeedtest, probeNodeNetwork, measurePanelRtt, fmtMbps,
  SPEEDTEST_PRESETS, type SpeedtestPreset,
} from "@/lib/node-bench-store";
import { cn } from "@/lib/utils";

export function NodeCapacityCard({ row }: { row: NodeRow }) {
  const [state, setState] = useState(() => getBench(row.id));
  const [busy, setBusy] = useState<"" | "speed" | "probe" | "rtt">("");
  const [preset, setPreset] = useState<SpeedtestPreset>("light");

  useEffect(() => { setState(getBench(row.id)); }, [row.id]);

  const providers = listProviders();
  const provider = providers.find((p) => p.id === row.providerId);
  const plan = provider?.plans.find((p) => p.id === row.providerPlanId);
  const monthly = monthlyCostForNode(row, providers);

  const bench = state.bench;
  const probe = state.probe;
  const rtt = state.rtt;

  const costPerTiB = bench?.capacity?.monthlyTiB && monthly
    ? monthly / bench.capacity.monthlyTiB
    : 0;

  const run = async (kind: "speed" | "probe" | "rtt") => {
    setBusy(kind);
    try {
      if (kind === "speed") {
        if (!(row.id === "local-01" || row.isMaster)) toast.info("The node runs its own speed test (~2 min) and sends the result.");
        const r = await runNodeSpeedtest(row, SPEEDTEST_PRESETS[preset]);
        r.ok ? toast.success(`Speedtest · ↓ ${fmtMbps(r.downMbps)} ↑ ${fmtMbps(r.upMbps)}`, { important: true })
             : toast.error(r.error || "Speedtest failed");
      } else if (kind === "probe") {
        const r = await probeNodeNetwork(row);
        r.ok ? toast.success(`Probe · ${r.avgMs} ms · ${r.lossPct}% loss`, { important: true })
             : toast.error("Network probe failed");
      } else {
        const r = await measurePanelRtt(row);
        r.ok ? toast.success(`Your ping to ${row.id}: ${r.avgMs} ms`, { important: true })
             : toast.error(r.error || "Node did not answer");
      }
    } finally {
      setState(getBench(row.id));
      setBusy("");
    }
  };

  return (
    <Card className="p-5">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Gauge className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-sm font-semibold tracking-tight text-foreground">Performance &amp; capacity</h2>
            <p className="text-caption leading-relaxed text-muted-foreground">Uplink benchmarks, network latency, and budget analysis.</p>
          </div>
        </div>
        
        <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-1.5">
          <Building2 className="h-3.5 w-3.5 text-primary/60" />
          {provider ? (
            <div className="flex items-center gap-2 text-caption font-bold">
              <span className="text-foreground">{provider.name}</span>
              <span className="text-muted-foreground/50">/</span>
              <span className="text-muted-foreground">{plan?.name}</span>
              {monthly > 0 && <Badge variant="secondary" size="sm" className="rounded-md font-mono text-micro ml-1">${monthly.toFixed(2)}/mo</Badge>}
            </div>
          ) : (
            <span className="text-caption font-medium text-muted-foreground/60">No infrastructure provider assigned</span>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric 
            icon={TrendingUp} 
            label="Download Capacity" 
            value={bench ? fmtMbps(bench.downMbps) : "---"} 
            accent="text-primary"
        />
        <Metric 
            icon={PlugZap} 
            label="Upload Capacity" 
            value={bench ? fmtMbps(bench.upMbps) : "---"} 
            accent="text-primary/80"
        />
        <Metric
          icon={Timer}
          label="Internal Latency"
          value={probe ? `${probe.avgMs} ms` : "---"}
          sub={probe ? `${probe.lossPct}% loss · ${probe.jitterMs} ms jitter` : "Node to Internet"}
          accent={probe && probe.lossPct > 1 ? "text-destructive" : "text-success-foreground"}
        />
        <Metric
          icon={Radar}
          label="Panel RTT (Ping)"
          value={rtt?.ok ? `${rtt.avgMs} ms` : rtt ? "unreachable" : "---"}
          sub={rtt?.ok ? `±${rtt.jitterMs} ms jitter` : "Browser to Agent"}
        />
      </div>

      {bench?.capacity && (
        <div className="mt-6 rounded-xl border border-border/50 bg-muted/10 p-5">
            <div className="flex items-center justify-between mb-4">
                <div className="text-micro font-medium text-muted-foreground/70">Budget & Utilization</div>
                {costPerTiB > 0 && (
                    <Badge variant="outline" className="mono text-micro font-bold border-primary/20 bg-primary/5 text-primary px-2 py-0.5 rounded-md">
                        ${costPerTiB.toFixed(2)} per TiB Served
                    </Badge>
                )}
            </div>
            <div className="grid gap-6 sm:grid-cols-3">
                <div className="space-y-1">
                    <div className="flex items-center gap-2 text-caption font-medium text-muted-foreground">
                        <Zap className="h-3 w-3" /> Usable Throughput
                    </div>
                    <div className="font-display text-[1.1rem] font-bold tabular-nums text-foreground">
                        {fmtMbps(bench.capacity.usableMbps)}
                    </div>
                    <div className="text-micro text-muted-foreground/60 font-medium">
                        NIC: {fmtMbps(bench.linkMbps || 0)} · {bench.iface || "eth0"}
                    </div>
                </div>
                <div className="space-y-1">
                    <div className="flex items-center gap-2 text-caption font-medium text-muted-foreground">
                        <TrendingUp className="h-3 w-3" /> Monthly Ceiling
                    </div>
                    <div className="font-display text-[1.1rem] font-bold tabular-nums text-foreground">
                        {bench.capacity.monthlyTiB} TiB <span className="text-sm text-muted-foreground/60">/ mo</span>
                    </div>
                    <div className="text-micro text-muted-foreground/60 font-medium">
                        {Math.round(bench.capacity.dutyCycle * 100)}% sustained duty cycle
                    </div>
                </div>
                <div className="space-y-1">
                    <div className="flex items-center gap-2 text-caption font-medium text-muted-foreground">
                        <Users className="h-3 w-3" /> Estimated Users
                    </div>
                    <div className="font-display text-[1.1rem] font-bold tabular-nums text-foreground">
                        ≈ {bench.capacity.concurrentUsers}
                    </div>
                    <div className="text-micro text-muted-foreground/60 font-medium">
                        at {bench.capacity.perUserMbps} Mbps per user
                    </div>
                </div>
            </div>
        </div>
      )}

      {state.history.length > 1 && (
        <div className="mt-6 rounded-xl border border-border/50 bg-muted/5 p-4">
          <div className="mb-2 text-micro font-medium text-muted-foreground/70">Benchmark History</div>
          <HistorySparkline history={state.history} />
        </div>
      )}

      {probe && probe.results.length > 0 && (
        <div className="mt-6 overflow-hidden rounded-xl border border-border/50">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-muted/30">
                <th className="px-4 py-2.5 text-micro font-medium text-muted-foreground">Endpoint</th>
                <th className="px-4 py-2.5 text-micro font-medium text-muted-foreground text-right">Avg Latency</th>
                <th className="px-4 py-2.5 text-micro font-medium text-muted-foreground text-right">Packet Loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30">
              {probe.results.map((r) => (
                <tr key={r.target} className="hover:bg-muted/10 transition-colors">
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="mono text-xs font-bold text-foreground/80">{r.target}</div>
                    <div className="text-micro text-muted-foreground font-medium capitalize">{r.mode}</div>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="mono text-xs font-bold tabular-nums">{r.ok ? `${r.avgMs} ms` : "---"}</div>
                    <div className="text-micro text-muted-foreground font-medium tabular-nums">{r.ok ? `${r.minMs} / ${r.maxMs} ms` : r.error}</div>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <Badge variant="outline" className={cn("mono text-micro font-bold rounded px-1.5 py-0", r.lossPct > 1 ? "border-destructive/30 text-destructive bg-destructive/5" : "border-success/30 text-success-foreground bg-success/5")}>
                        {r.lossPct}%
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-8 flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-caption font-medium text-muted-foreground mr-2">
                <Zap className="h-3.5 w-3.5" /> Test Size:
            </div>
            {(["light", "standard", "thorough"] as const).map((p) => (
                <button
                    key={p}
                    onClick={() => setPreset(p)}
                    className={cn(
                        "px-3 py-1 text-micro font-medium rounded-md border transition-colors",
                        preset === p 
                            ? "bg-primary border-primary text-primary-foreground"
                            : "bg-muted/20 border-border/50 text-muted-foreground hover:border-border hover:bg-muted/30"
                    )}
                >
                    {p} · {formatBytes(SPEEDTEST_PRESETS[p])}
                </button>
            ))}
            <span className="text-micro font-medium text-muted-foreground/50 italic ml-auto">
                Each run consumes ≈{formatBytes(SPEEDTEST_PRESETS[preset] * 2)} of transit.
            </span>
        </div>
        
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="font-medium text-micro h-9" disabled={!!busy} onClick={() => void run("speed")}>
            {busy === "speed" ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Gauge className="mr-2 h-3.5 w-3.5" />}
            {busy === "speed" ? "Node is testing (~2 min)…" : "Run Speedtest"}
          </Button>
          <Button size="sm" variant="secondary" className="font-medium text-micro h-9" disabled={!!busy} onClick={() => void run("probe")}>
            {busy === "probe" ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Timer className="mr-2 h-3.5 w-3.5" />}
            Probe Network
          </Button>
          <Button size="sm" variant="outline" className="font-medium text-micro h-9" disabled={!!busy} onClick={() => void run("rtt")}>
            {busy === "rtt" ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Radar className="mr-2 h-3.5 w-3.5" />}
            Ping Agent
          </Button>
        </div>
        
        {bench && (
            <div className="flex items-center gap-2 text-micro font-medium text-muted-foreground/60 border-t border-border/30 pt-4">
                <Clock className="h-3 w-3" />
                Last measurement: {new Date(bench.measuredAt).toLocaleString()}
                {(state.testRuns ?? 0) > 0 && (
                    <>
                        <span className="mx-1">·</span>
                        {state.testRuns} runs consumed {formatBytes(state.testBytes ?? 0)} total
                    </>
                )}
            </div>
        )}
      </div>
    </Card>
  );
}

function Metric({ icon: Icon, label, value, sub, accent }: {
  icon: typeof Gauge; label: string; value: string; sub?: string; accent?: string;
}) {
  return (
    <div className="rounded-xl border border-border/50 bg-muted/10 p-4 transition-colors hover:border-border">
      <div className="flex items-center gap-2 text-micro font-medium text-muted-foreground/70">
        <Icon className="h-3 w-3" /> {label}
      </div>
      <div className={cn("mt-2 font-display text-[1.4rem] font-bold tabular-nums", accent ?? "text-foreground")}>
        {value}
      </div>
      {sub && <div className="mt-1 text-micro font-medium text-muted-foreground/50 truncate">{sub}</div>}
    </div>
  );
}

function HistorySparkline({ history }: { history: { at: number; downMbps: number; upMbps: number; avgMs: number; lossPct: number }[] }) {
  const pts = history.slice(-20);
  const max = Math.max(1, ...pts.map((p) => Math.max(p.downMbps, p.upMbps)));
  const w = 400, h = 60;
  const step = pts.length > 1 ? w / (pts.length - 1) : w;
  const line = (pick: (p: typeof pts[number]) => number) =>
    pts.map((p, i) => `${i === 0 ? "M" : "L"} ${(i * step).toFixed(1)} ${(h - (pick(p) / max) * h).toFixed(1)}`).join(" ");
  return (
    <div className="mt-2">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-12 w-full" preserveAspectRatio="none">
        <path d={line((p) => p.downMbps)} fill="none" stroke="var(--primary)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        <path d={line((p) => p.upMbps)} fill="none" stroke="var(--primary)" strokeOpacity={0.4} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="mt-3 flex flex-wrap gap-4 text-micro font-medium">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" /> Download (Mbps)</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary/40" /> Upload (Mbps)</span>
        <span className="text-muted-foreground/50 ml-auto">{pts.length} samples</span>
      </div>
    </div>
  );
}
