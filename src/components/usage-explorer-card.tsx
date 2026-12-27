// Shared usage explorer card — one card design reused for node NIC usage and
// per-user traffic so both read identically: window picker, four mini stats,
// an interactive bucket chart, optional quota bar, month-by-month ledger.
//
// The chart is the point of this card. Buckets are derived from the selected
// window (hourly for 24h, daily for 7d/30d, monthly for all-time), every bar
// is hoverable AND clickable, and clicking one pins a detail strip so the
// numbers behind a spike can be read exactly instead of guessed from a
// tooltip that vanishes. Clicking a month in the ledger jumps the chart to
// all-time and pins that month.

import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HardDrive, CalendarDays, ArrowDown, ArrowUp, X, BarChart3 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";

export type UsageSpan = "day" | "week" | "month" | "all";

export interface UsageRow {
  /** ISO timestamp of the bucket. */
  t: string;
  rx: number;
  tx: number;
}

const SPAN_MS: Record<UsageSpan, number> = {
  day: 86400_000,
  week: 7 * 86400_000,
  month: 30 * 86400_000,
  all: 0,
};

export function fmtUsageBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${u[i]}`;
}

/** Remaining quota needs more resolution than a headline figure: with a 1 TiB
 *  cap, a few MiB of real traffic rounded straight back to "1000.0 GiB left"
 *  and "0.0%", so the card looked frozen. Keep enough decimals for the change
 *  to be visible instead of hiding it behind rounding. */
export function fmtQuotaBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const decimals = i >= 3 ? 3 : v < 10 ? 2 : 1;
  return `${v.toFixed(decimals)} ${u[i]}`;
}

/** Percent used, never rounded down to a flat 0.0% while bytes are moving. */
function fmtQuotaPct(pct: number): string {
  if (pct <= 0) return "0";
  if (pct < 0.001) return "<0.001";
  if (pct < 0.1) return pct.toFixed(3);
  if (pct < 10) return pct.toFixed(2);
  return pct.toFixed(1);
}


function monthLabel(key: string): string {
  const [y, mo] = key.split("-");
  const d = new Date(Number(y), Number(mo) - 1, 1);
  return d.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

/** Bucket granularity per window. Keeps the bar count readable on a phone. */
type Grain = "hour" | "day" | "month";
const GRAIN: Record<UsageSpan, Grain> = { day: "hour", week: "day", month: "day", all: "month" };

interface Bucket {
  key: string;
  /** Bucket start, ms. */
  at: number;
  rx: number;
  tx: number;
  short: string;
  long: string;
}

function bucketKey(at: number, grain: Grain): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  if (grain === "month") return `${d.getFullYear()}-${p(d.getMonth() + 1)}`;
  if (grain === "day") return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`;
}

function labelsFor(at: number, grain: Grain): { short: string; long: string } {
  const d = new Date(at);
  if (grain === "month") {
    return {
      short: d.toLocaleDateString(undefined, { month: "short" }),
      long: d.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    };
  }
  if (grain === "day") {
    return {
      short: d.toLocaleDateString(undefined, { day: "numeric" }),
      long: d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }),
    };
  }
  return {
    short: `${String(d.getHours()).padStart(2, "0")}`,
    long: d.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }),
  };
}

export function UsageExplorerCard({
  title,
  badge,
  icon: Icon = HardDrive,
  rows,
  limitBytes = 0,
  /** Authoritative all-time total (counters) when history is incomplete. */
  allTimeBytes = 0,
  totalLabel = "Total",
  capLabel = "Plan cap · remaining",
  capEmptyHint = "no cap set",
  emptyHistoryHint = "No monthly history recorded yet.",
  footer,
  userPerspective = false,
}: {
  title: string;
  badge?: string;
  icon?: LucideIcon;
  rows: UsageRow[];
  limitBytes?: number;
  allTimeBytes?: number;
  totalLabel?: string;
  capLabel?: string;
  capEmptyHint?: string;
  emptyHistoryHint?: string;
  footer?: React.ReactNode;
  /** true = rows are node-measured user traffic (server rx/tx must be flipped
   *  so the card reads from the user's device point of view). */
  userPerspective?: boolean;
}) {
  const [span, setSpan] = useState<UsageSpan>("month");
  const [picked, setPicked] = useState<string | null>(null);
  const cutoff = SPAN_MS[span] ? Date.now() - SPAN_MS[span] : 0;
  const grain = GRAIN[span];

  // Switching window invalidates any pinned bucket key (different grain).
  const spanRef = useRef(span);
  useEffect(() => {
    if (spanRef.current !== span) { spanRef.current = span; setPicked(null); }
  }, [span]);

  const win = useMemo(() => {
    let rx = 0; let tx = 0;
    for (const r of rows) {
      if (cutoff && new Date(r.t).getTime() < cutoff) continue;
      rx += Number(r.rx) || 0;
      tx += Number(r.tx) || 0;
    }
    return { rx, tx };
  }, [rows, cutoff]);

  /** Chart buckets for the selected window, oldest → newest. */
  const buckets = useMemo<Bucket[]>(() => {
    const m = new Map<string, Bucket>();
    for (const r of rows) {
      const at = new Date(r.t).getTime();
      if (!Number.isFinite(at)) continue;
      if (cutoff && at < cutoff) continue;
      const key = bucketKey(at, grain);
      let cur = m.get(key);
      if (!cur) {
        const { short, long } = labelsFor(at, grain);
        cur = { key, at, rx: 0, tx: 0, short, long };
        m.set(key, cur);
      }
      cur.rx += Number(r.rx) || 0;
      cur.tx += Number(r.tx) || 0;
      if (at < cur.at) cur.at = at;
    }
    return Array.from(m.values()).sort((a, b) => a.at - b.at);
  }, [rows, cutoff, grain]);

  const months = useMemo(() => {
    const m = new Map<string, { month: string; rx: number; tx: number }>();
    for (const r of rows) {
      const key = String(r.t).slice(0, 7);
      const cur = m.get(key) ?? { month: key, rx: 0, tx: 0 };
      cur.rx += Number(r.rx) || 0;
      cur.tx += Number(r.tx) || 0;
      m.set(key, cur);
    }
    return Array.from(m.values()).sort((a, b) => b.month.localeCompare(a.month));
  }, [rows]);

  const total = win.rx + win.tx;
  // Lifetime measured by the buckets (all rows, not the selected window).
  const bucketsAllTime = useMemo(
    () => rows.reduce((s, r) => s + (Number(r.rx) || 0) + (Number(r.tx) || 0), 0),
    [rows],
  );
  // ALWAYS the real number: the authoritative cumulative ledger owns quota.
  // The measured buckets are used only when no ledger figure exists at all
  // (nothing recorded yet) — never added to it, never used to inflate it.
  const ledger = Number(allTimeBytes) || 0;
  const metered = ledger > 0 ? ledger : bucketsAllTime;
  const pct = limitBytes ? Math.min(100, (metered / limitBytes) * 100) : 0;

  // Bucket history can start later than the ledger (counters that predate the
  // per-day history, node restarts, pruned buckets). When the selected window
  // already spans every bucket we hold, the window total IS the lifetime total,
  // so showing the smaller bucket sum next to a larger "716 MiB used" quota
  // line reads as two contradictory numbers for the same account. Reconcile to
  // the ledger in that case and label the unrecorded remainder instead.
  const earliestRow = useMemo(() => {
    let min = Infinity;
    for (const r of rows) {
      const at = new Date(r.t).getTime();
      if (Number.isFinite(at) && at < min) min = at;
    }
    return min;
  }, [rows]);
  const windowCoversAllHistory = !cutoff || !rows.length || earliestRow >= cutoff;
  const unrecordedBytes = ledger > 0 ? Math.max(0, ledger - bucketsAllTime) : 0;
  const reconcileWindow = windowCoversAllHistory && unrecordedBytes > 0;

  const tone = pct >= 100 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-success";
  const maxMonth = Math.max(1, ...months.map((m) => m.rx + m.tx));
  const peak = Math.max(1, ...buckets.map((b) => b.rx + b.tx));
  const active = picked ? buckets.find((b) => b.key === picked) ?? null : null;
  // The pinned bucket wins the stat row so clicking a bar actually changes the
  // numbers instead of only drawing a tooltip.
  const shown = active ?? { rx: win.rx, tx: win.tx };
  const shownTotal =
    shown.rx + shown.tx + (!active && reconcileWindow ? unrecordedBytes : 0);

  const jumpToMonth = (key: string) => {
    setSpan("all");
    spanRef.current = "all";
    setPicked(key);
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <Icon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">{title}</span>
        </div>
        <div className="flex items-center gap-2">
          {badge && (
            <Badge variant="outline" className="text-micro font-medium">{badge}</Badge>
          )}
          <Select value={span} onValueChange={(v) => setSpan(v as UsageSpan)}>
            <SelectTrigger className="h-8 w-[150px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="day">Daily (24h)</SelectItem>
              <SelectItem value="week">Weekly (7d)</SelectItem>
              <SelectItem value="month">Monthly (30d)</SelectItem>
              <SelectItem value="all">All-time</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MiniStat
          label={active ? `${totalLabel} · ${active.long}` : `${totalLabel} · ${span === "all" ? "all-time" : span}`}
          value={fmtUsageBytes(shownTotal)}
          sub={
            !active && reconcileWindow
              ? `incl. ${fmtUsageBytes(unrecordedBytes)} used before hour-by-hour history started`
              : undefined
          }
          icon={Icon}
          highlight={Boolean(active)}
        />
        {/* For a user, the node measures traffic from the SERVER's point of
            view: server tx = what the user downloaded, server rx = what the
            user uploaded. Node NIC cards keep the node's own perspective. */}
        <MiniStat label="Download" value={fmtUsageBytes(userPerspective ? shown.tx : shown.rx)} icon={ArrowDown} highlight={Boolean(active)} />
        <MiniStat label="Upload" value={fmtUsageBytes(userPerspective ? shown.rx : shown.tx)} icon={ArrowUp} highlight={Boolean(active)} />
        <MiniStat
          label={capLabel}
          value={limitBytes ? `${fmtQuotaBytes(Math.max(0, limitBytes - metered))} left` : "no cap"}
          sub={limitBytes ? `${fmtQuotaPct(pct)}% of ${fmtUsageBytes(limitBytes)} · ${fmtQuotaBytes(metered)} used` : capEmptyHint}

          icon={CalendarDays}
        />
      </div>

      {limitBytes > 0 && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
          <div className={`h-full rounded-full transition-all duration-500 ${tone}`} style={{ width: `${pct}%` }} />
        </div>
      )}

      {/* ---- interactive bucket chart ---------------------------------- */}
      <div className="mt-4 overflow-hidden rounded-lg border border-border/60">
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-2 text-caption font-medium text-muted-foreground">
          <BarChart3 className="h-3.5 w-3.5" />
          {grain === "hour" ? "Per hour" : grain === "day" ? "Per day" : "Per month"}
          <span className="ml-auto flex items-center gap-3 normal-case tracking-normal">
            <LegendDot className="bg-primary" label={userPerspective ? "Down" : "RX"} />
            <LegendDot className="bg-primary/80" label={userPerspective ? "Up" : "TX"} />
            {active && (
              <Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-caption" onClick={() => setPicked(null)}>
                <X className="h-3 w-3" /> clear
              </Button>
            )}
          </span>
        </div>

        {buckets.length === 0 ? (
          <div className="p-4">
            <EmptyState
              inset
              icon={BarChart3}
              title="No traffic in this window"
              className="border-0 bg-transparent"
            />
          </div>
        ) : (
          <div className="px-3 pb-2 pt-4">
            {/* Y scale + gridlines: a bare block of colour with no reference
                line is unreadable, especially when the window holds a single
                bucket (it filled the whole card edge to edge). */}
            <div className="relative flex gap-2">
              <div className="mono flex h-32 w-14 shrink-0 flex-col justify-between py-[1px] text-right text-micro leading-none text-muted-foreground/70">
                <span>{fmtUsageBytes(peak)}</span>
                <span>{fmtUsageBytes(peak / 2)}</span>
                <span>0</span>
              </div>
              <div className="relative min-w-0 flex-1">
                <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                  <span className="h-px w-full bg-border/50" />
                  <span className="h-px w-full bg-border/40" />
                  <span className="h-px w-full bg-border/70" />
                </div>
            <div className={`relative flex h-32 items-end gap-[3px] ${buckets.length < 6 ? "justify-start" : ""}`}>
              {buckets.map((b) => {
                const t = b.rx + b.tx;
                const h = Math.max(2, (t / peak) * 100);
                // Stacked so the down/up split is visible at a glance. Which
                // half sits on top follows the card's perspective flag.
                const lower = userPerspective ? b.tx : b.rx;
                const lowerPct = t ? (lower / t) * 100 : 0;
                const isOn = active?.key === b.key;
                return (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => setPicked(isOn ? null : b.key)}
                    title={`${b.long} — ${fmtUsageBytes(t)} total (↓ ${fmtUsageBytes(userPerspective ? b.tx : b.rx)} · ↑ ${fmtUsageBytes(userPerspective ? b.rx : b.tx)})`}
                    aria-label={`${b.long}, ${fmtUsageBytes(t)} total, down ${fmtUsageBytes(userPerspective ? b.tx : b.rx)}, up ${fmtUsageBytes(userPerspective ? b.rx : b.tx)}`}
                    aria-pressed={isOn}
                    className={`group relative flex-1 rounded-t-[3px] outline-none transition-all duration-300 focus-visible:ring-2 focus-visible:ring-ring ${
                      isOn ? "ring-2 ring-primary/70" : "opacity-80 hover:opacity-100"
                    }`}
                    style={{ height: `${h}%`, minWidth: 4, maxWidth: buckets.length < 6 ? 72 : undefined }}
                  >
                    {buckets.length <= 12 && (
                      <span className="mono pointer-events-none absolute inset-x-0 -top-4 truncate text-center text-micro tabular-nums text-muted-foreground">
                        {fmtUsageBytes(t)}
                      </span>
                    )}
                    <span className="absolute inset-x-0 top-0 bottom-0 overflow-hidden rounded-t-[3px] bg-primary/70 transition-colors group-hover:bg-primary">
                      <span
                        className="absolute inset-x-0 bottom-0 bg-primary transition-all duration-300"
                        style={{ height: `${lowerPct}%` }}
                      />
                    </span>
                    {/* hover tooltip — the bar is a stacked DOWN+UP total, so
                        spell the split out. Reading only the total is what made
                        a 36 MB download look like 44 MB of usage. */}
                    <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-caption elev-2 group-hover:block">
                      <span className="mono block text-muted-foreground">{b.long}</span>
                      <span className="mono block tabular-nums">total {fmtUsageBytes(t)}</span>
                      <span className="mono block tabular-nums text-primary">↓ {fmtUsageBytes(userPerspective ? b.tx : b.rx)}</span>
                      <span className="mono block tabular-nums text-primary">↑ {fmtUsageBytes(userPerspective ? b.rx : b.tx)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
              </div>
            </div>
            <div className="mono mt-1.5 flex items-center justify-between text-micro text-muted-foreground">
              <span>{buckets[0]?.long}</span>
              <span className="hidden sm:inline">peak {fmtUsageBytes(peak)}</span>
              <span>{buckets.length > 1 ? buckets[buckets.length - 1]?.long : ""}</span>
            </div>
          </div>
        )}

        {active && (
          <div className="grid grid-cols-2 gap-2 border-t border-border/60 bg-primary/5 px-3 py-2 text-caption sm:grid-cols-4">
            <Detail label="Bucket" value={active.long} />
            <Detail label="Total" value={fmtUsageBytes(active.rx + active.tx)} />
            <Detail label="Download" value={fmtUsageBytes(userPerspective ? active.tx : active.rx)} />
            <Detail label="Upload" value={fmtUsageBytes(userPerspective ? active.rx : active.tx)} />
          </div>
        )}
      </div>

      <div className="mt-4 overflow-hidden rounded-lg border border-border/60">
        <div className="flex items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-2 text-caption font-medium text-muted-foreground">
          <CalendarDays className="h-3.5 w-3.5" /> Month-by-month
        </div>
        <div className="divide-y divide-border/50">
          {months.length === 0 && (
            <div className="p-4 text-xs text-muted-foreground">{emptyHistoryHint}</div>
          )}
          {months.map((m) => {
            const t = m.rx + m.tx;
            const isOn = span === "all" && picked === m.month;
            return (
              <button
                key={m.month}
                type="button"
                onClick={() => (isOn ? setPicked(null) : jumpToMonth(m.month))}
                aria-pressed={isOn}
                className={`grid w-full grid-cols-[110px_1fr_auto] items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/40 ${
                  isOn ? "bg-primary/10" : ""
                }`}
              >
                <span className="mono text-caption">{monthLabel(m.month)}</span>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${isOn ? "bg-primary" : "bg-primary/70"}`}
                    style={{ width: `${(t / maxMonth) * 100}%` }}
                  />
                </div>
                <span className="mono text-right text-caption tabular-nums">
                  {fmtUsageBytes(t)}
                  <span className="block text-micro text-muted-foreground">
                    ↓ {fmtUsageBytes(userPerspective ? m.tx : m.rx)} · ↑ {fmtUsageBytes(userPerspective ? m.rx : m.tx)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {footer}
    </Card>
  );
}

function LegendDot({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={`h-2 w-2 rounded-full ${className}`} /> {label}
    </span>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-micro font-medium text-muted-foreground">{label}</div>
      <div className="mono truncate tabular-nums">{value}</div>
    </div>
  );
}

function MiniStat({
  label, value, sub, icon: Icon, highlight = false,
}: { label: string; value: string; sub?: string; icon: LucideIcon; highlight?: boolean }) {
  return (
    <div
      className={`rounded-lg border p-3 transition-colors ${
        highlight ? "border-primary/50 bg-primary/5" : "border-border/60 bg-muted/10"
      }`}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 font-display text-lg tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-caption text-muted-foreground tabular-nums">{sub}</div>}
    </div>
  );
}
