import { ArrowDown, ArrowUp, MousePointerClick } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { formatBytes } from "@/lib/api";
import { SmoothBytes } from "@/components/smooth-value";

export type UsageBucket = {
  t: string;
  rxBytes: number; txBytes: number;
  xrayRxBytes?: number; xrayTxBytes?: number;
  sshRxBytes?: number;  sshTxBytes?: number;
  zivpnRxBytes?: number; zivpnTxBytes?: number;
  undirectedBytes?: number;
};

function startOfWeek(d: Date): Date {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const day = (x.getDay() + 6) % 7; // Monday = 0
  x.setDate(x.getDate() - day);
  return x;
}

export function sumUsageRange(data: UsageBucket[], from: number, to: number, allowRaw = false) {
  // Attributed VPN bytes only — unattributed NIC traffic (the node's own
  // machine traffic) is not user usage and must never show up on these cards.
  // NIC bytes live in their own `nic*` fields and are never read here.
  //
  // `allowRaw` marks a series that is attributed BY CONSTRUCTION (per account,
  // per node, or the fleet roll-up of those). Those rows always carry rx/tx and
  // may carry no per-protocol breakdown, so an attributed-only sum returned
  // 0 B for every window while real traffic existed.
  //
  // A bucket counts as "split" only when a split field is actually NON-ZERO.
  // Writers pre-seed every split key with 0, so a `!= null` test saw a split on
  // rows that carried none and silently dropped their bytes — that is why the
  // node page read 0 B in every window.
  let xrayRx = 0, xrayTx = 0, sshRx = 0, sshTx = 0, ziRx = 0, ziTx = 0, rawRx = 0, rawTx = 0, undirected = 0;
  for (const p of data) {
    const t = new Date(p.t).getTime();
    if (t < from || t >= to) continue;
    const sRx = (p.xrayRxBytes ?? 0) + (p.sshRxBytes ?? 0) + (p.zivpnRxBytes ?? 0);
    const sTx = (p.xrayTxBytes ?? 0) + (p.sshTxBytes ?? 0) + (p.zivpnTxBytes ?? 0);
    if (sRx + sTx > 0) {
      xrayRx += p.xrayRxBytes ?? 0; xrayTx += p.xrayTxBytes ?? 0;
      sshRx  += p.sshRxBytes  ?? 0; sshTx  += p.sshTxBytes  ?? 0;
      ziRx   += p.zivpnRxBytes ?? 0; ziTx  += p.zivpnTxBytes ?? 0;
    } else if ((Number(p.undirectedBytes) || 0) > 0) {
      undirected += Number(p.undirectedBytes) || 0;
    } else if (allowRaw) {
      rawRx += Number(p.rxBytes) || 0; rawTx += Number(p.txBytes) || 0;
    }
  }
  const dl = xrayTx + sshTx + ziTx + rawTx;   // user download = server tx
  const ul = xrayRx + sshRx + ziRx + rawRx;   // user upload   = server rx
  return {
    dl, ul,
    xray: xrayRx + xrayTx,
    ssh: sshRx + sshTx,
    zivpn: ziRx + ziTx,
    total: dl + ul + undirected,
    undirected,
    directionUnknown: undirected > 0,
  };
}



type Accent = "primary" | "emerald" | "sky" | "violet" | "amber" | "rose";

export function PeriodUsageGrid({
  yearly, hourly = [], title = "Usage by period", subtitle,
  showProtocolSplit = true,
  liveTotal = 0, liveDownload = 0, liveUpload = 0,
  fleetSince = 0,
  attributedSeries = false,
}: {
  yearly: UsageBucket[];
  hourly?: UsageBucket[];
  title?: string;
  subtitle?: string;
  showProtocolSplit?: boolean;
  liveTotal?: number;
  liveDownload?: number;
  liveUpload?: number;
  fleetSince?: number;
  /**
   * The series is already scoped (one account, one node, or the fleet
   * roll-up of those), so its plain rx/tx rows are attributed VPN traffic
   * even without a per-protocol split. Leave it off only for a series that
   * can contain unattributed NIC/machine bytes.
   */
  attributedSeries?: boolean;
}) {
  const now = Date.now();
  const [selectedKey, setSelectedKey] = useState("thisHour");

  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const startYesterday = new Date(startToday); startYesterday.setDate(startYesterday.getDate() - 1);
  const startThisWeek = startOfWeek(new Date());
  const startLastWeek = new Date(startThisWeek); startLastWeek.setDate(startLastWeek.getDate() - 7);
  const _n = new Date();
  const startThisMonth = new Date(_n.getFullYear(), _n.getMonth(), 1);
  const startLastMonth = new Date(_n.getFullYear(), _n.getMonth() - 1, 1);
  const startThisHour = new Date();
  startThisHour.setMinutes(0, 0, 0);

  // The rolling-hour card MUST read hour-granularity rows only. It used to fall
  // back to `yearly` (one row per day, stamped 00:00) whenever the page's range
  // was not "24h": right after midnight that day row lands inside the rolling
  // 60-minute window, so a whole day — or, for rolled-up all-time series, a
  // whole month — was reported as "Last hour". That is the hundreds-of-MB
  // "Last hour" reading. No hourly rows means the card reads 0 B.
  const hourlySrc = hourly;


  // Live node counters are CUMULATIVE (all-time NIC/Xray totals) and are a
  // second, independent accumulation of bytes the buckets already hold.
  // Reconciling the two with Math.max() is what made the dashboard's all-time
  // card read ~2x the sum of its own monthly cards, so no card is ever backed
  // by anything other than the bucket ledger.
  void liveTotal; void liveDownload; void liveUpload;
  const liveAvailable = false;
  // Historic windows are never gated on the node's creation date: the panel's
  // traffic ledger can predate the current node row (re-add / reinstall), and
  // gating blanked out real past usage.
  void fleetSince;
  const empty = { dl: 0, ul: 0, xray: 0, ssh: 0, zivpn: 0, total: 0, undirected: 0, directionUnknown: false };
  void empty;
  const sinceOk = (_start: number) => true;
  const raw = attributedSeries;
  const allTimeData = sumUsageRange(yearly, 0, now, raw);


  const periods = [
    { key: "thisHour", label: "This hour", sub: "Since :00", data: sumUsageRange(hourlySrc, startThisHour.getTime(), now, raw), accent: "primary" as Accent },
    { key: "hour",  label: "Last hour",  sub: "Previous clock hour", data: sumUsageRange(hourlySrc, startThisHour.getTime() - 3600_000, startThisHour.getTime(), raw), accent: "sky" as Accent },
    { key: "today", label: "Today",      sub: "Since 00:00", data: sumUsageRange(yearly, startToday.getTime(), now, raw), accent: "primary" as Accent },
    { key: "yest",  label: "Yesterday",  sub: "00:00 – 24:00", data: sumUsageRange(yearly, startYesterday.getTime(), startToday.getTime(), raw), accent: "violet" as Accent },
    { key: "tw",    label: "This week",  sub: "Since Monday", data: sumUsageRange(yearly, startThisWeek.getTime(), now, raw), accent: "emerald" as Accent },
    { key: "lw",    label: "Last week",  sub: "Mon–Sun", data: sinceOk(startLastWeek.getTime()) ? sumUsageRange(yearly, startLastWeek.getTime(), startThisWeek.getTime(), raw) : empty, accent: "amber" as Accent },
    { key: "tm",    label: "This month", sub: _n.toLocaleString([], { month: "long" }), data: sumUsageRange(yearly, startThisMonth.getTime(), now, raw), accent: "sky" as Accent },
    { key: "lm",    label: "Last month", sub: startLastMonth.toLocaleString([], { month: "long" }), data: sinceOk(startLastMonth.getTime()) ? sumUsageRange(yearly, startLastMonth.getTime(), startThisMonth.getTime(), raw) : empty, accent: "rose" as Accent },
    { key: "all",   label: "Total",      sub: "All-time", data: allTimeData, accent: "primary" as Accent },
  ];
  const selected = periods.find((period) => period.key === selectedKey) ?? periods[0];



  return (
    <Card className="relative overflow-hidden border-border/60 bg-card/70 p-5 backdrop-blur">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-primary/40" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{title}</h3>
          <div className="mt-0.5 text-[10px] text-muted-foreground">
            {subtitle ?? "↓ Download · ↑ Upload"}
            {liveAvailable ? <span className="ml-2 text-primary">· live counters ready</span> : null}
          </div>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px] tabular-nums text-muted-foreground" aria-live="polite">
          <MousePointerClick className="h-3.5 w-3.5 text-primary" />
          <span className="font-medium text-foreground">{selected.label}</span>
          <span>↓ {formatBytes(selected.data.dl)} · ↑ {formatBytes(selected.data.ul)}</span>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {periods.map((p) => (
          <PeriodCard key={p.key} label={p.label} sub={p.sub} accent={p.accent}
            total={p.data.total} download={p.data.dl} upload={p.data.ul}
            ssh={p.data.ssh} xray={p.data.xray} showProtocolSplit={showProtocolSplit}
            directionUnknown={p.data.directionUnknown} selected={p.key === selectedKey}
            onSelect={() => setSelectedKey(p.key)} />

        ))}
      </div>
    </Card>
  );
}

const ACCENT: Record<Accent, { text: string; ring: string; glow: string; dot: string }> = {
  primary: { text: "text-foreground",   ring: "ring-border/60", glow: "bg-primary/[0.06]",     dot: "bg-primary" },
  emerald: { text: "text-foreground",   ring: "ring-border/60", glow: "bg-success/[0.06]",     dot: "bg-success" },
  sky:     { text: "text-foreground",   ring: "ring-border/60", glow: "bg-primary/[0.06]",     dot: "bg-primary" },
  violet:  { text: "text-foreground",   ring: "ring-border/60", glow: "bg-primary/[0.06]",     dot: "bg-primary" },
  amber:   { text: "text-foreground",   ring: "ring-border/60", glow: "bg-warning/[0.06]",     dot: "bg-warning" },
  rose:    { text: "text-foreground",   ring: "ring-border/60", glow: "bg-destructive/[0.06]", dot: "bg-destructive" },
};

export function PeriodCard({
  label, sub, total, download, upload, ssh, xray, accent, showProtocolSplit = true, directionUnknown = false,
  selected = false, onSelect,
}: {
  label: string; sub: string; total: number;
  download: number; upload: number; ssh: number; xray: number;
  accent: Accent;
  showProtocolSplit?: boolean;
  directionUnknown?: boolean;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const a = ACCENT[accent];
  const protoSum = ssh + xray;
  const sshPct  = protoSum > 0 ? (ssh  / protoSum) * 100 : 0;
  const xrayPct = protoSum > 0 ? Math.max(0, 100 - sshPct) : 0;
  const empty = total === 0;


  return (
    <button
      type="button"
      className={`stat-tile group flex w-full flex-col p-4 text-left ${selected ? "ring-1 ring-primary/60" : ""}`}
      onClick={onSelect}
      aria-pressed={selected}
      title={`Show ${label} usage details`}
    >
      {/* ambient highlight — barely-there, never a neon bloom */}
      <div className={`pointer-events-none absolute -right-16 -top-16 h-32 w-32 rounded-full opacity-40 ${a.glow} blur-3xl`} />

      {/* header */}
      <div className="relative flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${a.dot}`} />
          <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        </div>
        <span className="shrink-0 text-[10px] text-muted-foreground/60">{sub}</span>
      </div>

      {/* total */}
      <div className={`relative mt-3 font-display text-[1.7rem] font-semibold tabular-nums leading-none ${empty ? "text-muted-foreground/50" : a.text}`}>
        <SmoothBytes value={total} />
      </div>

      {/* dl / ul */}
      {directionUnknown ? (
        <div className="relative mt-3 rounded-lg border border-warning/25 bg-warning/[0.06] px-2.5 py-2 text-[10px] text-muted-foreground">
          Total only — direction not available for this node.
        </div>
      ) : (
        <div className="relative mt-3 grid grid-cols-2 gap-2">
          <div className="min-w-0 rounded-lg border border-primary/20 bg-primary/[0.04] px-2.5 py-1.5 transition-colors hover:bg-primary/[0.08]">
            <div className="flex items-center gap-1 text-primary/80">
              <ArrowDown className="h-3 w-3 shrink-0" />
              <span className="truncate text-[10px] font-medium">Download</span>
            </div>
            <div className="mono mt-0.5 truncate whitespace-nowrap text-[11px] font-semibold tabular-nums text-primary"><SmoothBytes value={download} /></div>
          </div>
          <div className="min-w-0 rounded-lg border border-destructive/20 bg-destructive/[0.04] px-2.5 py-1.5 transition-colors hover:bg-destructive/[0.08]">
            <div className="flex items-center gap-1 text-destructive/80">
              <ArrowUp className="h-3 w-3 shrink-0" />
              <span className="truncate text-[10px] font-medium">Upload</span>
            </div>
            <div className="mono mt-0.5 truncate whitespace-nowrap text-[11px] font-semibold tabular-nums text-destructive"><SmoothBytes value={upload} /></div>
          </div>
        </div>
      )}

      {/* protocol split — hidden when we have no per-protocol data (avoids
          a row of meaningless "SSH 0 B · Xray 0 B"). Total already covers
          the combined traffic. */}
      {showProtocolSplit && protoSum > 0 && (
        <div className="relative mt-3">
          <div className="flex h-1 w-full overflow-hidden rounded-full bg-muted/30">
            <div className="h-full bg-success/80" style={{ width: `${sshPct}%` }} />
            <div className="h-full bg-primary/80" style={{ width: `${xrayPct}%` }} />
          </div>
          <div className="mono mt-1.5 flex flex-wrap items-center justify-between gap-x-2 text-xs tabular-nums text-muted-foreground">
            <span className="flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-success" /> SSH <SmoothBytes value={ssh} /></span>
            <span className="flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-primary" /> Xray <SmoothBytes value={xray} /></span>
          </div>
        </div>
      )}
      {showProtocolSplit && protoSum === 0 && total > 0 && (
        <div className="mono relative mt-3 flex items-center justify-between text-xs tabular-nums text-muted-foreground">
          <span className="flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-primary/70" /> Combined</span>
          <span><SmoothBytes value={total} /></span>
        </div>
      )}

    </button>
  );
}
