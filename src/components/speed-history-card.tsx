// Reusable persistent speed-history card (Live / Daily / Weekly / Monthly / All time).
//
// Live samples are folded into per-minute buckets in localStorage so the
// longer ranges keep stacking across reloads instead of resetting.
import { useEffect, useMemo, useRef, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Activity, TrendingUp, ArrowUpRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  formatSpeedTick,
  readSpeedHistory,
  recordSpeed,
  speedCacheQuery,
  speedInRange,
  speedSummary,
  type SpeedBucket,
  type SpeedRange,
} from "@/lib/speed-history-store";

const RANGES: { value: SpeedRange; label: string }[] = [
  { value: "live", label: "Live" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "all", label: "All time" },
];

function fmtBps(bps: number) {
  if (!bps || bps < 1) return "0 bps";
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 2 : v < 100 && i > 0 ? 1 : 0)} ${units[i]}`;
}

const LIVE_MAX_POINTS = 120;

export function SpeedHistoryCard({
  storeKey,
  title = "Speed history",
  downBps,
  upBps,
  serverId,
}: {
  storeKey: string;
  title?: string;
  downBps: number;
  upBps: number;
  /** Read longer ranges from the server recorder (node id or "__fleet__")
   *  instead of browser-sampled buckets. */
  serverId?: string;
}) {
  const [range, setRange] = useState<SpeedRange>("live");
  const [localHist, setHist] = useState<SpeedBucket[]>([]);
  const server = useQuery(speedCacheQuery(serverId ?? "", !!serverId && range !== "live"));
  const hist = serverId ? (server.data ?? localHist) : localHist;
  const [live, setLive] = useState<{ t: number; down: number; up: number }[]>([]);

  useEffect(() => {
    setHist(readSpeedHistory(storeKey));
    setLive([]);
  }, [storeKey]);

  // Sample on a steady 1 s tick. The rates live in a ref so a new prop value
  // does not tear down and restart the interval (which used to drop samples
  // and leave the chart with a single point).
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  const rateRef = useRef({ down: downBps, up: upBps });
  rateRef.current = { down: downBps, up: upBps };
  useEffect(() => {
    const sample = () => {
      const t = Date.now();
      const { down, up } = rateRef.current;
      if (!serverIdRef.current) setHist(recordSpeed(storeKey, down, up, t));
      setLive((prev) => [...prev, { t, down, up }].slice(-LIVE_MAX_POINTS));
    };
    sample();
    const id = window.setInterval(sample, 1000);
    return () => window.clearInterval(id);
  }, [storeKey]);


  const points = useMemo(() => {
    if (range === "live") return live;
    return speedInRange(hist, range).map((p) => ({ t: p.ts, down: p.down, up: p.up }));
  }, [range, live, hist]);

  const summary = useMemo(() => speedSummary(hist, range), [hist, range]);
  const peakDown = range === "live" ? points.reduce((m, p) => Math.max(m, p.down), 0) : summary.peakDown;
  const peakUp = range === "live" ? points.reduce((m, p) => Math.max(m, p.up), 0) : summary.peakUp;
  // Two samples are enough to draw a line. A quiet link is real information —
  // a flat baseline at 0 reads far better than "awaiting data" forever.
  const hasData = points.length >= 2;

  const rangeLabel = range === "live" ? "Live telemetry" : RANGES.find((r) => r.value === range)?.label ?? "";
  const gid = storeKey.replace(/[^a-zA-Z0-9]/g, "-");
  
  const now = Date.now();
  const spanMs =
    range === "daily" ? 24 * 3600_000 :
    range === "weekly" ? 7 * 24 * 3600_000 :
    range === "monthly" ? 30 * 24 * 3600_000 : 0;
  const xDomain: [number | string, number | string] = spanMs ? [now - spanMs, now] : ["dataMin", "dataMax"];

  return (
    <Card className="overflow-hidden p-5">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
            <div className="flex items-center gap-2 mt-0.5 text-[10px] font-medium text-muted-foreground/70">
              {rangeLabel} · {points.length} samples
            </div>
          </div>
        </div>
        
        <div className="flex items-center gap-3">
            <Tabs value={range} onValueChange={(v) => setRange(v as SpeedRange)}>
                <TabsList className="bg-muted/20 p-1 rounded-lg h-9">
                    {RANGES.map((r) => (
                        <TabsTrigger 
                            key={r.value} 
                            value={r.value} 
                            className="px-3 text-[10px] font-medium data-[state=active]:bg-background data-[state=active]:shadow-sm"
                        >
                            {r.label}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-6 md:grid-cols-4">
        <div className="space-y-1">
            <div className="text-[10px] font-medium text-muted-foreground/60">Current status</div>
            <div className="flex items-center gap-2">
                <Badge variant="success" className="mono tabular-nums">
                    ↓{fmtBps(downBps)}
                </Badge>
                <Badge variant="info" className="mono tabular-nums">
                    ↑{fmtBps(upBps)}
                </Badge>
            </div>
        </div>
        <div className="space-y-1">
            <div className="text-[10px] font-medium text-muted-foreground/60">Peak {rangeLabel}</div>
            <div className="mono text-xs font-medium tabular-nums">
                ↓{fmtBps(peakDown)} <span className="text-muted-foreground/30 mx-1">/</span> ↑{fmtBps(peakUp)}
            </div>
        </div>
        {range !== "live" && (
            <div className="space-y-1 col-span-2">
                <div className="text-[10px] font-medium text-muted-foreground/60">Average throughput</div>
                <div className="mono text-xs font-medium tabular-nums">
                    ↓{fmtBps(summary.avgDown)} <span className="text-muted-foreground/30 mx-1">/</span> ↑{fmtBps(summary.avgUp)}
                </div>
            </div>
        )}
      </div>

      <div className="h-56 w-full mt-2 rounded-xl border border-border/40 bg-muted/5 p-4">
        {!hasData ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <TrendingUp className="h-8 w-8 text-muted-foreground/20 mb-2" />
            <p className="text-[10px] font-medium text-muted-foreground/50">
                Awaiting data
            </p>
            <p className="mt-1 text-xs text-muted-foreground/40 max-w-[240px]">
                {range === "live"
                  ? "Chart will populate automatically as active sessions begin routing traffic."
                  : "Historical data is being aggregated in the background."}
            </p>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ left: -20, right: 0, top: 10, bottom: 0 }}>
              <defs>
                <linearGradient id={`shc-dn-${gid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.4} />
                  <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id={`shc-up-${gid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.2} />
                  <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                domain={xDomain as any}
                allowDataOverflow
                scale="time"
                minTickGap={40}
                tickFormatter={(v) => (range === "live"
                  ? new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
                  : formatSpeedTick(v, range))}
                tick={{ fontSize: 9, fontWeight: 600, fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis 
                domain={[0, (max: number) => (max > 0 ? max * 1.15 : 1000)]}
                tickFormatter={(v) => fmtBps(v)} 
                tick={{ fontSize: 9, fontWeight: 600, fill: "var(--muted-foreground)" }} 
                axisLine={false}
                tickLine={false}
                width={70} 
              />
              <Tooltip
                contentStyle={{ 
                    background: "var(--popover)", 
                    border: "1px solid var(--border)", 
                    borderRadius: 12, 
                    fontSize: 10,
                    fontWeight: 600,
                    boxShadow: "0 10px 25px -5px rgba(0,0,0,0.2)"
                }}
                labelFormatter={(v) => new Date(v as number).toLocaleString()}
                formatter={(v: number, k) => [fmtBps(v), k === "down" ? "Download" : "Upload"]}
              />
              <Area 
                type="monotone" 
                dataKey="down" 
                stroke="var(--primary)" 
                fill={`url(#shc-dn-${gid})`} 
                strokeWidth={2} 
                dot={false}
                isAnimationActive={false} 
              />
              <Area 
                type="monotone" 
                dataKey="up" 
                stroke="var(--primary)" 
                strokeOpacity={0.4}
                fill={`url(#shc-up-${gid})`} 
                strokeWidth={2} 
                dot={false}
                isAnimationActive={false} 
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
      
      <div className="mt-4 flex items-center justify-between border-t border-border/40 pt-4">
        <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-primary" />
                <span className="text-[10px] font-medium text-muted-foreground">Download</span>
            </div>
            <div className="flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-primary/40" />
                <span className="text-[10px] font-medium text-muted-foreground">Upload</span>
            </div>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] font-medium text-primary/60">
            <ArrowUpRight className="h-3 w-3" /> Real-time analytics
        </div>
      </div>
    </Card>
  );
}
