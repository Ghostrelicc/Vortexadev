import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { clockHourPair } from "@/lib/hour-periods";
import {
  Server,
  Users,
  Wifi,
  RefreshCw,
  X,
  ArrowUpRight,
  ArrowUp,
  ArrowDown,
  Activity,
  Cpu,
  MemoryStick,
  HardDrive,
  ShieldCheck,
  AlertTriangle,
  UserCheck,
  CalendarClock,
  CalendarX,
  Ban,
  Layers,
  CreditCard,
  Plus,
  Settings2,
  Clock3,
  TrendingUp,
  TrendingDown,
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  RotateCcw,
  Radio,
} from "lucide-react";
import { StatusLabel } from "@/components/ui/badge";
import { ProtocolBadge, protocolColor } from "@/components/ui/protocol-badge";
import { sumUsageRange, type UsageBucket } from "@/components/period-usage-grid";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useState, useMemo, useEffect, type ReactNode } from "react";

import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  type TooltipProps,
  PieChart,
  Pie,
  Cell,
} from "recharts";

import { cn } from "@/lib/utils";
import { api, formatDuration, formatBytes, formatMoney, type PurchasedAccount } from "@/lib/api";
import { listNodes, liveStatus, isNodeUp } from "@/lib/nodes-store";
import { usePresence, onlineSessionsForUser, accountIdsOf } from "@/lib/user-presence-store";
import { ProtoUsageCard } from "@/components/proto-usage-card";
import {
  useNodeUserTotals,
  useArchivedUsage,
  accountUsedBytes,
  masterNodeId,
  fleetUsedBytes,
  protoGroupOf,
  protocolUsage,
} from "@/lib/node-user-usage-store";
import { subscribeWSFeed, isWSConnected, onWSStatusChange } from "@/lib/ws-feed";
import { getPushStatus } from "@/lib/node-push-status-store";

import { toast } from "@/lib/toast";
import { useNodeAlerts, clearNodeAlert } from "@/lib/node-alerts-store";
import { SmoothBytes, SmoothNumber } from "@/components/smooth-value";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { useLocalUptime } from "@/lib/local-uptime";
import { ExportMenu } from "@/components/export-menu";
import { DASHBOARD_WIDGETS, useDashboardLayout, type DashboardWidgetId } from "@/lib/dashboard-layout";
import { TIMEZONES, useTimezone } from "@/lib/timezone";
import { useOfflineSnapshot } from "@/lib/offline-snapshot";
import { useOnlineStatus } from "@/hooks/use-install-prompt";
import { useRuleIncidents } from "@/lib/alert-rules";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

// ---- Alert thresholds --------------------------------------------------------
const THRESHOLDS = {
  cpu: { warn: 75, crit: 90 },
  mem: { warn: 80, crit: 90 },
  disk: { warn: 80, crit: 90 },
} as const;

type Severity = "healthy" | "warning" | "critical";
function severityFor(percent: number, kind: keyof typeof THRESHOLDS): Severity {
  const t = THRESHOLDS[kind];
  if (percent >= t.crit) return "critical";
  if (percent >= t.warn) return "warning";
  return "healthy";
}
function vitalsTone(sev: Severity) {
  return sev === "critical"
    ? "text-destructive"
    : sev === "warning"
      ? "text-warning"
      : "text-muted-foreground";
}
function vitalsWord(sev: Severity) {
  return sev === "critical" ? "Critical" : sev === "warning" ? "Elevated" : "Nominal";
}

type Bucket = UsageBucket;

export const Route = createFileRoute("/_authed/")({
  head: () => ({ meta: [
{ title: "Dashboard — ReignovaX VPN" },
{ name: "description", content: "Monitor fleet health, accounts and traffic in ReignovaX VPN." },
{ property: "og:title", content: "Dashboard — ReignovaX VPN" },
{ property: "og:description", content: "Monitor fleet health, accounts and traffic in ReignovaX VPN." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: DashboardPage,
});

function fmtBpsShort(bps: number) {
  if (!bps || bps < 1) return "0 bps";
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

type TrafficRange = "24h" | "7d" | "30d" | "365d" | "all";

const RANGE_LABELS: Record<TrafficRange, string> = {
  "24h": "Hourly (24h)",
  "7d": "Daily (7d)",
  "30d": "Monthly (30d)",
  "365d": "Yearly",
  all: "All time",
};

const RANGE_QUERY: Record<TrafficRange, string> = {
  "24h": "24h",
  "7d": "7d",
  "30d": "30d",
  "365d": "365d",
  all: "365d",
};

function keepLargest<T>(list: { a: T; score: number }[], a: T, score: number, limit: number) {
  if (!Number.isFinite(score) || (list.length === limit && list[limit - 1].score >= score)) return;
  let i = list.length;
  while (i > 0 && list[i - 1].score < score) i--;
  list.splice(i, 0, { a, score });
  if (list.length > limit) list.pop();
}

function DashboardPage() {
  const [range, setRange] = useState<TrafficRange>("24h");
  const [refreshing, setRefreshing] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const layoutState = useDashboardLayout();
  const tz = useTimezone();
  const online = useOnlineStatus();
  const offlineSnap = useOfflineSnapshot<{
    at: number;
    active: number;
    expiring: number;
    nodesOnline: number;
    nodesTotal: number;
    sessions: number;
    pending: number;
    upload: number;
    download: number;
    revenueMonth: number;
  }>("dashboard");

  // Live panel-server vitals: CPU, RAM and disk are re-sampled every 5 s
  // (only while this tab is visible), so the card follows the real machine.
  const { data: s } = useQuery({
    queryKey: ["status"],
    queryFn: () => api.system.status(),
    staleTime: 0,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
    placeholderData: (prev) => prev,
  });

  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    staleTime: 300_000,
    placeholderData: (prev) => prev,
  });

  const { data: traffic } = useQuery({
    queryKey: ["traffic", RANGE_QUERY[range]],
    queryFn: () => api.system.traffic(RANGE_QUERY[range]),
    staleTime: 300_000,
  });

  const { data: hourlyTraffic, isError: hourlyFailed } = useQuery({
    queryKey: ["traffic", "24h"],
    queryFn: () => api.system.traffic("24h"),
    staleTime: 60_000,
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });

  const { data: yearly, isError: yearlyFailed } = useQuery({
    queryKey: ["traffic", "365d"],
    queryFn: () => api.system.traffic("365d"),
    staleTime: 300_000,
    placeholderData: (prev) => prev,
  });

  // Previous-period comparison needs older buckets than the visible window.
  const { data: trafficPrev } = useQuery({
    queryKey: ["traffic", "30d"],
    queryFn: () => api.system.traffic("30d"),
    enabled: range === "7d",
    staleTime: 300_000,
  });

  const { data: live } = useQuery({
    queryKey: ["connections"],
    queryFn: () => api.connections.list(),
    staleTime: 300_000,
    placeholderData: (prev) => prev,
  });

  const { data: pendingPayments, isError: pendingFailed } = useQuery({
    queryKey: ["payments", "pending-summary"],
    queryFn: () => api.payments.pendingSummary(),
    staleTime: 12_000,
  });
  const latestTopup = useQuery({
    queryKey: ["wallet-requests", "latest-topup"],
    queryFn: () => api.wallet.latestTopup(),
    staleTime: 60_000,
  });
  const purchases = useQuery({
    queryKey: ["purchased-accounts", 0, false],
    queryFn: () => api.purchases.list(0, false),
    staleTime: 60_000,
  });
  const { data: alertFeed } = useQuery({
    queryKey: ["alerts"],
    queryFn: () => api.alerts.list(),
    staleTime: 60_000,
  });

  const qcLive = useQueryClient();
  useEffect(() => {
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      last = Date.now();
      qcLive.invalidateQueries({ queryKey: ["status"] });
      qcLive.invalidateQueries({ queryKey: ["connections"] });

    };
    const unsub = subscribeWSFeed(() => {
      if (document.hidden) return;
      const since = Date.now() - last;
      if (since >= 5000) {
        if (timer) clearTimeout(timer);
        timer = null;
        refresh();
        return;
      }
      if (!timer)
        timer = setTimeout(() => {
          timer = null;
          refresh();
        }, 5000 - since);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [qcLive]);

  const presence = usePresence();
  const navigate = useNavigate();

  const [fleetTick, setFleetTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setFleetTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);
  const nodes = useMemo(() => (typeof window !== "undefined" ? listNodes() : []), [fleetTick]);

  const onlineSessions = useMemo(() => {
    if (typeof window === "undefined") return 0;
    if (nodes.length === 0) return 0;
    const onlineIds = new Set(nodes.filter((n) => isNodeUp(liveStatus(n))).map((n) => n.id));
    const known = new Set<string>();
    for (const a of accounts ?? []) {
      if (a.username) known.add(String(a.username));
      const login = (a as { loginUsername?: string }).loginUsername;
      if (login) known.add(String(login));
    }
    const users = new Set<string>();
    for (const row of Object.values(presence)) {
      if (!row.onlineNodeId) continue;
      if (!onlineIds.has(row.onlineNodeId)) continue;
      if (known.size > 0 && !known.has(row.user)) continue;
      if (known.size === 0) continue;
      users.add(row.user);
    }
    return users.size;
  }, [presence, accounts, nodes]);

  const nodeTotals = useNodeUserTotals();
  const archivedUsage = useArchivedUsage();
  const totalUsage = useMemo(
    () => fleetUsedBytes(accounts, nodeTotals, archivedUsage),
    [accounts, nodeTotals, archivedUsage],
  );

  const canonicalTotal = totalUsage;
  const canonicalBuckets = (yearly ?? []) as Bucket[];

  const fleetChartPoints = useMemo<Bucket[]>(() => {
    const HOUR = 3_600_000;
    const DAY = 86_400_000;
    const monthly = range === "all";
    const win =
      range === "24h" ? DAY : range === "7d" ? 7 * DAY : range === "30d" ? 30 * DAY : 365 * DAY;
    const step = range === "24h" ? HOUR : DAY;
    const now = Date.now();
    const rangeRows = (traffic ?? []) as Bucket[];
    const yearRows = (yearly ?? []) as Bucket[];
    // Never substitute the 365-day series while a shorter range is still
    // loading: 12 monthly points were then bucketed as hours and painted a
    // fake one-hour spike on the 24 h chart before the real answer arrived.
    const src = range === "all" ? yearRows : rangeRows;
    const oldest = src.reduce(
      (min, p) => Math.min(min, new Date(p.t).getTime()),
      Number.POSITIVE_INFINITY,
    );
    const from = monthly ? (Number.isFinite(oldest) ? oldest : now - 30 * DAY) : now - win;
    const rows = src.filter((p) => new Date(p.t).getTime() >= from);

    const monthKey = (t: number) => {
      const d = new Date(t);
      return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    };

    const byBucket = new Map<number, Bucket>();
    for (const p of rows) {
      const t = new Date(p.t).getTime();
      const key = monthly
        ? monthKey(t)
        : step === HOUR
          ? Math.floor(t / HOUR) * HOUR
          : new Date(new Date(t).setHours(0, 0, 0, 0)).getTime();
      const cur = byBucket.get(key) ?? { t: new Date(key).toISOString(), rxBytes: 0, txBytes: 0 };
      cur.rxBytes += p.rxBytes;
      cur.txBytes += p.txBytes;
      cur.xrayRxBytes = (cur.xrayRxBytes ?? 0) + (p.xrayRxBytes ?? 0);
      cur.xrayTxBytes = (cur.xrayTxBytes ?? 0) + (p.xrayTxBytes ?? 0);
      cur.sshRxBytes = (cur.sshRxBytes ?? 0) + (p.sshRxBytes ?? 0);
      cur.sshTxBytes = (cur.sshTxBytes ?? 0) + (p.sshTxBytes ?? 0);
      cur.zivpnRxBytes = (cur.zivpnRxBytes ?? 0) + (p.zivpnRxBytes ?? 0);
      cur.zivpnTxBytes = (cur.zivpnTxBytes ?? 0) + (p.zivpnTxBytes ?? 0);
      byBucket.set(key, cur);
    }
    const out: Bucket[] = [];
    if (monthly) {
      const cursor = new Date(monthKey(from));
      const end = monthKey(now);
      while (cursor.getTime() <= end) {
        const key = cursor.getTime();
        out.push(byBucket.get(key) ?? { t: new Date(key).toISOString(), rxBytes: 0, txBytes: 0 });
        cursor.setMonth(cursor.getMonth() + 1);
      }
    } else {
      const endKey =
        step === HOUR
          ? Math.floor(now / HOUR) * HOUR
          : new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
      const startKey = endKey - Math.floor(win / step) * step + step;
      for (let t = startKey; t <= endKey; t += step) {
        out.push(byBucket.get(t) ?? { t: new Date(t).toISOString(), rxBytes: 0, txBytes: 0 });
      }
    }
    return out;
  }, [traffic, yearly, range]);

  const points: Bucket[] = fleetChartPoints;
  const periodRx = points.reduce((sum, p) => sum + p.rxBytes, 0);
  const periodTx = points.reduce((sum, p) => sum + p.txBytes, 0);
  const sshTotal = points.reduce((s, p) => s + (p.sshRxBytes ?? 0) + (p.sshTxBytes ?? 0), 0);
  const xrayReported = points.reduce((s, p) => s + (p.xrayRxBytes ?? 0) + (p.xrayTxBytes ?? 0), 0);
  const xrayTotal = xrayReported;

  const fleetProtoUsage = useMemo(() => {
    const measured = protocolUsage(nodeTotals, accounts ?? [], undefined, archivedUsage);
    if (measured.xray + measured.ssh + measured.zivpn > 0) return measured;
    const out = { xray: 0, ssh: 0, zivpn: 0 };
    const master = masterNodeId();
    for (const a of accounts ?? [])
      out[protoGroupOf(a.protocol)] += Math.max(0, accountUsedBytes(a, nodeTotals, master));
    return out;
  }, [accounts, nodeTotals, archivedUsage]);

  const now = Date.now();
  const clockMinute = Math.floor(now / 60000);
  const DAY = 86400_000;
  const bucketsIn = (data: Bucket[] | undefined, from: number, to: number) =>
    (data ?? [])
      .filter((p) => {
        const t = new Date(p.t).getTime();
        return t >= from && t < to;
      })
      .reduce((s, p) => s + p.rxBytes + p.txBytes, 0);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startYesterday = new Date(startOfToday);
  startYesterday.setDate(startYesterday.getDate() - 1);
  const todayFrom = startOfToday.getTime();
  const yStart = startYesterday.getTime();
  const fleetBuckets = canonicalBuckets;

  const hourlyBucketsSrc = useMemo<Bucket[]>(
    () => (hourlyTraffic ?? []) as Bucket[],
    [hourlyTraffic],
  );

  const todayTotal = bucketsIn(fleetBuckets, todayFrom, now);
  const yesterdayTotal = bucketsIn(fleetBuckets, yStart, todayFrom);
  const dayDelta = todayTotal - yesterdayTotal;
  const dayDeltaPct = yesterdayTotal > 0 ? (dayDelta / yesterdayTotal) * 100 : 0;

  // --- User / account lifecycle metrics ---
  const userStats = useMemo(() => {
    const accs = accounts ?? [];
    const total = accs.length;
    const active = accs.filter((a) => (a.status === "active" || a.status === "trial") && (!a.expiresAt || !(Date.parse(a.expiresAt) <= now))).length;
    // The server locks an expired account with status "suspended"; it is
    // still an expired account, not one an admin suspended.
    const isPastExpiry = (a: (typeof accs)[number]) =>
      !!a.expiresAt && new Date(a.expiresAt).getTime() <= now;
    const isExpired = (a: (typeof accs)[number]) =>
      a.status === "expired" || isPastExpiry(a);
    const expired = accs.filter(isExpired).length;
    const suspended = accs.filter(
      (a) => (a.status === "suspended" || a.status === "locked") && !isExpired(a),
    ).length;
    const SEVEN_DAYS = 7 * DAY;
    const expiringSoon = accs.filter((a) => {
      if (!a.expiresAt || a.status !== "active") return false;
      const exp = new Date(a.expiresAt).getTime();
      return exp > now && exp - now <= SEVEN_DAYS;
    }).length;
    const newSignups = accs.filter((a) => {
      if (!a.createdAt) return false;
      return new Date(a.createdAt).getTime() >= todayFrom;
    }).length;

    return { total, active, suspended, expired, expiringSoon, newSignups };
  }, [accounts, clockMinute, todayFrom]);

  // --- Fleet / node health metrics ---
  // Computed on every render: `liveStatus` reads the live beat feed, which
  // changes independently of the stored `nodes` array. Memoising on [nodes]
  // froze the KPI at its first paint (0/5) while the table below already
  // showed four nodes online.
  const fleetStats = (() => {
    const total = nodes.length;
    const online = nodes.filter((n) => isNodeUp(liveStatus(n))).length;
    return { total, online, offline: total - online };
  })();

  const maxBytes = Math.max(
    1,
    ...points.map((p) =>
      Math.max(
        p.rxBytes,
        p.txBytes,
        (p.xrayRxBytes ?? 0) + (p.xrayTxBytes ?? 0),
        (p.sshRxBytes ?? 0) + (p.sshTxBytes ?? 0),
      ),
    ),
  );
  const unit =
    maxBytes >= 1024 ** 3
      ? { label: "GB", div: 1024 ** 3 }
      : maxBytes >= 1024 ** 2
        ? { label: "MB", div: 1024 ** 2 }
        : maxBytes >= 1024
          ? { label: "KB", div: 1024 }
          : { label: "B", div: 1 };
  const toU = (n: number) => +(n / unit.div).toFixed(2);

  const axisLabel = (iso: string) => {
    if (range === "24h") return tz.format(iso, { hour: "2-digit", minute: "2-digit" });
    if (range === "7d") return tz.format(iso, { weekday: "short" });
    if (range === "30d") return tz.format(iso, { month: "short", day: "numeric" });
    if (range === "365d") return tz.format(iso, { month: "short", day: "numeric" });
    return tz.format(iso, { month: "short", year: "2-digit" });
  };

  const chartData = points.map((p) => ({
    time: axisLabel(p.t),
    rx: toU(p.rxBytes),
    tx: toU(p.txBytes),
    xray: toU((p.xrayRxBytes ?? 0) + (p.xrayTxBytes ?? 0)),
    ssh: toU((p.sshRxBytes ?? 0) + (p.sshTxBytes ?? 0)),
  }));
  const hasProtoHistory = chartData.some((d) => d.xray > 0 || d.ssh > 0);

  // --- Live sessions, grouped per account, hottest first ---
  const groupedLive = useMemo(() => {
    const grouped = new Map<
      string,
      {
        id: string;
        username: string;
        protocol: string;
        rx: number;
        tx: number;
        ips: number;
        upBps: number;
        downBps: number;
        country?: string;
      }
    >();
    for (const c of live ?? []) {
      const key = String(c.accountId ?? `${c.protocol}:${c.username}`);
      const g = grouped.get(key);
      if (g) {
        g.rx += c.rxBytes || 0;
        g.tx += c.txBytes || 0;
        g.ips += 1;
        g.upBps += c.upBps || 0;
        g.downBps += c.downBps || 0;
        if (!g.country && c.country) g.country = c.country;
      } else {
        grouped.set(key, {
          id: key,
          username: c.username,
          protocol: c.protocol,
          rx: c.rxBytes || 0,
          tx: c.txBytes || 0,
          ips: 1,
          upBps: c.upBps || 0,
          downBps: c.downBps || 0,
          country: c.country,
        });
      }
    }
    return Array.from(grouped.values()).sort(
      (a, b) => b.upBps + b.downBps - (a.upBps + a.downBps) || b.rx + b.tx - (a.rx + a.tx),
    );
  }, [live]);
  const liveUserCount = groupedLive.length;

  const nodeAlerts = useNodeAlerts();
  const cpuSev = severityFor(s?.cpuPercent ?? 0, "cpu");
  const memSev = severityFor(s?.memoryPercent ?? 0, "mem");
  const diskSev = severityFor(s?.diskPercent ?? 0, "disk");
  const downServices = (s?.services ?? []).filter((x) => !x.running);
  const alerts: Array<{
    id: string;
    severity: "warning" | "critical";
    label: string;
    detail: string;
    dismiss?: () => void;
  }> = [];

  if (cpuSev !== "healthy")
    alerts.push({
      id: "cpu",
      severity: cpuSev,
      label: "CPU Load Threshold",
      detail: `${(s?.cpuPercent ?? 0).toFixed(1)}% — limit ${THRESHOLDS.cpu[cpuSev === "critical" ? "crit" : "warn"]}%`,
    });
  if (memSev !== "healthy")
    alerts.push({
      id: "mem",
      severity: memSev,
      label: "Memory Saturation",
      detail: `${(s?.memoryPercent ?? 0).toFixed(1)}% — ${s?.memoryUsedMb ?? 0} / ${s?.memoryTotalMb ?? 0} MB`,
    });
  if (diskSev !== "healthy")
    alerts.push({
      id: "disk",
      severity: diskSev,
      label: "Primary Storage",
      detail: `${(s?.diskPercent ?? 0).toFixed(1)}% — ${s?.diskUsedGb ?? 0} / ${s?.diskTotalGb ?? 0} GB`,
    });
  for (const svc of downServices)
    alerts.push({
      id: `svc:${svc.name}`,
      severity: "critical",
      label: `Service offline: ${svc.name}`,
      detail: "Systemd reports unit stopped or failed",
    });
  for (const a of nodeAlerts) {
    if (a.id.startsWith("push:") && getPushStatus(a.nodeId)?.ok === true) continue;
    alerts.push({
      id: a.id,
      severity: a.severity,
      label: a.label,
      detail: a.detail,
      dismiss: () => clearNodeAlert(a.id),
    });
  }

  const worstSeverity: "warning" | "critical" | null = alerts.some((a) => a.severity === "critical")
    ? "critical"
    : alerts.length > 0
      ? "warning"
      : null;

  const qc = useQueryClient();
  const refreshDashboard = async () => {
    setRefreshing(true);
    try {
      await qc.refetchQueries(
        { type: "active", predicate: ({ queryKey }) =>
          ["status", "accounts", "traffic", "connections", "payments", "alerts"].includes(String(queryKey[0])),
        },
        { throwOnError: true },
      );
    } catch {
      toast.error("Some dashboard data could not be refreshed");
    } finally {
      setRefreshing(false);
    }
  };

  // Until the first real answer arrives, show "loading" rather than 0 B — a
  // row of zeros reads as "no traffic", not "still fetching".
  // A failed request is an answer too: stop the skeleton instead of pulsing
  // forever (it then reads what the other series and lifetime totals know).
  const usageLoading =
    (yearly === undefined && !yearlyFailed) || (hourlyTraffic === undefined && !hourlyFailed);
  const usagePeriods = (() => {
    const yr = (yearly ?? []) as Bucket[];
    const hr = hourlyBucketsSrc;
    const d = new Date();
    const week = new Date(todayFrom); week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
    const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const year = new Date(d.getFullYear(), 0, 1).getTime();
    const pick = (src: Bucket[], from: number, to = now + 1) => sumUsageRange(src, from, to, true);
    const allDl = yr.reduce((x, p) => x + (p.txBytes || 0), 0);
    const allUl = yr.reduce((x, p) => x + (p.rxBytes || 0), 0);
    const { thisHour: cur, lastHour: prev } = clockHourPair(hr, now);
    return [
      { label: "This hour", ...cur },
      { label: "Last hour", ...prev },
      { label: "Today", ...pick(hr.length ? hr : yr, todayFrom) },
      { label: "Yesterday", ...pick(yr, yStart, todayFrom) },
      { label: "This week", ...pick(yr, week.getTime()) },
      { label: "This month", ...pick(yr, month) },
      { label: "This year", ...pick(yr, year) },
      { label: "All time", total: Math.max(canonicalTotal, allDl + allUl), dl: allDl, ul: allUl, hero: true },
    ] as Array<{ label: string; total: number; dl: number; ul: number; hero?: boolean }>;
  })();

  const recentTopups = latestTopup.data ? [latestTopup.data] : [];
  const recentIncidents = useMemo(() => [...(alertFeed ?? [])]
    .sort((a, b) => +new Date(b.ts) - +new Date(a.ts)).slice(0, 6), [alertFeed]);

  const { recentAccounts, expiringList, nearQuota, protocolCounts } = useMemo(() => {
    type Row = NonNullable<typeof accounts>[number];
    const recent: { a: Row; score: number }[] = [];
    const expiring: { a: Row; score: number }[] = [];
    const quota: { a: Row; score: number }[] = [];
    const protocolCounts = new Map<string, number>();
    for (const a of accounts ?? []) {
      const proto = a.protocol || "vless";
      protocolCounts.set(proto, (protocolCounts.get(proto) ?? 0) + 1);
      if (a.createdAt) keepLargest(recent, a, Date.parse(a.createdAt), 6);
      if (a.status === "active" && a.expiresAt) {
        const left = Date.parse(a.expiresAt) - now;
        if (left > 0 && left < 7 * DAY) keepLargest(expiring, a, -left, 6);
      }
      if (a.quotaGb > 0) {
        const pct = Math.min(100, a.usedBytes / (a.quotaGb * 1024 ** 3) * 100);
        if (pct >= 70) keepLargest(quota, a, pct, 6);
      }
    }
    return {
      protocolCounts,
      recentAccounts: recent.map(x => x.a),
      expiringList: expiring.map(x => ({ a: x.a, left: -x.score })),
      nearQuota: quota.map(x => ({ a: x.a, pct: x.score })),
    };
  }, [accounts, clockMinute]);

  const protoAccountMix = [
    ["vless", "VLESS"], ["vmess", "VMess"],
    ["trojan", "Trojan"], ["ssh", "SSH"],
    ["zivpn", "ZiVPN"], ["wireguard", "WireGuard"],
    ["amneziawg", "AmneziaWG"], ["mtproto", "Telegram Proxy"],
  ].map(([key, label]) => ({ key, label, color: protocolColor(key), count: protocolCounts.get(key) ?? 0 }))
    .filter(p => p.count > 0).sort((a,b) => b.count - a.count);
  const protoTotal = fleetProtoUsage.xray + fleetProtoUsage.ssh + fleetProtoUsage.zivpn;
  const protoRows = useMemo(() => [
    { key: "xray", short: "XR", label: "Xray", color: "var(--color-primary)", protos: ["vless", "vmess", "trojan"] },
    { key: "ssh", short: "SSH", label: "SSH", color: "var(--color-info)", protos: ["ssh"] },
    ...(fleetProtoUsage.zivpn > 0 ? [{ key: "zivpn", short: "ZI", label: "ZiVPN", color: "var(--color-warning)", protos: ["zivpn"] }] : []),
  ].map((r) => {
    const bytes = fleetProtoUsage[r.key as "xray" | "ssh" | "zivpn"];
    const accs = (accounts ?? []).filter((a) => r.protos.includes(String(a.protocol ?? "vless")));
    return {
      ...r, bytes, pct: protoTotal > 0 ? (bytes / protoTotal) * 100 : 0,
      accounts: accs.length,
      // Presence is keyed per node/service, never by account id — the old
      // `presence[a.id]` lookup always read 0 and painted "0 online" beside a
      // live protocol. Reuse the same predicate the account rows use.
      online: accs.filter((a) =>
        onlineSessionsForUser(
          presence,
          a.username,
          (a as { loginUsername?: string }).loginUsername,
          protoGroupOf(a.protocol),
          accountIdsOf(a),
        ).length > 0,
      ).length,
    };
  }), [accounts, fleetProtoUsage, presence]);
  const protoSlices = protoRows.filter((p) => p.bytes > 0);

  const days = useMemo(() => Array.from({ length: 32 }, (_, i) => {
    const date = new Date(todayFrom);
    date.setDate(date.getDate() - 30 + i);
    return date.getTime();
  }), [todayFrom]);
  const revenue = useQuery({
    queryKey: ["payments", "daily", todayFrom],
    queryFn: () => api.payments.daily(days),
    staleTime: 60_000, refetchInterval: 120_000,
  });
  const { revenueMonth, approvedMonth, revenueToday, revenueSeries } = useMemo(() => {
    const first = new Date(todayFrom);
    first.setDate(1);
    let revenueMonth = 0;
    let approvedMonth = 0;
    const series = days.slice(0, -1).map((t, i) => {
      const row = revenue.data?.[i];
      if (t >= first.getTime()) {
        revenueMonth += row?.cents ?? 0;
        approvedMonth += row?.orders ?? 0;
      }
      return { d: new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }), v: row?.cents ?? 0 };
    });
    return { revenueMonth, approvedMonth, revenueToday: series.at(-1)?.v ?? 0, revenueSeries: series.slice(-30) };
  }, [revenue.data, todayFrom, days]);

  const topConsumers = useMemo(() => {
    const list: { a: NonNullable<typeof accounts>[number]; score: number }[] = [];
    const master = masterNodeId();
    for (const a of accounts ?? []) {
      const used = accountUsedBytes(a, nodeTotals, master);
      if (used > 0) keepLargest(list, a, used, 10);
    }
    return list.map(({a, score}) => ({
      id: a.id, username: a.username, protocol: a.protocol, used: score, pct: score / list[0].score * 100,
    }));
  }, [accounts, nodeTotals]);

  const localUptime = useLocalUptime(s?.uptimeSeconds ?? null);
  const pendingCount = pendingPayments?.count ?? 0;
  const downNow = (live ?? []).reduce((sum, c) => sum + (c.downBps || 0), 0);
  const upNow = (live ?? []).reduce((sum, c) => sum + (c.upBps || 0), 0);

  // ---- Period deltas, forecasts and export --------------------------------
  const periodBytes = periodRx + periodTx;
  const trafficDelta: { pct: number; label: string } | null = (() => {
    if (range === "24h") {
      if (yesterdayTotal <= 0) return null;
      return { pct: dayDeltaPct, label: "vs yesterday" };
    }
    if (range === "7d") {
      const prev = bucketsIn(trafficPrev as Bucket[] | undefined, now - 14 * DAY, now - 7 * DAY);
      if (prev <= 0) return null;
      return { pct: ((periodBytes - prev) / prev) * 100, label: "vs previous 7d" };
    }
    if (range === "30d") {
      const prev = bucketsIn(yearly as Bucket[] | undefined, now - 60 * DAY, now - 30 * DAY);
      if (prev <= 0) return null;
      return { pct: ((periodBytes - prev) / prev) * 100, label: "vs previous 30d" };
    }
    return null;
  })();

  const trafficForecast = (() => {
    const weekBytes = bucketsIn(yearly as Bucket[] | undefined, now - 7 * DAY, now);
    const winDays = range === "24h" ? 1 : range === "7d" ? 7 : range === "30d" ? 30 : range === "365d" ? 365 : 0;
    const dailyAvg = weekBytes > 0 ? weekBytes / 7 : winDays > 0 ? periodBytes / winDays : 0;
    if (!(dailyAvg > 0)) return null;
    return { dailyAvg, month: dailyAvg * 30, source: weekBytes > 0 ? "7-day average" : "selected range" };
  })();

  const revenueForecast = (() => {
    if (!revenue.data) return null;
    const d = new Date(now);
    const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const day = d.getDate();
    if (day >= dim) return null;
    return { projected: (revenueMonth / day) * dim, daysLeft: dim - day };
  })();
  const revenueTodayPrev = revenueSeries.length > 1 ? revenueSeries[revenueSeries.length - 2].v : 0;
  const revenueTodayDelta = revenueTodayPrev > 0 ? ((revenueToday - revenueTodayPrev) / revenueTodayPrev) * 100 : null;

  useEffect(() => {
    if (!online) return;
    offlineSnap.save({
      at: Date.now(),
      active: userStats.active,
      expiring: userStats.expiringSoon,
      nodesOnline: fleetStats.online,
      nodesTotal: fleetStats.total,
      sessions: Math.max(onlineSessions, liveUserCount),
      pending: pendingCount,
      upload: periodRx,
      download: periodTx,
      revenueMonth,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, userStats.active, userStats.expiringSoon, fleetStats.online, fleetStats.total, onlineSessions, pendingCount, periodRx, periodTx, revenueMonth]);

  const orderOf = (id: DashboardWidgetId) => layoutState.layout.order.indexOf(id);
  const widgetStyle = (id: DashboardWidgetId) => ({ order: orderOf(id) });
  const showWidget = (id: DashboardWidgetId) => !layoutState.hidden.has(id);

  const exportColumns = [
    { key: "metric", label: "Metric" },
    { key: "value", label: "Value" },
  ];
  const exportRows = [
    { metric: "Range", value: range },
    { metric: "Traffic download (range)", value: formatBytes(periodTx) },
    { metric: "Traffic upload (range)", value: formatBytes(periodRx) },
    { metric: "Traffic change", value: trafficDelta ? `${trafficDelta.pct.toFixed(1)}% ${trafficDelta.label}` : "n/a" },
    { metric: "Projected next 30 days", value: trafficForecast ? formatBytes(trafficForecast.month) : "n/a" },
    { metric: "Nodes online", value: `${fleetStats.online}/${fleetStats.total}` },
    { metric: "Active sessions", value: Math.max(onlineSessions, liveUserCount) },
    { metric: "Accounts active", value: userStats.active },
    { metric: "Accounts expiring in 7 days", value: userStats.expiringSoon },
    { metric: "Accounts expired", value: userStats.expired },
    { metric: "Pending payments", value: pendingCount },
    { metric: "Revenue this month", value: formatMoney(revenueMonth) },
    { metric: "Orders this month", value: approvedMonth },
    ...(revenueForecast ? [{ metric: "Projected month-end revenue", value: formatMoney(Math.round(revenueForecast.projected)) }] : []),
    ...topConsumers.map((a, i) => ({ metric: `Top consumer #${i + 1} (${a.username} · ${a.protocol})`, value: formatBytes(a.used) })),
    ...nodes.map((n) => ({ metric: `Node ${n.tag || n.id}`, value: isNodeUp(liveStatus(n)) ? "Online" : "Offline" })),
  ];

  return (
    <PageBody className="space-y-5">
      <PageHeader
        eyebrow={localUptime != null ? `Panel uptime · ${formatDuration(localUptime)}` : undefined}
        title="Network overview"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setCustomizing(true)} className="h-8 gap-1.5">
              <Settings2 className="h-3.5 w-3.5" /> Customize
            </Button>
            <Select value={tz.tz} onValueChange={(v) => tz.setTz(v)}>
              <SelectTrigger className="h-8 w-[8.5rem] gap-1.5 text-xs" aria-label="Display timezone">
                <Clock3 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TIMEZONES.map((zone) => (
                  <SelectItem key={zone.value} value={zone.value} className="text-xs">{zone.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <ExportMenu filename={`dashboard-${range}-${new Date().toISOString().slice(0, 10)}`} sheetName="Dashboard" rows={exportRows} columns={exportColumns} />
            <Button size="sm" onClick={() => void refreshDashboard()} disabled={refreshing} variant="outline" className="h-8 gap-1.5">
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "motion-safe:animate-spin")} /> {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
            <Button size="sm" asChild><Link to="/accounts" search={{ create: "ssh" }}><Plus /> New account</Link></Button>
          </>
        }
      />

      {!online && offlineSnap.snapshot && (
        <section className="panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-xs" role="status" aria-live="polite">
          <span className="inline-flex items-center gap-1.5 font-medium text-warning"><Wifi className="h-3.5 w-3.5" /> Offline — showing saved snapshot</span>
          <span className="text-muted-foreground">Saved {tz.format(offlineSnap.snapshot.at, { dateStyle: "medium", timeStyle: "short" })}</span>
          <span className="mono text-muted-foreground">Nodes {offlineSnap.snapshot.data.nodesOnline}/{offlineSnap.snapshot.data.nodesTotal}</span>
          <span className="mono text-muted-foreground">Active accounts {offlineSnap.snapshot.data.active}</span>
          <span className="mono text-muted-foreground">Sessions {offlineSnap.snapshot.data.sessions}</span>
          <span className="mono text-muted-foreground">Pending payments {offlineSnap.snapshot.data.pending}</span>
        </section>
      )}

      {/* Incidents */}
      {alerts.length > 0 && (
        <section
          className={cn(
            "rounded-xl border p-3",
            worstSeverity === "critical" ? "border-destructive/40 bg-destructive/5" : "border-warning/40 bg-warning/5",
          )}
        >
          <div className="mb-2 flex items-center gap-2 text-sm font-medium">
            <AlertTriangle className={cn("h-4 w-4", worstSeverity === "critical" ? "text-destructive" : "text-warning")} />
            {alerts.length} active issue{alerts.length > 1 ? "s" : ""}
            <Link to="/alerts" className="ml-auto text-xs text-muted-foreground hover:text-foreground">View all</Link>
          </div>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {alerts.slice(0, 6).map((a) => (
              <li key={a.id} className="flex min-w-0 items-start gap-2 rounded-md bg-background/40 px-2.5 py-1.5 text-xs">
                <span className={cn("mt-1 h-1.5 w-1.5 shrink-0 rounded-full", a.severity === "critical" ? "bg-destructive" : "bg-warning")} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{a.label}</div>
                  <div className="truncate text-muted-foreground">{a.detail}</div>
                </div>
                {a.dismiss && (
                  <button onClick={a.dismiss} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Command-center status ribbon – live fleet state at a glance. */}
      <div className="grid min-w-0 grid-cols-1 gap-5 [&>*]:min-w-0 xl:grid-cols-12">
      {showWidget("status") && (
      <section aria-label="Live status" style={widgetStyle("status")} className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:col-span-12 xl:grid-cols-5">
        <RibbonStat
          to="/nodes" icon={Server} label="Nodes online"
          value={`${fleetStats.online}/${fleetStats.total}`}
          note={!fleetStats.total ? "No servers yet" : fleetStats.offline > 0 ? `${fleetStats.offline} offline` : "All reporting"}
          tone={!fleetStats.total ? "primary" : fleetStats.offline > 0 ? "warning" : "success"}
        />
        <RibbonStat
          to="/connections" icon={Wifi} label="Active sessions"
          value={<SmoothNumber value={Math.max(onlineSessions, liveUserCount)} format={(n) => String(Math.round(n))} />}
          note={`${(live ?? []).length} connection${(live ?? []).length === 1 ? "" : "s"}`}
          tone={(live ?? []).length > 0 ? "success" : "primary"}
        />
        <RibbonStat
          to="/connections" icon={Activity} label="Throughput now"
          value={fmtBpsShort(downNow)}
          note="Across active sessions"
          tone={downNow + upNow > 0 ? "success" : "primary"}
        />
        <RibbonStat
          to="/accounts" icon={CalendarClock} label="Expiring in 7 days"
          value={userStats.expiringSoon}
          note={userStats.expiringSoon > 0 ? "Renewals due this week" : "Nothing due"}
          tone={userStats.expiringSoon > 0 ? "warning" : "primary"}
        />
        <RibbonStat
          to="/payments" icon={CreditCard} label="Pending payments"
          value={pendingPayments ? pendingCount : "–"}
          note={pendingFailed ? "Refresh failed" : !pendingPayments ? "Checking…" : pendingCount > 0 ? "Waiting for review" : "Nothing to review"}
          tone={pendingCount > 0 ? "destructive" : "primary"}
        />
      </section>
      )}

      {nodes.length > 0 && <nav aria-label="Server health" style={{ order: orderOf("status") + 0.5 }} className="panel flex min-w-0 items-center gap-2 overflow-x-auto px-3 py-2.5 scrollbar-thin xl:col-span-12">
        <span className="stat-label mr-1 shrink-0">Fleet health</span>
        {nodes.slice(0, 8).map(node => {
          const up = isNodeUp(liveStatus(node));
          return <Link key={node.id} to="/nodes/$id" params={{ id: node.id }}
            className="flex shrink-0 items-center gap-2 rounded-lg border border-border bg-card/60 px-2.5 py-1.5 text-caption font-medium transition-colors hover:border-muted-foreground/40 hover:bg-muted/50">
            <CountryFlag code={node.country} className="h-3.5" />
            <span className="max-w-36 truncate">{node.tag || node.id}</span>
            <span className={cn("inline-flex items-center gap-1 text-caption font-normal", up ? "text-muted-foreground" : "text-warning")}>
              <span className={cn("size-1.5 rounded-full", up ? "bg-success" : "bg-warning")} />
              {up ? "Online" : "Offline"}
            </span>
          </Link>;
        })}
        <Link to="/nodes" className="ml-auto inline-flex shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground">All servers <ArrowUpRight className="size-3.5" /></Link>
      </nav>}

      {/* Traffic chart */}
      {showWidget("traffic") && (
        <section style={widgetStyle("traffic")} className="panel dash-graph min-w-0 p-5 xl:col-span-8">
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <h2 className="card-title flex items-center gap-2 text-subtitle"><Activity className="size-4 text-muted-foreground" /> Network traffic</h2>
            <span className="mono text-caption text-muted-foreground">{tz.label}</span>
            <Tabs value={range} onValueChange={(v) => setRange(v as TrafficRange)} className="ml-auto">
              <TabsList className="h-8">
                {(["24h", "7d", "30d", "365d", "all"] as TrafficRange[]).map((r) => (
                  <TabsTrigger key={r} value={r} className="h-6 px-2 text-caption">
                    {r === "365d" ? "1y" : r === "all" ? "Monthly" : r}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
          <div className="mb-5 flex flex-wrap items-start gap-x-10 gap-y-3">
            <div><div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground"><ArrowDown className="size-3 text-primary" />Download</div><strong className="font-mono text-xl font-semibold tabular-nums">{formatBytes(periodTx)}</strong></div>
            <div><div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground"><ArrowUp className="size-3 text-info" />Upload</div><strong className="font-mono text-xl font-semibold tabular-nums">{formatBytes(periodRx)}</strong></div>
            {trafficDelta && (
              <div className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5">
                <div className="stat-label">Change</div>
                <div className={cn("mt-0.5 inline-flex items-center gap-1 font-mono text-sm font-semibold tabular-nums", trafficDelta.pct >= 0 ? "text-success" : "text-destructive")}>
                  {trafficDelta.pct >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                  {trafficDelta.pct >= 0 ? "+" : ""}{trafficDelta.pct.toFixed(1)}%
                </div>
                <div className="text-micro text-muted-foreground">{trafficDelta.label}</div>
              </div>
            )}
            {trafficForecast && (
              <div className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5" title={`Average ${formatBytes(trafficForecast.dailyAvg)}/day (${trafficForecast.source})`}>
                <div className="stat-label">Next 30 days forecast</div>
                <div className="mono mt-0.5 text-sm font-semibold tabular-nums text-foreground">{formatBytes(trafficForecast.month)}</div>
                <div className="text-micro text-muted-foreground">{formatBytes(trafficForecast.dailyAvg)}/day · {trafficForecast.source}</div>
              </div>
            )}
          </div>
          <div className="h-48 sm:h-[230px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="dl" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-primary)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--color-primary)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="ul" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-info)" stopOpacity={0.16} />
                    <stop offset="100%" stopColor="var(--color-info)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="time" tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} tickLine={false} axisLine={false} unit={` ${unit.label}`} width={64} />
                <Tooltip content={<TrafficTooltip unit={unit.label} />} cursor={{ stroke: "var(--color-border)" }} />
                <Area isAnimationActive={false} type="monotone" dataKey="tx" stroke="var(--color-primary)" strokeWidth={2} fill="url(#dl)" />
                <Area isAnimationActive={false} type="monotone" dataKey="rx" stroke="var(--color-info)" strokeWidth={1.5} fill="url(#ul)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

        {/* Accounts health */}
        {showWidget("accountHealth") && (
        <section style={widgetStyle("accountHealth")} className="panel dash-health min-w-0 p-5 xl:col-span-4">
          <div className="mb-3 flex items-center justify-between"><h2 className="card-title text-subtitle">Account health</h2><Link className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" to="/accounts">Directory <ArrowUpRight className="size-3.5" /></Link></div>
          <ul className="space-y-1">
            <HealthRow icon={UserCheck} label="Active" value={userStats.active} tone="success" />
            <HealthRow icon={CalendarClock} label="Expiring in 7 days" value={userStats.expiringSoon} tone="warning" />
            <HealthRow icon={CalendarX} label="Expired" value={userStats.expired} tone="muted" />
            <HealthRow icon={Ban} label="Suspended" value={userStats.suspended} tone="destructive" />
          </ul>
          <div className="mt-4 border-t border-border pt-3">
            <h3 className="stat-label mb-2">Accounts by protocol</h3>
            <div className="my-4 flex h-2 gap-0.5 overflow-hidden rounded bg-muted">
              {protoAccountMix.map(p => <span key={p.key} title={p.label + " · " + p.count} style={{ flex: p.count, background: p.color }} />)}
            </div>
            <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 text-caption">
              {protoAccountMix.map(p => <div key={p.key} className="flex items-center gap-2 text-muted-foreground">
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: p.color }} />
                <span className="truncate">{p.label}</span>
                <span className="ml-auto font-medium tabular-nums text-foreground">{p.count}</span>
              </div>)}
              {!protoAccountMix.length && <span className="col-span-2 text-muted-foreground">{accounts ? "No accounts yet" : "Loading accounts…"}</span>}
            </div>
          </div>
        </section>
        )}

      {/* Usage across every period */}
      {showWidget("usagePeriods") && (
      <section style={widgetStyle("usagePeriods")} className="panel min-w-0 p-4 sm:p-5 xl:col-span-12">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="card-title text-subtitle">Usage by period</h2>
          <span className="inline-flex items-center gap-3 text-caption text-muted-foreground"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-primary" />Download</span><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-info" />Upload</span></span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {usagePeriods.map((u) => {
            const dlPct = u.total > 0 ? (u.dl / (u.dl + u.ul || 1)) * 100 : 0;
            return (
              <div
                key={u.label}
                className={cn(
                  "stat-tile p-4",
                  u.hero ? "tone-primary sm:col-span-2 xl:col-span-1" : "tone-muted",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="stat-label">{u.label}</span>
                  {u.hero && <span className="rounded border border-border px-1.5 py-0.5 text-micro font-medium text-muted-foreground">Lifetime</span>}
                </div>
                <div className={cn("mt-1.5 font-mono font-semibold tabular-nums text-foreground", u.hero ? "text-[1.5rem]" : "text-[1.25rem]")}>
                  {usageLoading ? (
                    <span className="inline-block h-6 w-20 animate-pulse rounded bg-muted" aria-label="Loading" />
                  ) : (
                    <SmoothBytes value={u.total} />
                  )}
                </div>
                <div className="meter mt-3 flex !h-1">
                  <div className="h-full bg-primary transition-all duration-500" style={{ width: `${dlPct}%` }} />
                  <div className="h-full bg-info transition-all duration-500" style={{ width: `${u.total > 0 ? 100 - dlPct : 0}%` }} />
                </div>
                <div className="mt-2 flex justify-between font-mono text-micro text-muted-foreground">
                  <span className="inline-flex items-center gap-0.5"><ArrowDown className="h-2.5 w-2.5 text-primary" />{usageLoading ? "…" : formatBytes(u.dl)}</span>
                  <span className="inline-flex items-center gap-0.5"><ArrowUp className="h-2.5 w-2.5 text-info" />{usageLoading ? "…" : formatBytes(u.ul)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      )}

      {/* Protocol usage + revenue */}
      {showWidget("protocolUsage") && (
        <section style={widgetStyle("protocolUsage")} className="panel min-w-0 p-5 xl:col-span-7">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="card-title text-subtitle">Usage by protocol</h2>
              <div className="mt-0.5 font-mono text-caption text-muted-foreground">{formatBytes(protoTotal)} all time</div>
            </div>
            <Layers className="h-4 w-4 shrink-0 text-muted-foreground" />
          </div>
          <div className="grid items-center gap-5 sm:grid-cols-[180px_1fr]">
            <div className="relative mx-auto h-[180px] w-[180px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={protoSlices.length ? protoSlices : [{ label: "none", bytes: 1, color: "var(--color-muted)" }]}
                    dataKey="bytes" innerRadius={62} outerRadius={84} paddingAngle={protoSlices.length > 1 ? 3 : 0} stroke="none">
                    {(protoSlices.length ? protoSlices : [{ color: "var(--color-muted)" }]).map((p, i) => <Cell key={i} fill={p.color} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="stat-label">Total</span>
                <span className="mono text-lg font-semibold"><SmoothBytes value={protoTotal} /></span>
              </div>
            </div>
            <div className="space-y-3">
              {protoRows.map((p) => (
                <div key={p.key} className="border-b border-border pb-3 last:border-0 last:pb-0">
                  <div className="flex items-center gap-2.5">
                    <span className="w-7 shrink-0 font-mono text-micro font-semibold" style={{ color: p.color }}>
                      {p.short}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium">{p.label}</div>
                      <div className="text-micro text-muted-foreground">{p.accounts} account{p.accounts === 1 ? "" : "s"} · {p.online} online</div>
                    </div>
                    <div className="text-right">
                      <div className="mono text-sm font-semibold">{formatBytes(p.bytes)}</div>
                      <div className="mono text-micro text-muted-foreground">{p.pct.toFixed(1)}%</div>
                    </div>
                  </div>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full transition-all duration-500" style={{ width: `${p.pct}%`, background: p.color }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          {hasProtoHistory && (
            <div className="mt-5 border-t border-border pt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="stat-label">Traffic history by protocol class · {range === "all" ? "monthly" : range}</h3>
                <div className="flex items-center gap-3 text-caption text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" />Xray</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-success" />SSH</span>
                </div>
              </div>
              <div className="h-28">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 2, right: 2, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="protoXray" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-primary)" stopOpacity={0.24} />
                        <stop offset="100%" stopColor="var(--color-primary)" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="protoSsh" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-success)" stopOpacity={0.22} />
                        <stop offset="100%" stopColor="var(--color-success)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="time" tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} tickLine={false} axisLine={false} minTickGap={24} />
                    <YAxis tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} tickLine={false} axisLine={false} width={48} unit={` ${unit.label}`} />
                    <Tooltip
                      cursor={{ stroke: "var(--color-border)" }}
                      content={({ active, payload, label }: TooltipProps<number, string>) => {
                        if (!active || !payload?.length) return null;
                        const xr = Number(payload.find((p) => p.dataKey === "xray")?.value ?? 0);
                        const sh = Number(payload.find((p) => p.dataKey === "ssh")?.value ?? 0);
                        return (
                          <div className="rounded-lg border border-border bg-popover p-2.5 text-caption shadow-[var(--elevation-2)]">
                            <div className="mono mb-1.5 text-micro font-medium text-muted-foreground">{String(label ?? "")}</div>
                            <div className="flex items-center gap-2">
                              <span className="h-2 w-2 rounded-full bg-primary" />
                              <span className="text-muted-foreground">Xray</span>
                              <span className="mono ml-auto font-semibold tabular-nums">{xr} {unit.label}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="h-2 w-2 rounded-full bg-success" />
                              <span className="text-muted-foreground">SSH</span>
                              <span className="mono ml-auto font-semibold tabular-nums">{sh} {unit.label}</span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Area isAnimationActive={false} type="monotone" dataKey="xray" stackId="proto" stroke="var(--color-primary)" strokeWidth={1.8} fill="url(#protoXray)" />
                    <Area isAnimationActive={false} type="monotone" dataKey="ssh" stackId="proto" stroke="var(--color-success)" strokeWidth={1.8} fill="url(#protoSsh)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-1 text-micro text-muted-foreground">
                Stacked totals from the traffic ledger for the selected range. The ledger records Xray/SSH classes and ZiVPN separately; per-protocol Xray history isn&apos;t stored.
              </p>
            </div>
          )}
        </section>
      )}

        {showWidget("revenue") && (
        <section style={widgetStyle("revenue")} className="panel min-w-0 p-5 xl:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="card-title text-subtitle">Revenue</h2>
            <Link to="/payments" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              Payments <ArrowUpRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="font-mono text-[1.25rem] font-semibold leading-none tracking-tight tabular-nums text-foreground">{revenue.data ? formatMoney(revenueMonth) : revenue.isError ? "Unavailable" : "…"}</div>
          <div className="mt-0.5 text-caption text-muted-foreground">this month</div>
          {revenueForecast && (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-caption text-muted-foreground">
              <TrendingUp className="h-3 w-3 text-info" />
              Est. month-end <strong className="font-mono font-semibold text-foreground">{formatMoney(Math.round(revenueForecast.projected))}</strong>
              <span>· {revenueForecast.daysLeft}d left</span>
            </div>
          )}
          <div className="mt-3 h-[90px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueSeries} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-info)" stopOpacity={0.16} />
                    <stop offset="100%" stopColor="var(--color-info)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <Tooltip cursor={false} content={({ active, payload }) => active && payload?.[0] ? (
                  <div className="rounded-md border border-border bg-popover px-2 py-1 text-caption">
                    {String(payload[0].payload.d)} · {formatMoney(Number(payload[0].value))}
                  </div>) : null} />
                <Area type="monotone" dataKey="v" stroke="var(--color-info)" strokeWidth={2} fill="url(#rev)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-lg bg-border">
            {[
              { l: "Today", v: formatMoney(revenueToday), sub: revenueTodayDelta != null ? `${revenueTodayDelta >= 0 ? "+" : ""}${revenueTodayDelta.toFixed(0)}% vs yesterday` : undefined },
              { l: "Orders", v: String(approvedMonth) },
              { l: "Avg order", v: formatMoney(approvedMonth ? Math.round(revenueMonth / approvedMonth) : 0) },
            ].map((x) => (
              <div key={x.l} className="card-cell px-3 py-2">
                <div className="stat-label">{x.l}</div>
                <div className="mono mt-0.5 text-sm font-semibold">{x.v}</div>
                {x.sub && <div className={cn("text-micro", revenueTodayDelta != null && revenueTodayDelta >= 0 ? "text-success" : "text-destructive")}>{x.sub}</div>}
              </div>
            ))}
          </div>
        </section>
        )}

      {/* Top consumers */}
      {showWidget("topConsumers") && (
      <section style={widgetStyle("topConsumers")} className="panel min-w-0 overflow-hidden xl:col-span-12">
        <div className="flex items-center justify-between px-4 py-3">
          <h2 className="card-title text-subtitle">Top consumers</h2>
          <Link to="/accounts" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            All accounts <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
        {topConsumers.length === 0 ? (
          <div className="border-t border-border px-4 py-6 text-center text-xs text-muted-foreground">No usage yet.</div>
        ) : (
          <ul className="grid divide-y divide-border border-t border-border md:grid-cols-2 md:divide-y-0">
            {topConsumers.map((a, i) => (
              <li key={a.id} className="border-border md:border-b">
                <Link to="/accounts/$id" params={{ id: a.id }} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40">
                  <span className="w-5 shrink-0 font-mono text-caption text-muted-foreground">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium">{a.username}</span>
                      {presence[a.id] && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" />}
                    </div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${a.pct}%` }} />
                    </div>
                  </div>
                  <ProtocolBadge protocol={a.protocol} size="xs" />
                  <span className="w-20 shrink-0 text-right font-mono text-xs font-semibold">{formatBytes(a.used)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      {/* Nodes */}
        {showWidget("nodes") && (
        <section style={widgetStyle("nodes")} className="panel min-w-0 overflow-hidden xl:col-span-8">
          <div className="flex items-center justify-between px-4 py-3">
            <h2 className="card-title text-subtitle">Nodes</h2>
            <Link to="/nodes" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              Manage <ArrowUpRight className="h-3 w-3" />
            </Link>
          </div>
          {nodes.length === 0 ? (
            <div className="border-t border-border px-4 py-6 text-center text-xs text-muted-foreground">No nodes yet.</div>
          ) : (
            <div className="overflow-x-auto border-t border-border">
              <table className="operator-table w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Node</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 text-right font-medium">Online</th>
                  </tr>
                </thead>
                <tbody>
                  {nodes.slice(0, 8).map((n) => {
                    const up = isNodeUp(liveStatus(n));
                    // Count PEOPLE, not presence rows: one account can hold an
                    // Xray and an SSH row (or several IPs) on the same node, so
                    // summing rows reported more online users than the fleet has.
                    const users = new Set(
                      Object.values(presence)
                        .filter((p) => p.onlineNodeId === n.id)
                        .map((p) => p.user),
                    ).size;
                    return (
                      <tr key={n.id} className="cursor-pointer border-t border-border"
                        onClick={() => navigate({ to: "/nodes/$id", params: { id: n.id } })}>
                        <td className="px-4 py-2">
                          <span className="mr-1.5"><CountryFlag code={(n as { country?: string }).country} /></span>
                          <span className="font-medium">{(n as { name?: string }).name || n.id}</span>
                        </td>
                        <td className="px-4 py-2">
                          <StatusLabel status={up ? "online" : "offline"} />
                        </td>
                        <td className="px-4 py-2 text-right font-mono">{users}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        )}

        {/* Panel server */}
        {showWidget("panelVitals") && (
        <section style={widgetStyle("panelVitals")} className="panel min-w-0 p-4 sm:p-5 xl:col-span-4">
          <h2 className="card-title mb-2 text-subtitle">Panel server</h2>
          <Vital icon={Cpu} label="CPU" pct={s?.cpuPercent ?? 0} sev={cpuSev}
            detail={s ? [
              s.cores ? `${s.cores} core${s.cores === 1 ? "" : "s"}` : "",
              Array.isArray(s.loadAvg) && s.loadAvg.length ? `load ${s.loadAvg.map((x: number) => x.toFixed(2)).join(" · ")}` : "",
            ].filter(Boolean).join(" · ") : undefined} />
          <Vital icon={MemoryStick} label="Memory" pct={s?.memoryPercent ?? 0} sev={memSev}
            detail={s?.memoryTotalMb ? `${fmtMb(s.memoryUsedMb ?? 0)} / ${fmtMb(s.memoryTotalMb)}` : undefined} />
          <Vital icon={HardDrive} label="Disk" pct={s?.diskPercent ?? 0} sev={diskSev}
            detail={s?.diskTotalGb ? `${(s.diskUsedGb ?? 0).toFixed(1)} GB / ${s.diskTotalGb.toFixed(1)} GB` : undefined} />
          {s && (typeof s.netRxMbps === "number" || s.uptimeSeconds) ? (
            <div className="mb-2.5 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-border/60 bg-background/30 p-2.5">
                <div className="text-muted-foreground">Network</div>
                <div className="mono mt-0.5 tabular-nums">↓ {(s.netRxMbps ?? 0).toFixed(1)} · ↑ {(s.netTxMbps ?? 0).toFixed(1)} Mbps</div>
              </div>
              <div className="rounded-lg border border-border/60 bg-background/30 p-2.5">
                <div className="text-muted-foreground">Uptime</div>
                <div className="mono mt-0.5 tabular-nums">{fmtUptime(s.uptimeSeconds ?? 0)}</div>
              </div>
            </div>
          ) : null}
          <div className="mt-3 flex items-center gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
            <ShieldCheck className={cn("h-3.5 w-3.5", downServices.length ? "text-destructive" : "text-success")} />
            {downServices.length ? `${downServices.length} service(s) stopped` : `${(s?.services ?? []).length} services running`}
          </div>
        </section>
        )}

      {/* Live event feed */}
      {showWidget("liveFeed") && (
        <section style={widgetStyle("liveFeed")} className="panel min-w-0 overflow-hidden xl:col-span-5">
          <LiveEventFeed />
        </section>
      )}

      {/* Recent activity */}
      {showWidget("activity") && (
      <section style={widgetStyle("activity")} className="min-w-0 xl:col-span-7">
      <div className="grid gap-5 lg:grid-cols-2">
        <ActivityPanel title="Latest top-up" to="/wallet-tracks"
          empty={latestTopup.isError ? "Top-ups could not load." : latestTopup.isPending ? "Loading top-ups…" : "No top-ups yet."}>
          {recentTopups.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium">{p.buyer}</div>
                <div className="truncate text-caption text-muted-foreground">{timeAgo(p.createdAt)}</div>
              </div>
              <div className="text-right">
                <div className="mono text-xs font-semibold">{formatMoney(p.amountCents)}</div>
                <PayStatus status={p.status} />
              </div>
            </li>
          ))}
        </ActivityPanel>
        <ActivityPanel title="Recent purchased accounts" to="/purchased-accounts"
          empty={purchases.isError ? "Purchase history could not load." : purchases.isPending ? "Loading purchases…" : "No purchases yet."}>
          {(purchases.data?.items ?? []).slice(0, 5).map((purchase) => (
            <li key={purchase.id} className="flex items-center gap-3 px-4 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium">{purchase.buyer}</div>
                <div className="truncate text-caption text-muted-foreground">{purchase.planName} · {timeAgo(purchase.createdAt)}</div>
              </div>
              <span className="shrink-0 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-micro font-medium text-primary">
                {purchasePaymentLabel(purchase)}
              </span>
            </li>
          ))}
        </ActivityPanel>
        <ActivityPanel title="New accounts" to="/accounts" extra={`${userStats.newSignups} today`} empty="No accounts yet.">
          {recentAccounts.map((a) => (
            <li key={a.id}>
              <Link to="/accounts/$id" params={{ id: a.id }} className="flex items-center gap-3 px-4 py-2 hover:bg-accent/40">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 text-caption font-semibold text-muted-foreground">
                  {String(a.username ?? "?").slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium">{a.username}</div>
                  <div className="mt-1 flex"><ProtocolBadge protocol={a.protocol} size="xs" /></div>
                </div>
                <span className="text-caption text-muted-foreground">{timeAgo(a.createdAt!)}</span>
              </Link>
            </li>
          ))}
        </ActivityPanel>
        <ActivityPanel title="Recent incidents" to="/alerts" extra={`${(alertFeed ?? []).filter((a) => !a.acknowledged).length} open`} empty="No incidents.">
          {recentIncidents.map((a) => (
            <li key={a.id} className="flex items-start gap-2.5 px-4 py-2">
              <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                a.level === "critical" ? "bg-destructive" : a.level === "warn" ? "bg-warning" : "bg-primary")} />
              <div className="min-w-0 flex-1">
                <div className={cn("line-clamp-2 text-xs", a.acknowledged && "text-muted-foreground")}>{a.message}</div>
                <div className="mono text-micro text-muted-foreground">{a.source} · {timeAgo(a.ts)}</div>
              </div>
            </li>
          ))}
        </ActivityPanel>
      </div>
      </section>
      )}

      {/* Retention */}
      {showWidget("retention") && (
      <section style={widgetStyle("retention")} className="min-w-0 xl:col-span-12">
      <div className="grid gap-5 lg:grid-cols-2">
        <ActivityPanel title="Expiring this week" to="/accounts" extra={`${expiringList.length}`} empty="Nothing expiring soon.">
          {expiringList.map(({ a, left }) => (
            <li key={a.id}>
              <Link to="/accounts/$id" params={{ id: a.id }} className="flex items-center gap-3 px-4 py-2 hover:bg-accent/40">
                <CalendarClock className="h-3.5 w-3.5 shrink-0 text-warning" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{a.username}</span>
                <span className={cn("mono text-caption", left < DAY ? "text-destructive" : "text-warning")}>
                  {left < DAY ? `${Math.max(1, Math.round(left / 3_600_000))}h` : `${Math.round(left / DAY)}d`} left
                </span>
              </Link>
            </li>
          ))}
        </ActivityPanel>
        <ActivityPanel title="Near data limit" to="/accounts" extra={`${nearQuota.length}`} empty="No one is near their limit.">
          {nearQuota.map(({ a, pct }) => (
            <li key={a.id}>
              <Link to="/accounts/$id" params={{ id: a.id }} className="block px-4 py-2 hover:bg-accent/40">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium">{a.username}</span>
                  <span className="mono text-caption text-muted-foreground">{formatBytes(a.usedBytes)} / {a.quotaGb} GB</span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className={cn("h-full rounded-full", pct >= 95 ? "bg-destructive" : pct >= 85 ? "bg-warning" : "bg-primary")}
                    style={{ width: `${pct}%` }} />
                </div>
              </Link>
            </li>
          ))}
        </ActivityPanel>
      </div>
      </section>
      )}

      {/* Live sessions */}
      {showWidget("liveSessions") && (
      <section style={widgetStyle("liveSessions")} className="panel min-w-0 p-4 xl:col-span-12">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="card-title">Busiest sessions</h2>
          <Link to="/connections" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            View all <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
        {groupedLive.length === 0 ? (
          <div className="py-6 text-center text-sm text-muted-foreground">No one is connected right now.</div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {groupedLive.slice(0, 8).map((c) => <SessionCard key={c.id} c={c} />)}
          </div>
        )}
      </section>
      )}
      </div>

      <DashboardCustomizeDialog
        open={customizing}
        onOpenChange={setCustomizing}
        order={layoutState.layout.order}
        hidden={layoutState.hidden}
        onToggle={(id, hide) => layoutState.setHidden(id, hide)}
        onMove={(id, dir) => layoutState.move(id, dir)}
        onReset={layoutState.reset}
        onShowAll={layoutState.showAll}
      />
    </PageBody>
  );
}

function timeAgo(iso: string) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(d)) return "";
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

function purchasePaymentLabel(purchase: PurchasedAccount) {
  const paid = purchase.funding;
  if (paid?.giftedTopupCents && paid.paidTopupCents) return "Mixed top-up";
  if (purchase.paidWith === "points") {
    return purchase.pointsSpent > 0 ? purchase.pointsSpent.toLocaleString() + " pts" : "Points";
  }
  return ({ topup: "Paid top-up", gift: "Gifted top-up", prepaid: "Prepaid credit", manual: "Direct payment" } as Record<string, string>)[purchase.paidWith] ?? "Unknown";
}

function PayStatus({ status }: { status: string }) {
  const tone = status === "approved" ? "text-success" : status === "pending" || status === "on_hold" ? "text-warning" : "text-destructive";
  return <span className={cn("text-micro capitalize", tone)}>{status.replace("_", " ")}</span>;
}

function ActivityPanel({ title, to, extra, empty, children }: {
  title: string; to: string; extra?: string; empty: string; children: ReactNode;
}) {
  const items = Array.isArray(children) ? children : [children];
  return (
    <section className="panel flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 className="card-title min-w-0 text-body-sm">{title}</h2>
        {extra && <span className="truncate font-mono text-caption text-muted-foreground">{extra}</span>}
        <Link to={to} className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground">
          View all <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>
      {items.length === 0 ? (
        <div className="px-4 pb-6 pt-3 text-center text-xs text-muted-foreground">{empty}</div>
      ) : (
        <ul className="divide-y divide-border">{children}</ul>
      )}
    </section>
  );
}

function RibbonStat({ icon: Icon, label, value, note, to, tone }: {
  icon: typeof Users; label: string; value: ReactNode; note: string; to: string;
  tone: "primary" | "success" | "warning" | "destructive";
}) {
  const toneClass = {
    primary: "tone-primary",
    success: "tone-success",
    warning: "tone-warning",
    destructive: "tone-destructive",
  }[tone];
  const dot = tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : tone === "destructive" ? "bg-destructive" : "bg-muted-foreground/45";
  const iconTone = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    destructive: "text-destructive",
  }[tone];
  return (
    <Link
      to={to}
      className={cn(
        "group flex min-w-0 items-start gap-3 stat-tile-tinted px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        toneClass,
      )}
    >
      <span
        aria-hidden
        className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_11%,transparent)]"
      >
        <Icon className={cn("h-3.5 w-3.5", iconTone)} />
      </span>
      <div className="min-w-0">
        <div className="stat-label flex items-center gap-1.5">
          <span aria-hidden className={cn("h-1 w-1 shrink-0 rounded-full", dot)} />
          <span className="truncate">{label}</span>
        </div>
        <div className="mt-1 min-w-0 font-mono text-[1.15rem] font-semibold leading-tight tracking-tight tabular-nums text-foreground">{value}</div>
        <div className="mt-1 truncate text-caption text-muted-foreground">{note}</div>
      </div>
    </Link>
  );
}

function HealthRow({ icon: Icon, label, value, tone }: {
  icon: typeof Users; label: string; value: number; tone: "success" | "warning" | "destructive" | "muted";
}) {
  const color = { success: "text-success", warning: "text-warning", destructive: "text-destructive", muted: "text-muted-foreground" }[tone];
  const wash = {
    success: "border-success/20 bg-success/[0.06]",
    warning: "border-warning/20 bg-warning/[0.06]",
    destructive: "border-destructive/20 bg-destructive/[0.06]",
    muted: "border-border/60 bg-muted/25",
  }[tone];
  return (
    <li>
      <Link
        to="/accounts"
        className={cn(
          "group flex items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors hover:bg-muted/50",
          wash,
        )}
      >
        <Icon className={cn("h-3.5 w-3.5 shrink-0", color)} />
        <span className="flex-1 text-body-sm text-muted-foreground group-hover:text-foreground">{label}</span>
        <span className={cn("font-mono text-sm font-semibold tabular-nums", value > 0 ? "text-foreground" : "text-muted-foreground/60")}>{value}</span>
      </Link>
    </li>
  );
}

function fmtMb(mb: number) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function fmtUptime(sec: number) {
  if (!sec || sec < 60) return "just started";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function Vital({ icon: Icon, label, pct, sev, detail }: { icon: typeof Users; label: string; pct: number; sev: Severity; detail?: string }) {
  const bar = sev === "critical" ? "bg-destructive" : sev === "warning" ? "bg-warning" : "bg-primary";
  const tone = sev === "critical" ? "text-destructive" : sev === "warning" ? "text-warning" : "text-muted-foreground";
  return (
    <div className="border-b border-border py-3 last:border-b-0">
      <div className="mb-2 flex items-center gap-2 text-xs">
        <Icon className={cn("h-3.5 w-3.5 shrink-0", tone)} />
        <span className="text-body-sm text-foreground">{label}</span>
        {detail ? <span className="ml-auto truncate font-mono text-caption text-muted-foreground">{detail}</span> : null}
        <span className={cn("shrink-0 font-mono text-sm font-semibold tabular-nums text-foreground", !detail && "ml-auto")}>{pct.toFixed(0)}<span className="text-xs text-muted-foreground">%</span></span>
      </div>
      <div className="meter">
        <div className={cn("h-full rounded-full transition-all duration-500", bar)} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}

/**
 * A single live session, boxed. Icon badge + user (with country flag),
 * protocol / IP count, and a hairline-split down/up throughput footer. The
 * pulse dot appears ONLY while bytes are actually moving, so an idle-but-open
 * tunnel never masquerades as active traffic.
 */
function SessionCard({
  c,
}: {
  c: {
    username: string;
    protocol: string;
    rx: number;
    tx: number;
    ips: number;
    upBps: number;
    downBps: number;
    country?: string;
  };
}) {
  const liveNow = c.upBps + c.downBps > 0;
  return (
    <div className="stat-tile group flex flex-col gap-3 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {liveNow && (
            <span aria-hidden title="Traffic flowing" className="h-1.5 w-1.5 shrink-0 rounded-full bg-success motion-safe:dot-pulse" />
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-body-sm font-medium text-foreground">
              {c.country && <span className="shrink-0"><CountryFlag code={c.country} /></span>}
              <span className="truncate" title={c.username}>
                {c.username}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-caption text-muted-foreground">
              <ProtocolBadge protocol={c.protocol} size="xs" />
              <span>{c.ips} IP{c.ips > 1 ? "s" : ""}</span>
            </div>
          </div>
        </div>
        <span className="shrink-0 font-mono text-micro tabular-nums text-muted-foreground">
          {formatBytes(c.tx + c.rx)}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-2.5">
        <span className="inline-flex items-center gap-1 font-mono text-meta font-semibold tabular-nums text-primary">
          <ArrowDown className="h-3 w-3" /> {fmtBpsShort(c.downBps)}
        </span>
        <span className="inline-flex items-center gap-1 font-mono text-meta font-semibold tabular-nums text-info">
          <ArrowUp className="h-3 w-3" /> {fmtBpsShort(c.upBps)}
        </span>
      </div>
    </div>
  );
}

function TrafficTooltip({ active, payload, label, unit }: any) {
  if (!active || !payload?.length) return null;
  const rx = payload.find((p: any) => p.dataKey === "rx")?.value ?? 0;
  const tx = payload.find((p: any) => p.dataKey === "tx")?.value ?? 0;
  return (
    <div className="rounded-lg border border-border bg-popover p-3 text-xs">
      <div className="mono mb-2 text-micro font-medium text-muted-foreground">{label}</div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-primary" />
          <span className="font-medium text-muted-foreground">Download</span>
          <span className="mono ml-auto font-semibold tabular-nums text-foreground">
            {tx} {unit}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-info" />
          <span className="font-medium text-muted-foreground">Upload</span>
          <span className="mono ml-auto font-semibold tabular-nums text-foreground">
            {rx} {unit}
          </span>
        </div>
        <div className="flex items-center gap-2 border-t border-border/60 pt-1.5">
          <span className="font-semibold text-muted-foreground">Total</span>
          <span className="mono ml-auto font-semibold tabular-nums text-primary">
            {(rx + tx).toFixed(2)} {unit}
          </span>
        </div>
      </div>
    </div>
  );
}

type LiveFeedEvent = {
  id: string;
  at: number;
  tone: "info" | "success" | "warning" | "critical";
  label: string;
  detail?: string;
};

function LiveEventFeed() {
  const [events, setEvents] = useState<LiveFeedEvent[]>([]);
  const [connected, setConnected] = useState(() => isWSConnected());
  const nodeAlerts = useNodeAlerts();
  const incidents = useRuleIncidents();

  useEffect(() => {
    const nodeLabel = (id: string) => {
      const row = listNodes().find((n) => n.id === id);
      return row?.tag || row?.ip || id;
    };
    const unsubStatus = onWSStatusChange(setConnected);
    const unsub = subscribeWSFeed((data) => {
      const at = Date.now();
      const fresh: LiveFeedEvent[] = [];
      const push = (event: LiveFeedEvent) => {
        if (!fresh.some((e) => e.id === event.id)) fresh.push(event);
      };
      const rawEvents = (data as { events?: unknown }).events;
      if (Array.isArray(rawEvents)) {
        for (const raw of rawEvents.slice(0, 5)) {
          if (!raw || typeof raw !== "object") continue;
          const ev = raw as Record<string, unknown>;
          const nodeId = String(ev.nodeId ?? ev.node ?? "");
          const label = typeof ev.label === "string" ? ev.label
            : typeof ev.title === "string" ? ev.title
              : typeof ev.message === "string" ? ev.message
                : typeof ev.kind === "string" ? ev.kind : "Node event";
          const rawTs = Number(ev.at ?? ev.ts ?? ev.time ?? at);
          const ts = Number.isFinite(rawTs) ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : at;
          push({
            id: `ev:${String(ev.id ?? `${nodeId}:${label}:${ts}`)}`,
            at: ts,
            tone: /down|fail|error|offline|crit/i.test(label) ? "critical" : /quota|warn|limit|expire/i.test(label) ? "warning" : "info",
            label,
            detail: nodeId ? nodeLabel(nodeId) : undefined,
          });
        }
      }
      const beats = (data as { beats?: Record<string, Record<string, unknown>> }).beats;
      if (beats) {
        for (const [nodeId, beat] of Object.entries(beats).slice(0, 4)) {
          const cpu = Number(beat?.cpu);
          const mem = Number(beat?.mem ?? beat?.ram);
          const detail = [
            Number.isFinite(cpu) ? `CPU ${cpu.toFixed(0)}%` : "",
            Number.isFinite(mem) ? `RAM ${mem.toFixed(0)}%` : "",
          ].filter(Boolean).join(" · ") || "Heartbeat received";
          push({
            id: `hb:${nodeId}:${Math.floor(at / 30_000)}`,
            at,
            tone: "info",
            label: `${nodeLabel(nodeId)} heartbeat`,
            detail,
          });
        }
      }
      if (!fresh.length) push({ id: `sync:${at}`, at, tone: "info", label: "Fleet state updated" });
      setEvents((prev) => [...fresh, ...prev]
        .filter((e, index, arr) => arr.findIndex((x) => x.id === e.id) === index)
        .slice(0, 30));
    });
    return () => { unsub(); unsubStatus(); };
  }, []);

  const feed = useMemo(() => {
    const items: LiveFeedEvent[] = [...events];
    for (const a of nodeAlerts) items.push({ id: `na:${a.id}`, at: a.at, tone: a.severity, label: a.label, detail: a.detail });
    for (const i of incidents.slice(0, 12)) items.push({
      id: `ri:${i.id}`, at: i.at, tone: i.severity, label: i.message,
      detail: `${i.resolvedAt ? "Resolved" : "Open"} · ${i.delivery === "sent" ? "Telegram sent" : i.delivery === "failed" ? "Telegram failed" : i.delivery === "quiet" ? "Quiet hours" : "Local alert"}`,
    });
    return items.sort((a, b) => b.at - a.at).slice(0, 10);
  }, [events, nodeAlerts, incidents]);

  const dot = (tone: LiveFeedEvent["tone"]) =>
    tone === "critical" ? "bg-destructive" : tone === "warning" ? "bg-warning" : tone === "success" ? "bg-success" : "bg-primary";

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Radio className={cn("h-4 w-4", connected ? "text-success" : "text-muted-foreground")} />
          <h2 className="card-title text-subtitle">Live feed</h2>
          <span className={cn("rounded-full border px-1.5 py-0.5 text-micro font-medium", connected ? "border-success/40 text-success" : "border-border text-muted-foreground")}>
            {connected ? "Live" : "Polling"}
          </span>
        </div>
        <Link to="/alerts" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          Alerts <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>
      {feed.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">Waiting for the next fleet event…</div>
      ) : (
        <ul className="divide-y divide-border">
          {feed.map((event) => (
            <li key={event.id} className="flex items-start gap-2.5 px-4 py-2">
              <span aria-hidden className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", dot(event.tone))} />
              <div className="min-w-0 flex-1">
                <div className="line-clamp-1 text-xs font-medium">{event.label}</div>
                {event.detail && <div className="line-clamp-1 text-caption text-muted-foreground">{event.detail}</div>}
              </div>
              <span className="mono shrink-0 text-micro text-muted-foreground">
                {new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function DashboardCustomizeDialog({ open, onOpenChange, order, hidden, onToggle, onMove, onReset, onShowAll }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: DashboardWidgetId[];
  hidden: Set<DashboardWidgetId>;
  onToggle: (id: DashboardWidgetId, hide: boolean) => void;
  onMove: (id: DashboardWidgetId, direction: -1 | 1) => void;
  onReset: () => void;
  onShowAll: () => void;
}) {
  const meta = new Map(DASHBOARD_WIDGETS.map((w) => [w.id, w]));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Customize dashboard</DialogTitle>
          <DialogDescription>
            Reorder or hide widgets. Layout is saved in this browser only.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5">
          {order.map((id, index) => {
            const item = meta.get(id);
            if (!item) return null;
            const isHidden = hidden.has(id);
            return (
              <li key={id} className={cn("flex items-center gap-2 rounded-lg border border-border bg-card/60 px-2.5 py-2", isHidden && "opacity-55")}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold">{item.label}</div>
                  <div className="truncate text-caption text-muted-foreground">{item.description}</div>
                </div>
                <Button size="icon" variant="ghost" className="size-7" aria-label={`Move ${item.label} up`} disabled={index === 0} onClick={() => onMove(id, -1)}>
                  <ChevronUp className="h-3.5 w-3.5" />
                </Button>
                <Button size="icon" variant="ghost" className="size-7" aria-label={`Move ${item.label} down`} disabled={index === order.length - 1} onClick={() => onMove(id, 1)}>
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
                <Button size="icon" variant="ghost" className="size-7" aria-label={isHidden ? `Show ${item.label}` : `Hide ${item.label}`} aria-pressed={isHidden}
                  onClick={() => onToggle(id, !isHidden)}>
                  {isHidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </Button>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" onClick={onShowAll}><Eye className="h-3.5 w-3.5" /> Show all</Button>
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" onClick={onReset}><RotateCcw className="h-3.5 w-3.5" /> Reset</Button>
          </div>
          <Button size="sm" onClick={() => onOpenChange(false)}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
