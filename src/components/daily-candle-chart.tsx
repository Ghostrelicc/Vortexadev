import { useMemo, useState } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatBytes } from "@/lib/api";

type DailyRow = { day: string; rxBytes: number; txBytes: number; totalBytes: number };
type FineRow = { t: string; rxBytes: number; txBytes: number };
type Range = "daily" | "7d" | "monthly" | "all";

export function DailyCandleChart({
  daily,
  fine = [],
  bihour = [],
  createdAt,
}: {
  daily: DailyRow[];
  fine?: FineRow[];
  bihour?: FineRow[];
  createdAt?: string;
}) {
  const [range, setRange] = useState<Range>("daily");

  const { data, unit, totalDl, totalUl } = useMemo(() => {
    let rows: { label: string; download: number; upload: number }[] = [];
    const sortedDaily = (daily ?? []).slice().sort((a, b) => a.day.localeCompare(b.day));

    const fmtTime = (iso: string) => {
      const d = new Date(iso);
      return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    };

    if (range === "daily") {
      // Last 24h in 2-hour buckets.
      rows = (bihour ?? []).map((h) => ({
        label: fmtTime(h.t),
        download: h.txBytes,
        upload: h.rxBytes,
      }));
    } else if (range === "7d" || range === "monthly") {
      // Pad the window with zero-days so a quiet account still gets a readable
      // baseline instead of an empty "awaiting data" panel.
      const days = range === "7d" ? 7 : 30;
      const byDay = new Map(sortedDaily.map((r) => [r.day, r]));
      const today = new Date();
      rows = Array.from({ length: days }, (_, i) => {
        const d = new Date(today);
        d.setDate(d.getDate() - (days - 1 - i));
        const key = d.toISOString().slice(0, 10);
        const r = byDay.get(key);
        return {
          label: key.slice(5),
          download: r?.txBytes ?? 0,
          upload: r?.rxBytes ?? 0,
        };
      });

    } else {
      // All-time: per-month totals from account creation.
      const buckets = new Map<string, { d: number; u: number }>();
      const firstStr = createdAt
        ? createdAt.slice(0, 10)
        : sortedDaily[0]?.day ?? new Date().toISOString().slice(0, 10);
      const start = new Date(firstStr + "T00:00:00Z");
      const now = new Date();
      const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
      while (cur <= now) {
        buckets.set(cur.toISOString().slice(0, 7), { d: 0, u: 0 });
        cur.setUTCMonth(cur.getUTCMonth() + 1);
      }
      for (const r of sortedDaily) {
        const key = r.day.slice(0, 7);
        const b = buckets.get(key);
        if (b) { b.d += r.txBytes; b.u += r.rxBytes; }
      }
      const fmtMonth = (k: string) => {
        const [y, m] = k.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1, 1)).toLocaleString(undefined, { month: "short", year: "2-digit" });
      };
      rows = [...buckets.entries()].map(([k, v]) => ({ label: fmtMonth(k), download: v.d, upload: v.u }));
    }

    const max = Math.max(1, ...rows.flatMap((r) => [r.download, r.upload]));
    const unit =
      max >= 1024 ** 3 ? { label: "GB", div: 1024 ** 3 } :
      max >= 1024 ** 2 ? { label: "MB", div: 1024 ** 2 } :
      max >= 1024      ? { label: "KB", div: 1024 } :
                         { label: "B",  div: 1 };
    const data = rows.map((r) => ({
      ...r,
      dlU: +(r.download / unit.div).toFixed(2),
      ulU: +(r.upload / unit.div).toFixed(2),
    }));
    const totalDl = rows.reduce((s, r) => s + r.download, 0);
    const totalUl = rows.reduce((s, r) => s + r.upload, 0);
    return { data, unit, totalDl, totalUl };
  }, [daily, fine, bihour, range, createdAt]);

  // A quiet range is real information: a flat zero baseline reads far better
  // than "awaiting data" forever. Only an empty series is genuinely unknown.
  const hasData = data.length >= 2;

  return (
    <Card className="relative overflow-hidden border-border/60 bg-card/70 p-4 backdrop-blur sm:p-5">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-primary/40" />
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight">Usage over time</h3>
          <div className="mt-0.5 text-[10px] font-medium text-muted-foreground/70">
            Download vs Upload · per-bucket values (not cumulative)
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--chart-1)]" />
              <span className="text-muted-foreground">Download</span>
              <span className="mono font-semibold text-foreground">{formatBytes(totalDl)}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--chart-2)]" />
              <span className="text-muted-foreground">Upload</span>
              <span className="mono font-semibold text-foreground">{formatBytes(totalUl)}</span>
            </span>
            <span className="text-muted-foreground/70">
              · Total{" "}
              <span className="mono font-semibold text-foreground/80">
                {formatBytes(totalDl + totalUl)}
              </span>
            </span>
          </div>
        </div>
        <Tabs value={range} onValueChange={(v) => setRange(v as Range)} className="min-w-0">
          <TabsList className="h-9 w-full justify-start overflow-x-auto rounded-lg bg-muted/20 p-1 lg:w-auto">
            <TabsTrigger value="daily" className="shrink-0 px-3 text-[10px] font-medium">24H</TabsTrigger>
            <TabsTrigger value="7d" className="shrink-0 px-3 text-[10px] font-medium">7D</TabsTrigger>
            <TabsTrigger value="monthly" className="shrink-0 px-3 text-[10px] font-medium">30D</TabsTrigger>
            <TabsTrigger value="all" className="shrink-0 px-3 text-[10px] font-medium">All Time</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="h-64 w-full rounded-xl border border-border/40 bg-muted/5 p-3 sm:h-72">
        {!hasData ? (
          <div className="flex h-full flex-col items-center justify-center rounded-xl text-center">
            <p className="text-[10px] font-medium text-muted-foreground/50">Awaiting data</p>
            <p className="mt-1 max-w-[260px] text-xs text-muted-foreground/50">
              No traffic recorded for this range yet — the chart fills in as usage is reported.
            </p>
          </div>
        ) : (
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ left: 0, right: 8, top: 12, bottom: 4 }}>
            <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 9, fontWeight: 600, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis
              domain={[0, (max: number) => (max > 0 ? +(max * 1.15).toFixed(2) : 1)]}
              tick={{ fontSize: 9, fontWeight: 600, fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              unit={` ${unit.label}`}
              width={66}
            />

            <Tooltip
              cursor={{ stroke: "var(--primary)", strokeOpacity: 0.25 }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.[0]?.payload) return null;
                const point = payload[0].payload;
                return <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg">
                  <p className="mb-1 font-medium text-foreground">{label}</p>
                  <p>Download <span className="mono">{formatBytes(point.download)}</span></p>
                  <p>Upload <span className="mono">{formatBytes(point.upload)}</span></p>
                  <p className="mt-1 border-t border-border pt-1 font-medium">Total <span className="mono">{formatBytes(point.download + point.upload)}</span></p>
                </div>;
              }}
            />
            <Legend
              wrapperStyle={{ fontSize: 11 }}
              formatter={(v) => (v === "dlU" ? "Download" : "Upload")}
            />
            <Line type="monotone" dataKey="dlU" stroke="var(--chart-1)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="ulU" stroke="var(--chart-2)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}
