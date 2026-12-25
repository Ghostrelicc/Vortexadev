import { CountryFlag } from "@/components/ui/country-flag";
// Per-node monitoring card.
//
// Layout: a row of context tiles (region / agent / latency / health), a row of
// resource meters with big numerals, and a users + benchmark strip. Identity
// (flag, id, status, IP, live rates, version) is intentionally NOT repeated
// here — the list row's own identity strip right above this card shows it.
// Colour comes only from design tokens (primary / success / warning /
// destructive) — never a hardcoded blue or violet.
//
// Deliberately omits any block it has no real data for — no "0%", no "—"
// placeholders standing in for a measurement that never happened. What is
// shown is always either a live heartbeat value, an admin-set field, or a
// real benchmark result.

import {
  Activity, Cpu, Gauge, HardDrive, Heart, Package,
  Radio, Timer, Users,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { formatBytes } from "@/lib/api";
import { countryName, isNodeUp, liveStatus, type NodeRow } from "@/lib/nodes-store";
import { fmtAgo } from "@/lib/user-presence-store";
import { fmtMbps, nodeQuality, type NodeBench } from "@/lib/node-bench-store";

export interface NodeMonitorBeat {
  lastSeenAt?: number;
  cpu?: number;
  ram?: number;
  disk?: number;
  ramTotalBytes?: number;
  ramUsedBytes?: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  nicIn?: number;
  nicOut?: number;
  version?: string;
  ip?: string;
  cores?: number;
  onlineUsers?: string[];
  services?: Record<string, { installed?: boolean; running?: boolean; uptime?: number }>;
}

import { SmoothNumber } from "@/components/smooth-value";

function fmtDur(ms: number): string {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Context tile: icon + headline + caption. */
function Tile({
  icon: Icon, title, caption, tone, right,
}: {
  icon: typeof Cpu; title: React.ReactNode; caption?: string; tone?: string; right?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-xl border border-border/50 bg-muted/15 px-3 py-2.5">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className={`truncate font-display text-[11px] leading-tight ${tone ?? "text-foreground"}`}>{title}</div>
        {caption && <div className="mono mt-0.5 truncate text-[10px] text-muted-foreground">{caption}</div>}
      </div>
      {right}
    </div>
  );
}

/** Resource meter: big percentage, bar, and the raw used/total underneath. */
function Meter({
  label, value, icon: Icon, sub,
}: { label: string; value?: number; icon: typeof Cpu; sub?: string }) {
  const known = value != null;
  const v = Math.min(100, Math.max(0, value ?? 0));
  const tone = v >= 90 ? "bg-destructive" : v >= 75 ? "bg-warning" : "bg-primary";
  const text = v >= 90 ? "text-destructive" : v >= 75 ? "text-warning" : "text-foreground";
  return (
    <div className="min-w-0 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="mono truncate text-[10px] font-medium">{label}</span>
      </div>
      <div className={`mt-1.5 font-display text-xl leading-none tabular-nums ${known ? text : "text-muted-foreground"}`}>
        {known ? <><SmoothNumber value={v} format={(n) => String(Math.round(n))} />%</> : "—"}
      </div>
      <div className="mt-2 h-[5px] w-full overflow-hidden rounded-full bg-background/70">
        <div
          className={`h-full rounded-full ${known ? tone : "bg-muted"} transition-[width] duration-500`}
          style={{ width: `${known ? v : 0}%` }}
        />
      </div>
      {sub && <div className="mono mt-1.5 truncate text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

export interface NodeMonitorCardProps {
  row: NodeRow;
  beat?: NodeMonitorBeat;
  bench?: NodeBench;
  /** Optional Xray-core version if the caller has already fetched it. */
  xrayVersion?: string;
  assignedUsers?: number;
  onClick?: () => void;
  className?: string;
}

export function NodeMonitorCard({ row, beat, bench, xrayVersion, assignedUsers, onClick, className }: NodeMonitorCardProps) {
  const live = liveStatus(row);
  const up = isNodeUp(live);
  const reporting = up && !!beat;

  const cpu = reporting && beat?.cpu != null ? Math.round(Number(beat.cpu)) : undefined;
  const ramTotal = Number(beat?.ramTotalBytes ?? 0);
  const ramUsed = Number(beat?.ramUsedBytes ?? 0);
  const diskTotal = Number(beat?.diskTotalBytes ?? 0);
  const diskUsed = Number(beat?.diskUsedBytes ?? 0);
  const ram = reporting ? (ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : (beat?.ram != null ? Math.round(Number(beat.ram)) : undefined)) : undefined;
  const disk = reporting ? (diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : (beat?.disk != null ? Math.round(Number(beat.disk)) : undefined)) : undefined;

  const services = beat?.services ?? {};
  const uptimeMs = Math.max(0, ...Object.values(services).map((s) => Math.max(0, Number(s?.uptime ?? 0)) * 1000), 0);
  const heartbeatAt = Math.max(Number(beat?.lastSeenAt ?? 0), Number(row.lastSeenAt ?? 0));
  const active = reporting ? (beat?.onlineUsers ?? []).filter(Boolean).length : 0;

  const quality = bench ? nodeQuality(bench) : null;
  const capacity = bench?.bench?.ok ? bench.bench.capacity : undefined;
  const version = (beat?.version || row.version || "").replace(/^v/i, "");

  // Status is expressed as a soft top hairline, not as a hard vertical bar
  // down the middle of the layout.
  const accent = live === "online" ? "var(--success)"
    : live === "maintenance" ? "var(--warning)"
    : live === "offline" ? "var(--destructive)" : "var(--muted-foreground)";

  const rtt = bench?.rtt?.ok ? bench.rtt.avgMs : undefined;
  const usagePct = assignedUsers && assignedUsers > 0 ? Math.min(100, Math.round((active / assignedUsers) * 100)) : 0;
  const countryLabel = countryName(row.country) || (row.country || "").toUpperCase();
  const regionLabel = (row.tag || "").trim() || countryLabel || "unknown region";

  return (
    <Card
      onClick={onClick}
      className={`relative min-w-0 gap-0 overflow-hidden rounded-2xl p-0 transition-all duration-200 ${onClick ? "cursor-pointer hover:border-primary/40 hover:shadow-[0_18px_45px_-28px_color-mix(in_oklab,var(--primary)_55%,transparent)]" : ""} ${className ?? ""}`}
    >
      <span
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{ background: `linear-gradient(90deg, transparent, color-mix(in oklab, ${accent} 70%, transparent) 18%, color-mix(in oklab, ${accent} 70%, transparent) 82%, transparent)` }}
        aria-hidden
      />
      <span
        className="pointer-events-none absolute -top-16 left-1/2 h-32 w-2/3 -translate-x-1/2 opacity-[0.09] blur-3xl"
        style={{ background: accent }}
        aria-hidden
      />

      {/* ---- context tiles -------------------------------------------------- */}
      <div className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          icon={Radio}
          title={<span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0"><CountryFlag code={row.country} /></span><span className="truncate">{regionLabel}</span></span>}
          caption={row.city ? `${countryLabel || regionLabel} · ${row.city}` : (countryLabel || regionLabel)}
        />
        <Tile
          icon={Package}
          title={version ? `agent v${version}` : "agent —"}
          caption={uptimeMs > 0 ? `Started ${fmtDur(uptimeMs)} ago` : xrayVersion ? `xray v${xrayVersion.replace(/^v/i, "")}` : "no uptime reported"}
        />
        <Tile
          icon={Timer}
          title={rtt != null ? `${rtt} ms` : bench?.rtt ? "n/a" : "—"}
          caption="Latency"
          tone={rtt == null ? "text-muted-foreground" : rtt < 80 ? "text-success" : rtt < 180 ? "text-foreground" : "text-warning"}
        />
        <Tile
          icon={Heart}
          title={quality ? `${quality.score} · ${quality.grade}` : "—"}
          caption="Health score"
          tone={quality ? (quality.score >= 80 ? "text-success" : quality.score >= 55 ? "text-foreground" : "text-warning") : "text-muted-foreground"}
        />
      </div>

      {/* ---- resource meters ------------------------------------------------ */}
      {/* Uptime is not repeated here — the agent tile above already shows
          "Started … ago". */}
      <div className="mx-4 mb-3 grid grid-cols-2 divide-border/50 rounded-xl border border-border/50 bg-muted/10 sm:grid-cols-3 sm:divide-x">
        <Meter label="CPU" value={cpu} icon={Cpu} sub={beat?.cores ? `${beat.cores} core${beat.cores > 1 ? "s" : ""}` : undefined} />
        <Meter label="RAM" value={ram} icon={Activity} sub={ramTotal > 0 ? `${formatBytes(ramUsed)} / ${formatBytes(ramTotal)}` : undefined} />
        <Meter label="Disk" value={disk} icon={HardDrive} sub={diskTotal > 0 ? `${formatBytes(diskUsed)} / ${formatBytes(diskTotal)}` : undefined} />
      </div>

      {/* ---- users + benchmark ---------------------------------------------- */}
      <div className="mx-4 mb-3 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-muted/15 px-3 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <Users className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="mono truncate text-[10px] font-medium">Users</span>
            </div>
            <div className="mt-1 font-display text-xl leading-none tabular-nums text-foreground">
              {assignedUsers != null ? `${active} / ${assignedUsers}` : active}
            </div>
            <div className="mono mt-1 truncate text-[10px] text-muted-foreground">Connected / assigned</div>
          </div>
          <div
            className="relative grid h-14 w-14 shrink-0 place-items-center rounded-full"
            style={{ background: `conic-gradient(var(--primary) ${usagePct * 3.6}deg, color-mix(in oklab, var(--muted) 70%, transparent) 0deg)` }}
          >
            <span className="grid h-11 w-11 place-items-center rounded-full bg-card text-center">
              <span className="mono text-[11px] font-semibold tabular-nums text-foreground">{usagePct}%</span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-border/50 bg-muted/15 px-3 py-3">
          <Gauge className="h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-medium text-muted-foreground">Benchmark</div>
            <div className={`truncate font-display text-base leading-tight ${capacity ? "text-foreground" : "text-muted-foreground"}`}>
              {capacity ? fmtMbps(capacity.usableMbps) : "Not benchmarked yet"}
            </div>
            {capacity && (
              <div className="mono mt-0.5 truncate text-[10px] text-muted-foreground">
                {capacity.monthlyTiB} TiB/mo
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ---- footer: heartbeat + node id ------------------------------------ */}
      <div className="mono flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 bg-muted/10 px-4 py-2 text-[10px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Activity className="h-3 w-3 text-success" />
          Last seen <span className={heartbeatAt ? "text-success" : ""}>{heartbeatAt ? fmtAgo(Date.now() - heartbeatAt) : "never"}</span>
        </span>
      </div>
    </Card>
  );
}
