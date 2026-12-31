// Live NIC speed for one node — driver link speed vs. what the interfaces are
// actually pushing right now, straight from the agent heartbeat (rxBps/txBps
// deltas on /proc/net/dev). Kept separate from the NIC usage totals card so
// throughput and volume are never confused with each other.

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Gauge, Download, Upload, Wifi } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import type { NicStat } from "@/components/node-nics-card";

function fmtBps(bps: number): string {
  if (!bps) return "0 bps";
  const u = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0; let v = bps;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i += 1; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
function fmtLink(mbps: number): string {
  if (!mbps) return "n/a";
  return mbps >= 1000 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`;
}

export function NodeNicSpeedCard({ nics, nodeLabel }: { nics: NicStat[]; nodeLabel: string }) {
  const list = (nics ?? []).filter((n) => n.name);
  const rxBps = list.reduce((s, n) => s + Math.max(0, Number(n.rxBps) || 0), 0);
  const txBps = list.reduce((s, n) => s + Math.max(0, Number(n.txBps) || 0), 0);
  const totalBps = rxBps + txBps;
  const linkMbps = list.reduce((s, n) => s + Math.max(0, Number(n.speedMbps) || 0), 0);
  const capBps = linkMbps * 1_000_000;
  const pct = capBps ? Math.min(100, (totalBps / capBps) * 100) : 0;
  const tone = pct >= 85 ? "bg-destructive" : pct >= 60 ? "bg-warning" : "bg-success";

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Gauge className="h-3.5 w-3.5" />
          <span className="text-caption font-medium">NIC speed · {nodeLabel}</span>
        </div>
        <Badge variant="outline" className="text-micro">
          live throughput
        </Badge>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border/60 bg-muted/10 p-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Wifi className="h-3.5 w-3.5" /> Combined now
          </div>
          <div className="mt-1 font-display text-[1.1rem] tabular-nums text-destructive">{fmtBps(totalBps)}</div>
          <div className="mono mt-0.5 text-caption text-muted-foreground">
            {linkMbps ? `link ${fmtLink(linkMbps)}` : "link speed not reported"}
          </div>
        </div>
        <div className="rounded-lg border border-border/60 bg-muted/10 p-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Download className="h-3.5 w-3.5" /> Download rate
          </div>
          <div className="mt-1 font-display text-[1.1rem] tabular-nums text-primary">{fmtBps(rxBps)}</div>
        </div>
        <div className="rounded-lg border border-border/60 bg-muted/10 p-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Upload className="h-3.5 w-3.5" /> Upload rate
          </div>
          <div className="mt-1 font-display text-[1.1rem] tabular-nums text-destructive">{fmtBps(txBps)}</div>
        </div>
      </div>

      {capBps > 0 && (
        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
            <div className={`h-full rounded-full transition-colors ${tone}`} style={{ width: `${pct}%` }} />
          </div>
          <div className="mono mt-1 flex items-center justify-between text-caption tabular-nums text-muted-foreground">
            <span>{pct.toFixed(1)}% of {fmtLink(linkMbps)} aggregate link</span>
            <span>{fmtBps(Math.max(0, capBps - totalBps))} headroom</span>
          </div>
        </div>
      )}

      {list.length === 0 ? (
        <EmptyState
          inset
          icon={Gauge}
          title="No interface data yet"
          description="The node agent reports NIC speed on its next heartbeat."
          className="mt-4"
        />
      ) : (
        <div className="mt-3 space-y-2">
          {list.map((n) => {
            const rx = Math.max(0, Number(n.rxBps) || 0);
            const tx = Math.max(0, Number(n.txBps) || 0);
            const link = Math.max(0, Number(n.speedMbps) || 0);
            const nicCap = link * 1_000_000;
            const nicPct = nicCap ? Math.min(100, ((rx + tx) / nicCap) * 100) : 0;
            const nicTone = nicPct >= 85 ? "bg-destructive" : nicPct >= 60 ? "bg-warning" : "bg-success";
            return (
              <div key={n.name} className="rounded-lg border border-border/60 bg-muted/10 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${n.up ? "bg-success" : "bg-destructive"}`} />
                  <span className="mono text-caption font-medium">{n.name}</span>
                  <Badge variant="outline" className="mono text-xs">{link ? `${fmtLink(link)} link` : "link speed n/a"}</Badge>
                  {n.duplex && n.duplex !== "unknown" && (
                    <Badge variant="outline" className="mono text-xs">{n.duplex} duplex</Badge>
                  )}
                  <span className="mono ml-auto text-xs tabular-nums text-primary">↓ {fmtBps(rx)}</span>
                  <span className="mono text-xs tabular-nums text-destructive">↑ {fmtBps(tx)}</span>
                </div>
                {nicCap > 0 && (
                  <div className="mt-2">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
                      <div className={`h-full rounded-full ${nicTone}`} style={{ width: `${nicPct}%` }} />
                    </div>
                    <div className="mono mt-1 text-caption tabular-nums text-muted-foreground">
                      {nicPct.toFixed(1)}% of link used
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
