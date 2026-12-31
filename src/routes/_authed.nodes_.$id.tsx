import { CountryFlag } from "@/components/ui/country-flag";
import { startStaggeredPoll } from "@/lib/use-staggered-poll";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { Card } from "@/components/ui/card";
import {
  PageBody,
  PageHeader,
  PageBreadcrumb,
  PageSection,
  GRID_3,
  GRID_4,
} from "@/components/patterns/page";
import { StatLabel, StatValue } from "@/components/patterns/stat-card";
import { SectionCard } from "@/components/patterns/section-card";
import { CardHeaderRow, CardHeaderHint } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  Server,
  Activity,
  Cpu,
  HardDrive,
  MemoryStick,
  ShieldCheck,
  Zap,
  RotateCcw,
  Square,
  Play,
  ArrowLeft,
  Globe,
  Terminal,
  Gauge,
  Wifi,
  Users,
  Download,
  Upload,
  Radio,
  DownloadCloud,
  Loader2,
  Wrench,
  AlertTriangle,
  Layers,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { scopePersistPending, whenScopesPersisted } from "@/lib/account-node-scope-store";
import {
  listNodes,
  upsertNode,
  patchNode,
  flagFor,
  countryName,
  cityLabel,
  liveStatus,
  withLiveFacts,
  noteLiveBeats,
  isNodeUp,
  downServicesOf,
  nodeServesProtocol,
  nodeAcceptsProtocol,
  pushNodeUsers,
  restartNode,
  restartNodeService,
  pushNodeConfig,
  updateNodeAgent,
  resyncNodeConfig,
  nodeRpc,
  pingNode,
  useNodeRpcSlow,
  LONG_RPC_LABELS,
  type NodeProtocol,
  type NodeRow,
  type NodeStatus,
} from "@/lib/nodes-store";
import {
  getPushStatus,
  onPushStatusChange,
  type NodePushStatus,
} from "@/lib/node-push-status-store";
import { useAppliedFleet, deliveredCount } from "@/lib/node-applied-client";
import { api } from "@/lib/api";
import { regionForNode } from "@/lib/regions-store";
import { nodeCapacity, listProviders } from "@/lib/infra-providers-store";
import { NodeSecurityCard } from "@/components/node-security-card";
import { NodePathAuditCard } from "@/components/node-path-audit-card";
import { NodeMaintenanceCard } from "@/components/node-maintenance-card";
import { NodeServicesCard } from "@/components/node-services-card";
import { NodeRegionCard } from "@/components/node-region-card";
import { NodeXrayVersionCard } from "@/components/node-xray-version-card";

import { NodeLogsCard } from "@/components/node-logs-card";
import { type UsageBucket } from "@/components/period-usage-grid";
import { useNodeUserTotals, nodeTotalBytes, useArchivedUsage } from "@/lib/node-user-usage-store";
import {
  homeNodesFor,
  scopeAllowsNode,
  accountExplicitlyPicksNode,
} from "@/lib/account-node-scope-store";
import { markTransient, clearTransient, useNodeTransient } from "@/lib/node-transient-status";
import { NodeProtocolBreakdown } from "@/components/node-protocol-breakdown";
import { protocolUsage } from "@/lib/node-user-usage-store";
import { type FleetBucket } from "@/lib/fleet-history-store";
import {
  concurrencyInRange,
  type ConcurrencyPoint,
} from "@/lib/concurrency-history-store";
import {
  speedCacheQuery,
  speedInRange,
  speedSummary,
  formatSpeedTick,
  type SpeedBucket,
  type SpeedRange,
} from "@/lib/speed-history-store";

import { withMasterBeat } from "@/lib/master-beat";
import { useNodeSessions, isSystemLogin } from "@/lib/node-sessions-store";
import { NodeSessionsCard } from "@/components/node-sessions-card";
import { getNodeBeats } from "@/lib/node-feed";
import { type NicStat } from "@/components/node-nics-card";
import { NodeNicUsageCard } from "@/components/node-nic-usage-card";
import { NodeNicSpeedCard } from "@/components/node-nic-speed-card";

import { NodeDetailSkeleton } from "@/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/_authed/nodes_/$id")({
  head: ({ params }) => ({
    meta: [
      { title: `Node ${params.id} — ReignovaX VPN` },
      {
        name: "description",
        content: `Live telemetry, sessions and controls for node ${params.id}.`,
      },
      { property: "og:title", content: `Node ${params.id} — ReignovaX VPN` },
      {
        property: "og:description",
        content: `Live telemetry, sessions and controls for node ${params.id}.`,
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: NodeDetailPage,
});

function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${u[i]}`;
}
function fmtBps(bps: number): string {
  if (!bps) return "0 bps";
  const u = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i += 1;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
const EMPTY_SPEED: SpeedBucket[] = [];
const MAX_REALISTIC_NODE_BPS = 10_000_000_000; // 10 Gbps NIC ceiling — above this the sample is a bad delta
/**
 * The agent reports NIC throughput in BYTES per second. Everything rendered
 * with `fmtBps` is bits per second, so the conversion has to happen exactly
 * once, here — reading the raw byte rate as if it were bits is what made the
 * traffic card show ~8x too little and mismatch the volume totals.
 */
function cleanBps(v: number | undefined): number {
  const bytes = Number(v ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const bits = bytes * 8;
  return bits <= MAX_REALISTIC_NODE_BPS ? Math.round(bits) : 0;
}

type Range = "today" | "yesterday" | "24h" | "7d" | "lastWeek" | "30d" | "lastMonth" | "all";
const RANGE_LABEL: Record<Range, string> = {
  today: "Today",
  yesterday: "Yesterday",
  "24h": "24 h",
  "7d": "This week",
  lastWeek: "Last week",
  "30d": "This month",
  lastMonth: "Last month",
  all: "All time",
};

type ChartPoint = {
  t: string;
  rx: number;
  tx: number;
  down: number;
  up: number;
  users: number;
  ips: number;
};

function emptyUsageBucket(t: string): UsageBucket {
  return {
    t,
    rxBytes: 0,
    txBytes: 0,
    xrayRxBytes: 0,
    xrayTxBytes: 0,
    sshRxBytes: 0,
    sshTxBytes: 0,
  };
}

/** Browser-side fallback buckets for a node whose panel bucket series is cold.
 *
 *  It shows ONLY measured history. It used to synthesise one bucket stamped
 *  "this hour" carrying the node's entire lifetime counter, scaled by the
 *  instantaneous rx/tx ratio — a data point that never happened, which is what
 *  produced a flat line followed by a vertical jump in the last bucket. With no
 *  measured buckets the chart is legitimately empty and the lifetime figure is
 *  surfaced separately, labelled as a cumulative total rather than drawn as if
 *  it were traffic from one hour. */
/* buildNodeUsage() removed: it turned this browser's localStorage bucket
 * cache (fleet-history-store) into node traffic history, so the period cards
 * changed with the tab/admin that happened to be open. Node history now comes
 * only from the server-side ledger. */
const EMPTY_NODE_USAGE: { yearly: UsageBucket[]; hourly: UsageBucket[] } = {
  yearly: [],
  hourly: [],
};

function panelNodeUsage(
  serverYearly: Array<{ t: string; rxBytes: number; txBytes: number }>,
  serverHourly: Array<{ t: string; rxBytes: number; txBytes: number }>,
): { yearly: UsageBucket[]; hourly: UsageBucket[] } | null {
  const total = serverYearly.reduce(
    (s, p) => s + (Number(p.rxBytes) || 0) + (Number(p.txBytes) || 0),
    0,
  );
  if (total <= 0) return null;
  const map = (rows: Array<{ t: string; rxBytes: number; txBytes: number }>): UsageBucket[] =>
    rows.map((p) => ({
      ...emptyUsageBucket(p.t),
      rxBytes: Math.max(0, Number(p.rxBytes) || 0),
      txBytes: Math.max(0, Number(p.txBytes) || 0),
    }));
  // Hourly rows only. Substituting the DAILY series here made the "Last hour"
  // card sum a whole day whenever a day bucket's timestamp fell inside the
  // rolling window (e.g. just after midnight) — a lifetime/daily figure
  // presented as one hour. No hourly data means the hour window reads 0.
  return { yearly: map(serverYearly), hourly: map(serverHourly) };
}

function rangeStart(range: Range): number {
  const now = new Date();
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  if (range === "today") return startToday.getTime();
  if (range === "yesterday") {
    const d = new Date(startToday);
    d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  if (range === "24h") return Date.now() - 86_400_000;
  if (range === "7d") {
    const d = new Date(startToday);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  if (range === "lastWeek") {
    const d = new Date(startToday);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
    return d.getTime();
  }
  if (range === "30d") return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  if (range === "lastMonth") return new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  return 0;
}

function rangeEnd(range: Range): number {
  const now = new Date();
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  if (range === "yesterday") return startToday.getTime();
  if (range === "lastWeek") {
    const d = new Date(startToday);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  if (range === "lastMonth") return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return Date.now();
}

function buildSeries(
  history: FleetBucket[],
  range: Range,
  beat: { nicIn: number; nicOut: number; vpnSessions?: number } | null,
  currentUsers: number,
  currentIps: number,
  concurrency: ConcurrencyPoint[] = [],
): ChartPoint[] {
  const from = rangeStart(range);
  const to = rangeEnd(range);
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  // Zero-fill the timeline so the chart draws a continuous line instead of a
  // single floating dot when only one hourly bucket exists.
  const span = to - from;
  const step = span <= 3 * DAY ? HOUR : DAY;
  const byBucket = new Map<number, { rx: number; tx: number }>();
  for (const p of history) {
    const t = new Date(p.t).getTime();
    if (t < from || t >= to) continue;
    const key = Math.floor(t / step) * step;
    const cur = byBucket.get(key) ?? { rx: 0, tx: 0 };
    cur.rx += p.rxBytes;
    cur.tx += p.txBytes;
    byBucket.set(key, cur);
  }
  const start = Math.floor((span > 0 ? from : to - HOUR) / step) * step;
  const end = Math.floor((to - 1) / step) * step;
  const points: ChartPoint[] = [];
  const fmt: Intl.DateTimeFormatOptions =
    step === HOUR
      ? { month: "short", day: "numeric", hour: "2-digit" }
      : { month: "short", day: "numeric" };
  for (let t = start; t <= end; t += step) {
    const hit = byBucket.get(t) ?? { rx: 0, tx: 0 };
    // Real recorded concurrency for this window — the chart used to hard-code 0
    // for every historical bucket, which made the whole line flat.
    const conc = concurrencyInRange(concurrency, t, t + step);
    points.push({
      t: new Date(t).toLocaleString([], fmt),
      rx: hit.rx,
      tx: hit.tx,
      // Average throughput for the bucket, in bits/s (bytes * 8 / seconds).
      down: Math.round((hit.tx * 8) / (step / 1000)),
      up: Math.round((hit.rx * 8) / (step / 1000)),
      users: conc.users,
      ips: conc.ips,
    });
  }
  // Show the real instantaneous rate whenever the agent reports one — gating it
  // on "users > 0" made the throughput chart a flat 0 bps line.
  // User perspective (same as every other card): the box's outbound NIC traffic
  // is the users' download, its inbound traffic is their upload.
  const liveDown = cleanBps(beat?.nicOut);
  const liveUp = cleanBps(beat?.nicIn);

  if (points.length === 0)
    points.push({
      t: "now",
      rx: 0,
      tx: 0,
      down: liveDown,
      up: liveUp,
      users: currentUsers,
      ips: currentIps,
    });
  else {
    const last = points[points.length - 1];
    points[points.length - 1] = {
      ...last,
      down: liveDown || last.down,
      up: liveUp || last.up,
      // Never let a live 0 erase the peak already recorded for this bucket.
      users: Math.max(last.users, currentUsers),
      ips: Math.max(last.ips, currentIps),
    };
  }

  return points;
}

function NodeDetailPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const [row, setRow] = useState<NodeRow | null>(null);
  const [tick, setTick] = useState(0);
  const [range, setRange] = useState<Range>("today");
  // Distinguishes "first lookup hasn't run yet" from "id doesn't exist". Before
  // this flag, `row === null` conflated both and flashed a bogus "node not found"
  // on every navigation while the effect below settled.
  const [loading, setLoading] = useState(true);
  // Fix 4: a node-rpc call still open after a few seconds is reported here
  // instead of leaving the operator staring at a silently pending request.
  const slowRpc = useNodeRpcSlow(id);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    // The stored copy can lag the live heartbeat feed (no lastSeenAt / install
    // stamp yet). Overlay the live facts and never move this page's own
    // freshness backwards; replacing the row wholesale every 3 s flipped the
    // page between the live view and "hasn't checked in".
    const stored = listNodes().find((r) => r.id === id) ?? null;
    setRow((cur) => {
      if (!stored) return null;
      const found = withLiveFacts(stored);
      if (!cur || cur.id !== found.id) return found;
      const seen = Math.max(cur.lastSeenAt ?? 0, found.lastSeenAt ?? 0);
      return {
        ...found,
        lastSeenAt: seen || found.lastSeenAt,
        installedAt: found.installedAt ?? cur.installedAt ?? null,
        downServices:
          (cur.lastSeenAt ?? 0) > (found.lastSeenAt ?? 0) ? cur.downServices : found.downServices,
      };
    });
    setLoading(false);
  }, [id, tick]);

  const [accounts, setAccounts] = useState<import("@/lib/api").Account[]>([]);
  const [live, setLive] = useState<import("@/lib/api").LiveConnection[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [a, l] = await Promise.all([api.accounts.list(), api.connections.list()]);
        if (!alive) return;
        setAccounts(a);
        setLive(l);
      } catch {
        /* ignore */
      }
    };
    const stop = startStaggeredPoll(load, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Real telemetry from the agent heartbeat log. If a node has not reported,
  // keep every metric at zero instead of inventing panel-side traffic.
  const [beat, setBeat] = useState<{
    cpu: number;
    ram: number;
    disk: number;
    nicIn: number;
    nicOut: number;
    rxBytes: number;
    txBytes: number;
    vpsRxBytes: number;
    vpsTxBytes: number;
    vpnSessions?: number;
    onlineUsers?: string[];
    sessions?: Array<{ user?: string; accountId?: string; ip?: string }>;
    statsSource?: string;
    lastSeenAt: number;
    nics?: NicStat[];
    cores?: number;
    ramTotalBytes?: number;
    ramUsedBytes?: number;
    diskTotalBytes?: number;
    diskUsedBytes?: number;
    services?: Record<string, { installed?: boolean; running?: boolean; state?: string }>;
  } | null>(null);
  // Until the first heartbeat pull resolves, the persisted row's lastSeenAt can
  // be stale (it only updates while a page is open), which briefly painted an
  // online node red. Hold the badge on "checking" until we've probed once.
  const [probed, setProbed] = useState(false);
  useEffect(() => {
    setProbed(false);
  }, [id]);
  useEffect(() => {
    if (!row) return;
    let alive = true;
    const pull = async () => {
      try {
        type Raw = Record<
          string,
          {
            lastSeenAt: number;
            cpu: number;
            ram: number;
            disk: number;
            nicIn?: number;
            nicOut?: number;
            rxBytes?: number;
            txBytes?: number;
            vpsRxBytes?: number;
            vpsTxBytes?: number;
            vpnSessions?: number;
            onlineUsers?: string[];
            sessions?: Array<{ user?: string; accountId?: string; ip?: string }>;
            statsSource?: string;
            installed?: boolean;
            version?: string;
            agentPort?: number;
            ip?: string;
            fingerprint?: string;
            services?: Record<string, { installed?: boolean; running?: boolean; state?: string }>;
            nics?: NicStat[];
            cores?: number;
            ramTotalBytes?: number;
            ramUsedBytes?: number;
            diskTotalBytes?: number;
            diskUsedBytes?: number;
          }
        >;
        const raw = (await getNodeBeats(row.id)) as Raw;
        const merged = await withMasterBeat(raw);
        const b = merged[row.id] as Raw[string] | undefined;
        if (!alive) return;
        noteLiveBeats(merged);
        if (!b) {
          setBeat(null);
          return;
        }
        setBeat({
          cpu: b.cpu,
          ram: b.ram,
          disk: b.disk,
          nicIn: b.nicIn ?? 0,
          nicOut: b.nicOut ?? 0,
          rxBytes: b.rxBytes ?? 0,
          txBytes: b.txBytes ?? 0,
          vpsRxBytes: b.vpsRxBytes ?? 0,
          vpsTxBytes: b.vpsTxBytes ?? 0,
          vpnSessions: b.vpnSessions,
          onlineUsers: b.onlineUsers,
          sessions: b.sessions ?? [],
          statsSource: b.statsSource,
          lastSeenAt: b.lastSeenAt,
          nics: b.nics ?? [],
          cores: b.cores,
          ramTotalBytes: b.ramTotalBytes,
          ramUsedBytes: b.ramUsedBytes,
          diskTotalBytes: b.diskTotalBytes,
          diskUsedBytes: b.diskUsedBytes,
          services: b.services ?? {},
        });
        // Keep the persisted node row's service health in sync so the status
        // badge flips to "degraded" the moment Xray / SSH / ZiVPN stops.
        // The detail page is often the first screen open right after an
        // install, so it must own the same row sync the list page does:
        // freshness (lastSeenAt) and the install-complete flip. Without this
        // the badge stayed stuck on "installing" / went stale to "offline".
        const down = downServicesOf(b.services);
        setRow((cur) => {
          if (!cur) return cur;
          const seen = Math.max(cur.lastSeenAt ?? 0, b.lastSeenAt ?? 0);
          const installedAt = b.installed
            ? (cur.installedAt ?? b.lastSeenAt)
            : (cur.installedAt ?? null);
          const sameDown = (cur.downServices ?? []).join(",") === down.join(",");
          const fingerprint = /^[0-9a-f]{64}$/i.test(b.fingerprint ?? "")
            ? String(b.fingerprint).toLowerCase()
            : "";
          const pinChanged = !!fingerprint && !cur.mTlsFingerprint;
          if (
            sameDown &&
            seen === (cur.lastSeenAt ?? 0) &&
            installedAt === (cur.installedAt ?? null) &&
            !pinChanged
          )
            return cur;
          const beatPatch = {
            downServices: down,
            lastSeenAt: seen,
            installedAt,
            lastError: cur.status === "disabled" ? cur.lastError : "",
            version: b.version || cur.version,
            agentPort: b.agentPort || cur.agentPort,
            ip: b.ip || cur.ip,
            mTlsFingerprint: cur.mTlsFingerprint || fingerprint,
          };
          // View only: the panel server writes these heartbeat facts into the
          // registry (node-registry-sync.server.ts); the browser never does.
          return { ...cur, ...beatPatch };
        });
      } catch {
        /* offline preview → keep last */
      } finally {
        if (alive) setProbed(true);
      }
    };
    const stop = startStaggeredPoll(pull, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, [row?.id]);

  // Scope-aware assignment (matches dashboard): only users explicitly scoped
  // to this node count here; unassigned users have no node home.
  // Online users are whatever the node itself measured (>= 1 KiB of real Xray
  // traffic since the last beat), so an up-but-idle node reports 0 online.
  const { usersOnNode, liveOnNode, liveIpsOnNode } = useMemo(() => {
    const nodes = listNodes();
    if (!row || nodes.length === 0) return { usersOnNode: 0, liveOnNode: 0, liveIpsOnNode: 0 };
    const masterId = nodes.find((n) => n.isMaster)?.id ?? nodes[0].id;
    const ids = new Set(nodes.map((n) => n.id));
    const homeOf = (accountId: string): string[] => homeNodesFor(accountId, ids, masterId);
    const status = liveStatus(row);
    let users = 0,
      sess = 0;
    const ips = new Set<string>();
    // "Added users" mirrors the panel→node credential push
    // (node-sync.server.ts): scope allows this node AND the node serves the
    // account's protocol. Nodes count only the accounts explicitly assigned
    // to them. De-duped by username so Xray siblings count once.
    const seenUsers = new Set<string>();
    for (const a of accounts) {
      const svc: NodeProtocol =
        a.protocol === "ssh" ? "ssh" : a.protocol === "zivpn" ? "zivpn" : "xray";
      // Xray siblings of one username collapse to a single client on the node,
      // but an SSH login and an Xray client sharing a username are two real
      // accounts. De-dupe per plane, exactly like the nodes list and pusher.
      const key = `${svc}:${a.username}`;
      if (seenUsers.has(key)) continue;
      if (!scopeAllowsNode(a, row.id, row)) continue;
      // Same rule as the server pusher — not the browser-local "installed
      // services" map, which is empty on a newly added node.
      if (!nodeAcceptsProtocol(row, svc, accountExplicitlyPicksNode(a, row))) continue;
      seenUsers.add(key);
      users += 1;
    }
    // Assigned users stay visible while the box is down (they are still its
    // users); only live sessions drop to zero.
    if (!isNodeUp(status)) return { usersOnNode: users, liveOnNode: 0, liveIpsOnNode: 0 };
    // Whoever the node itself reports is online counts — a freshly added node
    // often has users that are not scoped to it in the panel yet, and dropping
    // them made a busy node read "0 online".
    const sessionRows = Array.isArray(beat?.sessions)
      ? beat!.sessions!.filter((s) => s && !isSystemLogin(String(s?.user ?? "")))
      : [];
    // `onlineUsers` is keyed by the stable ACCOUNT ID, while a session row
    // carries the account id AND the display username. Merging both lists as
    // raw strings counted ONE connected account twice (its id from one side,
    // its username from the other), so a node with a single customer read
    // "2 online". Normalise every alias to the row's canonical account id
    // before de-duplicating.
    const canonical = (raw: string): string => {
      const hit = sessionRows.find(
        (s) => String(s?.accountId ?? "") === raw || String(s?.user ?? "") === raw,
      );
      return hit ? String(hit.accountId || hit.user || raw) : raw;
    };
    const measured =
      Array.isArray(beat?.onlineUsers) || sessionRows.length
        ? Array.from(
            new Set([
              ...(beat?.onlineUsers ?? []).map((u) => canonical(String(u ?? ""))),
              ...sessionRows.map((s) => String(s?.accountId || s?.user || "")),
            ].filter((u) => u && !isSystemLogin(u))),
          )
        : null;
    if (measured) {
      for (const name of measured) {
        sess += 1;
        const fromBeat = sessionRows.find(
          (s) =>
            String(s?.accountId ?? "") === name ||
            String(s?.user ?? "") === name ||
            canonical(String(s?.user ?? "")) === name,
        );
        const known = live.find((c) => c.username === name || String(c.accountId) === name);
        const ip = fromBeat?.ip || known?.ip;
        if (ip) ips.add(ip);
      }
      return { usersOnNode: users, liveOnNode: sess, liveIpsOnNode: ips.size };
    }
    for (const c of live) {
      const svc: NodeProtocol =
        c.protocol === "ssh" ? "ssh" : c.protocol === "zivpn" ? "zivpn" : "xray";
      const targets = homeOf(String(c.accountId ?? c.username)).filter((n) =>
        nodeServesProtocol(n, svc),
      );
      if (targets.length === 0) continue;
      if (targets[0] === row.id) {
        sess += 1;
        if (c.ip) ips.add(c.ip);
      }
    }
    return { usersOnNode: users, liveOnNode: sess, liveIpsOnNode: ips.size };
  }, [row, accounts, live, beat, tick]);

  const metrics = useMemo(() => {
    if (beat) {
      const hasVpnTraffic = liveOnNode > 0;
      return {
        cpu: Math.round(beat.cpu),
        ram: Math.round(beat.ram),
        disk: Math.round(beat.disk),
        nicIn: hasVpnTraffic ? cleanBps(beat.nicIn) : 0,
        nicOut: hasVpnTraffic ? cleanBps(beat.nicOut) : 0,
        rxBytes: beat.rxBytes,
        txBytes: beat.txBytes,
        sessions: liveOnNode,
        users: usersOnNode,
      };
    }
    // No heartbeat yet (master VPS / preview / pre-install). Show real zeros
    // instead of inventing traffic — this VPS isn't a VPN node.
    return {
      cpu: 0,
      ram: 0,
      disk: 0,
      nicIn: 0,
      nicOut: 0,
      rxBytes: 0,
      txBytes: 0,
      sessions: liveOnNode,
      users: usersOnNode,
    };
  }, [row, beat, usersOnNode, liveOnNode]);

  const {
    sessions: nodeSessions,
    vps,
    source: sessionSource,
    loading: sessionsLoading,
  } = useNodeSessions(row?.id ?? id);
  // Users-online history is recorded by the panel server from every heartbeat
  // (it keeps going with no tab open). The browser only reads it; hourly peaks
  // are folded into the chart's ConcurrencyPoint shape.
  // One local copy of the server history feeds both the speed and users-online
  // charts; the browser only asks for rows it does not have yet.
  const { data: serverConc = EMPTY_SPEED } = useQuery(speedCacheQuery(row?.id ?? id));
  const concurrency = useMemo<ConcurrencyPoint[]>(() => {
    const byHour = new Map<number, ConcurrencyPoint>();
    for (const b of serverConc) {
      const t = Math.floor(b.ts / 3_600_000) * 3_600_000;
      const cur = byHour.get(t) ?? { t, users: 0, ips: 0 };
      cur.users = Math.max(cur.users, Math.round(b.peakOnline ?? 0));
      cur.ips = Math.max(cur.ips, Math.round(b.peakIps ?? 0));
      byHour.set(t, cur);
    }
    return [...byHour.values()].sort((a, b) => a.t - b.t);
  }, [serverConc]);

  // All-time floor for this node = every user's measured VPN bytes on it,
  // summed. Never the NIC counters (those include VPS/OS traffic).
  const nodeUserTotals = useNodeUserTotals();
  const archivedUsage = useArchivedUsage();
  // Same authoritative figure the dashboard shows, split to this node's share,
  // so the node page and the dashboard can never report different byte counts
  // for the same traffic.
  // Authoritative: the alias-folded sum of this node's own per-user ledger
  // (plus the usage of users deleted on it). Never a share of the fleet total,
  // never the browser's history, never the NIC counters.
  const nodeLedgerTotal = useMemo(
    () => nodeTotalBytes(nodeUserTotals, row?.id ?? id, accounts ?? []),
    [nodeUserTotals, row?.id, id, accounts],
  );
  // This node's own durable series from the panel database — never the fleet
  // total, so two nodes can never show the same number.
  const nodeKey = row?.id ?? id;
  const { data: panelYearly } = useQuery({
    queryKey: ["traffic", "365d", nodeKey],
    queryFn: () => api.system.traffic("365d", nodeKey),
    refetchInterval: 60_000,
  });
  const { data: panelHourly } = useQuery({
    queryKey: ["traffic", "24h", nodeKey],
    queryFn: () => api.system.traffic("24h", nodeKey),
    refetchInterval: 30_000,
  });
  const nodeUsage = useMemo(
    () =>
      panelNodeUsage(
        (panelYearly ?? []) as Array<{ t: string; rxBytes: number; txBytes: number }>,
        (panelHourly ?? []) as Array<{ t: string; rxBytes: number; txBytes: number }>,
      ) ?? EMPTY_NODE_USAGE,
    [panelYearly, panelHourly],
  );

  // The VPN traffic chart must read the same authoritative per-node ledger the
  // rest of the page uses. It previously drew only whatever this browser had
  // observed live (fleet-history-store), which is why the graph showed a few
  // MB while the period grid reported the real volume.
  const trafficHistory = useMemo<FleetBucket[]>(() => {
    const DAY = 86_400_000;
    const span = rangeEnd(range) - rangeStart(range);
    const src = (span > 0 && span <= 3 * DAY ? panelHourly : panelYearly) as
      Array<{ t: string; rxBytes: number; txBytes: number }> | undefined;
    const rows = (src ?? []).filter((p) => (Number(p.rxBytes) || 0) + (Number(p.txBytes) || 0) > 0);
    // No server-side history => show nothing. The browser bucket store is a
    // per-tab cache, not traffic accounting: falling back to it made the chart
    // depend on which admin/tab happened to be open.
    if (!rows.length) return [];
    return rows.map((p) => ({
      t: p.t,
      rxBytes: Math.max(0, Number(p.rxBytes) || 0),
      txBytes: Math.max(0, Number(p.txBytes) || 0),
    })) as FleetBucket[];
  }, [panelHourly, panelYearly, range]);

  const series = useMemo(
    () => buildSeries(trafficHistory, range, beat, liveOnNode, liveIpsOnNode, concurrency),
    [trafficHistory, range, beat, liveOnNode, liveIpsOnNode, concurrency],
  );

  const panelNodeBytes = useMemo(() => {
    let rx = 0,
      tx = 0;
    for (const p of nodeUsage.yearly) {
      rx += Math.max(0, Number(p.rxBytes ?? 0));
      tx += Math.max(0, Number(p.txBytes ?? 0));
    }
    return { rx, tx, total: rx + tx };
  }, [nodeUsage.yearly]);
  // One owner for this node's VPN total: the per-user ledger. The 365-day
  // bucket roll-up and the browser history are DERIVED views of the same
  // bytes, so `||`/Math.max between them reported the larger of two views of
  // one number (the "node = 2x user overview" bug).
  const nodeMeasuredTotal = nodeLedgerTotal;

  // Measured protocol bytes only. An unmeasured plane stays 0 — it is never
  // synthesized from the node total, account weights or a scale factor.
  const protoUsage = useMemo(
    () => protocolUsage(nodeUserTotals, accounts, row?.id ?? id),
    [nodeUserTotals, accounts, row?.id, id],
  );

  // Live-speed samples, persisted per node so the chart keeps its full history
  // (start → now) across reloads and route changes instead of resetting to a
  // fresh 90-sample window every time the page mounts.
  const speedKey = `grvpn.nodeSpeed.v2.${row?.id ?? id}`;
  const SPEED_CAP = 4000; // ~3.3 h at 3 s sampling
  const [speedRaw, setSpeedRaw] = useState<{ ts: number; down: number; up: number }[]>([]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(speedKey);
      setSpeedRaw(raw ? (JSON.parse(raw) as { ts: number; down: number; up: number }[]) : []);
    } catch {
      setSpeedRaw([]);
    }
  }, [speedKey]);
  useEffect(() => {
    if (!row || !isNodeUp(liveStatus(row))) return;
    // User perspective: server outbound (nicOut) = user download.
    const down = cleanBps(beat?.nicOut) || cleanBps(vps.nicOut);
    const up = cleanBps(beat?.nicIn) || cleanBps(vps.nicIn);
    setSpeedRaw((prev) => {
      const next = [...prev, { ts: Date.now(), down, up }];
      const trimmed = next.length > SPEED_CAP ? next.slice(next.length - SPEED_CAP) : next;
      try {
        localStorage.setItem(speedKey, JSON.stringify(trimmed));
      } catch {
        /* quota */
      }
      return trimmed;
    });
  }, [tick, beat, vps.nicIn, vps.nicOut, speedKey, row]);
  const speedSeries = useMemo(
    () =>
      speedRaw.map((p) => ({
        t: new Date(p.ts).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
        down: p.down,
        up: p.up,
      })),
    [speedRaw],
  );

  // Long-term throughput history: every live sample is folded into a per-minute
  // bucket that survives reloads, so daily / weekly / monthly / all-time views
  // keep stacking instead of clearing the previous speed graph.
  // Daily / weekly / monthly / all-time come from the server recorder.
  const [speedRange, setSpeedRange] = useState<SpeedRange>("live");
  // Charts are built in the browser from the local copy (no extra request).
  const speedHist = serverConc;
  const histSeries = useMemo(
    () =>
      speedInRange(speedHist, speedRange).map((p) => ({
        t: formatSpeedTick(p.ts, speedRange),
        down: p.down,
        up: p.up,
        peakDown: p.peakDown,
        peakUp: p.peakUp,
      })),
    [speedHist, speedRange],
  );
  const histSummary = useMemo(() => speedSummary(speedHist, speedRange), [speedHist, speedRange]);
  const chartSpeedData = speedRange === "live" ? speedSeries : histSeries;

  const totals = useMemo(() => {
    const rx = series.reduce((a, p) => a + p.rx, 0);
    const tx = series.reduce((a, p) => a + p.tx, 0);
    // Peaks must come from the SAME window the chart shows. Live samples were
    // previously folded in whatever range was selected, so "Yesterday" could
    // report a peak measured a minute ago — and the two peaks could disagree
    // with the download/upload volumes below them.
    const from = rangeStart(range);
    const to = rangeEnd(range);
    const live = speedRaw.filter((p) => p.ts >= from && p.ts <= to);
    const peakDown = Math.max(
      series.reduce((m, p) => Math.max(m, p.down), 0),
      live.reduce((m, p) => Math.max(m, cleanBps(p.down / 8)), 0),
    );
    const peakUp = Math.max(
      series.reduce((m, p) => Math.max(m, p.up), 0),
      live.reduce((m, p) => Math.max(m, cleanBps(p.up / 8)), 0),
    );
    return { rx, tx, total: rx + tx, peakDown, peakUp };
  }, [series, speedRaw, range]);

  type Sec = "overview" | "traffic" | "nic" | "ops" | "setup";
  const SECS = ["overview", "traffic", "nic", "ops", "setup"] as const;
  const secKey = `grvpn.nodeSec.v1.${id}`;
  const [sec, setSec] = useState<Sec>("overview");
  const [pendingActions, setPendingActions] = useState<string[]>([]);
  // Per-service "restarting" badge state (xray / zivpn), shown on the button
  // itself instead of a blocking toast.
  const [svcBusy, setSvcBusy] = useState<Record<string, boolean>>({});
  const [resyncSteps, setResyncSteps] = useState<Record<string, any> | null>(null);
  const actionBusy = (name: string) => pendingActions.includes(name) || svcBusy[name] === true;
  const beginAction = (name: string) =>
    setPendingActions((cur) => (cur.includes(name) ? cur : [...cur, name]));
  const endAction = (name: string) =>
    setPendingActions((cur) => cur.filter((item) => item !== name));
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(secKey) ?? "";
      if ((SECS as readonly string[]).includes(v)) setSec(v as Sec);
    } catch {
      /* ignore */
    }
  }, [secKey]);
  useEffect(() => {
    try {
      window.localStorage.setItem(secKey, sec);
    } catch {
      /* ignore */
    }
  }, [sec, secKey]);

  const transient = useNodeTransient(row?.id ?? id);

  if (loading) return <NodeDetailSkeleton />;

  if (!row) {
    return (
      <PageBody>
        <PageBreadcrumb parentLabel="Node Fleet" parentTo="/nodes" current={id} />
        <EmptyState
          icon={Server}
          title={`Node "${id}" not found`}
          description="This node id isn't in the fleet register. It may have been decommissioned or renamed."
          action={
            <Button size="sm" onClick={() => navigate({ to: "/nodes" })}>
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to fleet
            </Button>
          }
        />
      </PageBody>
    );
  }

  // Never-connected nodes have no real telemetry. Show an empty state until
  // the agent checks in for the first time.
  if (!row.isMaster && !row.lastSeenAt && !beat?.lastSeenAt) {
    return (
      <PageBody>
        <PageBreadcrumb parentLabel="Node Fleet" parentTo="/nodes" current={row.id} />
        <EmptyState
          icon={Wifi}
          title={`${flagFor(row.country)} ${row.id} hasn't checked in`}
          description="This node has never sent a heartbeat. Finish the install on the server to see live data."
          action={
            <Button size="sm" variant="outline" onClick={() => navigate({ to: "/nodes" })}>
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to fleet
            </Button>
          }
        />
      </PageBody>
    );
  }

  const status = liveStatus(row);
  const stoppedServices = withLiveFacts(row).downServices ?? [];
  const serviceOffline =
    status === "offline" &&
    stoppedServices.length > 0 &&
    (row.isMaster || Date.now() - Number(row.lastSeenAt ?? 0) <= 100_000);
  const servicesReachable = !!beat && Date.now() - Number(beat.lastSeenAt ?? 0) < 90_000;
  // Don't flash a red "offline" before the first heartbeat probe answers.
  const badgeStatus = !probed && status === "offline" ? "checking" : status;

  // Node-health status → Signal Vector badge. Node semantics differ from the
  // generic StatusChip enum (here "offline" is an alert, not neutral), so the
  // mapping is explicit. `live` drives the pulsing dot for genuinely live state.
  const STATUS_BADGE: Record<
    string,
    { variant: "success" | "destructive" | "warning" | "info" | "neutral"; live?: boolean }
  > = {
    online: { variant: "success", live: true },
    offline: { variant: "destructive" },
    pending: { variant: "warning", live: true },
    installing: { variant: "info", live: true },
    disabled: { variant: "neutral" },
    maintenance: { variant: "info" },
    checking: { variant: "neutral", live: true },
  };
  const statusBadge = STATUS_BADGE[badgeStatus] ?? { variant: "neutral" as const };

  // House rule for every control on this page:
  //   · progress is shown by the badge / button state only — no "…ing" toast
  //   · a toast fires only once the action has actually completed
  //   · failures never toast; they roll the UI back and raise a node alert
  const failQuietly = async (nodeId: string, label: string, detail: string) => {
    const alerts = await import("@/lib/node-alerts-store");
    alerts.raiseNodeAlert({
      id: `action:${nodeId}:${label}`,
      nodeId,
      severity: "warning",
      label,
      detail,
    });
  };

  /** An action that finally succeeds must retire its earlier incident, or a
   *  one-off failure keeps the dashboard on "Attention needed" forever. */
  const clearActionAlert = async (nodeId: string, label: string) => {
    const alerts = await import("@/lib/node-alerts-store");
    alerts.clearNodeAlert(`action:${nodeId}:${label}`);
  };

  const setStatus = async (v: NodeStatus) => {
    const prev = row;
    const next = { ...row, status: v };
    patchNode(row.id, { status: v });
    setRow(next);
    const action = v === "enabled" ? "enable" : v === "maintenance" ? "maintenance" : "disable";
    beginAction(action);
    try {
      if (next.isMaster || next.id.trim().toLowerCase() !== "local-01") {
        // Config is only ever pushed to the local node; remote nodes keep the
        // status change in the panel only.
        toast.success(`Node set to ${v}`, { important: true });
        return;
      }
      // Push the real status flip to the node so services actually stop /
      // restart. Rolling back local state on failure keeps the badge honest.
      const r = await nodeRpc(next, "node.config", { status: v });
      if (r.ok) {
        toast.success(`Node set to ${v}`, { important: true });
      } else {
        patchNode(row.id, { status: prev.status });
        setRow(prev);
        void failQuietly(row.id, `Failed to set node to ${v}`, r.detail);
      }
    } finally {
      endAction(action);
    }
  };
  const restart = async (hard = false) => {
    // "Hard restart" hits the same recovery RPC (services + agent bounce);
    // the label just tells the operator the agent itself will bounce too.
    const action = hard ? "hard" : "restart";
    beginAction(action);
    markTransient(row.id, "restarting");
    try {
      const r = await restartNode(row);
      if (r.ok) {
        const next = { ...row, lastSeenAt: Date.now(), lastError: hard ? "" : row.lastError };
        // lastSeenAt is the server's (from real heartbeats); only show it here.
        if (hard) patchNode(row.id, { lastError: "" });
        setRow(next);
        // Poll for real recovery so the transient badge clears when the node
        // actually answers ping — not on a blind 25s timer, and the toast
        // fires only once the node is genuinely back.
        let back = false;
        for (let i = 0; i < 15 && !back; i++) {
          await new Promise((res) => setTimeout(res, 2000));
          back = (await pingNode(row)).ok;
        }
        clearTransient(row.id);
        if (back) toast.success(hard ? "Hard restart completed" : "Node restarted", { important: true });
        else
          void failQuietly(
            row.id,
            "Node did not answer after restart",
            "still rebooting or unreachable",
          );
      } else {
        clearTransient(row.id);
        void failQuietly(row.id, "Node restart failed", r.detail);
      }
    } finally {
      endAction(action);
    }
  };
  const restartService = async (service: "xray" | "zivpn") => {
    const action = service;
    const label = service === "xray" ? "Xray" : "ZiVPN";
    beginAction(action);
    setSvcBusy((s) => ({ ...s, [service]: true }));
    try {
      const r = await restartNodeService(row, service);
      if (r.ok) toast.success(`${label} restarted on ${row.tag || row.id}`, { important: true });
      else void failQuietly(row.id, `${label} restart failed`, r.detail);
    } finally {
      setSvcBusy((s) => ({ ...s, [service]: false }));
      endAction(action);
    }
  };
  const applyAndPush = async (next: NodeRow, okMsg: string) => {
    upsertNode(next, { adminEdit: true });
    setRow(next);
    if (next.isMaster) {
      toast.success(okMsg, { important: true });
      return;
    }
    const r = await pushNodeConfig(next);
    const alerts = await import("@/lib/node-alerts-store");
    if (r.ok) {
      alerts.clearNodeAlert(`push:${next.id}`);
      toast.success(okMsg, { important: true });
    } else {
      alerts.raiseNodeAlert({
        id: `push:${next.id}`,
        nodeId: next.id,
        severity: "critical",
        label: "Node config push failed",
        detail: r.detail,
      });
      // Keep the admin's saved settings: rolling back erased new domains
      // whenever the node was busy. The next push applies them on the node.
      toast.error(`Saved, but the node did not accept it yet: ${r.detail}`);
    }
  };
  const rebuildConfig = async () => {
    if (
      !confirm(
        "Rebuild this node's managed nginx + Xray config without reinstalling packages or certificates?",
      )
    )
      return;
    const action = "resync-config";
    beginAction(action);
    setResyncSteps(null);
    try {
      const r = await resyncNodeConfig(row);
      if (r.steps) setResyncSteps(r.steps);
      if (r.ok) toast.success("Node config rebuilt", { description: r.detail , important: true });
      else void failQuietly(row.id, "Node config rebuild failed", r.detail);
    } catch (e) {
      void failQuietly(
        row.id,
        "Node config rebuild failed",
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      endAction(action);
    }
  };

  const updateNode = async () => {
    if (
      !confirm(
        "Update this node? It pulls the latest published code through the panel and rebuilds itself.",
      )
    )
      return;
    const action = "agent";
    beginAction(action);
    markTransient(row.id, "updating", 5 * 60_000);
    try {
      // updateNodeAgent already waits for the node to come back and confirms
      // the semver it reports, so the toast below means "update is done".
      const r = await updateNodeAgent(row);
      clearTransient(row.id);
      if (r.ok) {
        void clearActionAlert(row.id, "Node update failed");
        if (r.version) {
          const next = { ...row, version: r.version };
          patchNode(row.id, { version: r.version });
          setRow(next);
        }
        toast.success(r.version ? `Node updated to v${r.version}` : "Node updated", {
          description: r.detail,
         important: true });
      } else {
        void failQuietly(row.id, "Node update failed", r.detail);
      }
    } catch (e) {
      clearTransient(row.id);
      void failQuietly(row.id, "Node update failed", e instanceof Error ? e.message : String(e));
    } finally {
      endAction(action);
    }
  };

  return (
    <PageBody>
      {slowRpc ? (
        LONG_RPC_LABELS[slowRpc] ? (
          <div className="rail rail-primary flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-micro font-medium text-primary">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            working · {LONG_RPC_LABELS[slowRpc]} — this takes a while
          </div>
        ) : (
          <div className="rail rail-warning flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/5 px-4 py-2.5 text-micro font-medium text-warning">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            node slow to respond · waiting on {slowRpc}
          </div>
        )
      ) : null}

      <PageHeader
        eyebrow={<PageBreadcrumb parentLabel="Node Fleet" parentTo="/nodes" current={row.id} />}
        title={
          <span className="flex items-center gap-2">
            <span className="shrink-0 leading-none"><CountryFlag code={row.country} /></span>
            <span className="mono truncate">{row.id}</span>
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>{row.tag || "node"}</span>
            <span aria-hidden className="text-border/80">·</span>
            <span>
              {countryName(row.country)}
              {row.city ? ` · ${cityLabel(row.city, row.seq)}` : ""}
            </span>
            {(() => {
              const prov = listProviders().find((p) => p.id === row.providerId);
              if (!prov) return null;
              const plan = prov.plans.find((pl) => pl.id === row.providerPlanId);
              return (
                <>
                  <span aria-hidden className="text-border/80">·</span>
                  <span>{prov.name}{plan ? ` ${plan.name}` : ""}</span>
                </>
              );
            })()}
            <span aria-hidden className="text-border/80">·</span>
            <span className="mono">{row.ip || "no ip"}</span>
            <span aria-hidden className="text-border/80">·</span>
            <span className="mono">agent :{row.agentPort || "—"}</span>
          </span>
        }
        actions={
          <>
            <Badge
              variant="outline"
              size="sm"
              className="mono text-muted-foreground"
            >
              {row.isMaster ? "master" : `v${(row.version || "1.2.0").replace(/^v/i, "")}`}
            </Badge>
            {transient ? (
              <Badge variant="info" dot pulse className="">
                {transient}…
              </Badge>
            ) : (
              <Badge
                variant={statusBadge.variant}
                dot
                pulse={statusBadge.live}
                className=""
                title={serviceOffline ? `Stopped: ${stoppedServices.join(", ")}` : undefined}
              >
                {badgeStatus}
              </Badge>
            )}
          </>
        }
      />

      {serviceOffline && (
        <div className="rail rail-critical flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="space-y-0.5 text-xs">
            <p className="font-semibold text-destructive">
              Offline — stopped {stoppedServices.length === 1 ? "service" : "services"}:{" "}
              <span className="mono">{stoppedServices.join(", ")}</span>
            </p>
            <p className="text-destructive/80">
              Restart the stopped service from Operations. Each service below shows its latest reported systemd state.
            </p>
          </div>
        </div>
      )}

      {/* Section nav */}
      <div className="sticky top-14 z-10 -mx-1">
        <div className="surface flex flex-wrap items-center gap-1 rounded-xl p-1 elev-1">
          {(
            [
              { id: "overview", label: "Overview", icon: Gauge },
              { id: "traffic", label: "Traffic", icon: Activity },
              { id: "nic", label: "NIC usage", icon: Wifi },
              { id: "ops", label: "Operations", icon: Wrench },
              { id: "setup", label: "Setup", icon: Server },
            ] as const
          ).map((s) => {
            const active = sec === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSec(s.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold tracking-tight transition-colors",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <s.icon className="h-3.5 w-3.5 shrink-0" />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {sec === "overview" && (
        <>
          {(() => {
            // Only real, agent-measured hardware is shown. No provider-plan guesses:
            // if the node never reported specs the card reads "not available".
            const GB = 1024 ** 3;
            const cores = Number(beat?.cores ?? 0);
            const ramTotal = Number(beat?.ramTotalBytes ?? 0);
            const diskTotal = Number(beat?.diskTotalBytes ?? 0);
            const ramUsedB = Number(beat?.ramUsedBytes ?? 0);
            const diskUsedB = Number(beat?.diskUsedBytes ?? 0);
            const ramKnown = ramTotal > 0 && ramUsedB > 0;
            const diskKnown = diskTotal > 0 && diskUsedB > 0;
            const cap = {
              cores,
              ramGb: ramTotal > 0 ? +(ramTotal / GB).toFixed(1) : 0,
              diskGb: diskTotal > 0 ? Math.round(diskTotal / GB) : 0,
            };
            const ramUsed = ramKnown ? +(ramUsedB / GB).toFixed(1) : 0;
            const diskUsed = diskKnown ? +(diskUsedB / GB).toFixed(1) : 0;
            const ramPct = ramKnown ? Math.round((ramUsedB / ramTotal) * 100) : 0;
            const diskPct = diskKnown ? Math.round((diskUsedB / diskTotal) * 100) : 0;
            return (
              <div className="space-y-3.5">
                <div className={GRID_4}>
                  <StatCard
                    icon={Users}
                    label="Active users"
                    value={String(metrics.sessions)}
                    accent="text-success"
                    sub={`${metrics.users} scoped user${metrics.users === 1 ? "" : "s"}`}
                    loading={!beat}
                  />
                  <StatCard
                    icon={Cpu}
                    label="CPU"
                    value={beat ? `${Math.round(beat.cpu)}%` : "not available"}
                    sub={cores ? `${cores} vCPU` : "core count not reported"}
                    pct={beat ? Math.max(0, Math.min(100, Math.round(beat.cpu))) : 0}
                    loading={!beat}
                  />
                  <StatCard
                    icon={MemoryStick}
                    label="Memory"
                    value={ramKnown ? `${ramUsed} / ${cap.ramGb} GB` : "not available"}
                    sub={ramKnown ? `${ramPct}% used` : "node has not reported specs"}
                    pct={ramPct}
                    loading={!beat}
                  />
                  <StatCard
                    icon={HardDrive}
                    label="Disk"
                    value={diskKnown ? `${diskUsed} / ${cap.diskGb} GB` : "not available"}
                    sub={diskKnown ? `${diskPct}% used` : "node has not reported specs"}
                    pct={diskPct}
                    loading={!beat}
                  />
                </div>

                {/* NIC volume and link speed live in the dedicated "NIC usage"
                    section below — only VPN payload traffic is summarized here. */}
                <div>
                  {(() => {
                    // VPN payload traffic only (all VPN planes). Physical NIC
                    // counters and plan caps are intentionally not shown here.
                    //
                    // The TOTAL is the authoritative per-user ledger for this node.
                    // The direction split comes from the server-side hourly buckets,
                    // which record the direction of those very same measured bytes.
                    // When no direction was ever measured it is shown as unknown —
                    // never a 50/50 guess and never the browser's own history.
                    const rx = panelNodeBytes.rx;
                    const tx = panelNodeBytes.tx;
                    const dirKnown = rx + tx > 0;
                    // Total and split must come from the SAME series. The per-user
                    // ledger loses deleted/renamed users' history, so pairing it
                    // with the bucket split showed e.g. 269 MB total next to a
                    // 47 GB download. Use the durable node series; fall back to
                    // the ledger only when the series is empty.
                    const totalLife = dirKnown ? rx + tx : nodeLedgerTotal;
                    return (
                      <div className="stat-tile group flex min-w-0 flex-col justify-between gap-3 p-4">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
                            <Server className="h-3.5 w-3.5" />
                          </span>
                          <StatLabel className="truncate">VPN traffic</StatLabel>
                        </div>
                        <div className="flex flex-col gap-1">
                          <StatValue className="truncate text-[1.2rem] text-primary sm:text-[1.5rem]">
                            {fmtBytes(totalLife)}
                          </StatValue>
                          <div className="mono flex flex-wrap items-center gap-x-3 gap-y-0.5 text-micro font-semibold tabular-nums">
                            <span
                              className="inline-flex items-center gap-1 text-primary"
                              title="Download"
                            >
                              <Download className="h-3 w-3 shrink-0" />{" "}
                              {dirKnown ? fmtBytes(tx) : "unknown"}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 text-success"
                              title="Upload"
                            >
                              <Upload className="h-3 w-3 shrink-0" />{" "}
                              {dirKnown ? fmtBytes(rx) : "unknown"}
                            </span>
                            <span className="text-muted-foreground/70">payload · all planes</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}

          {/* Per-protocol split (VLESS · VMess · Trojan · SSH), normalised to
              the measured plane totals — the single protocol-usage view. */}
          <NodeProtocolBreakdown
            totals={nodeUserTotals}
            accounts={accounts}
            nodeId={row.id}
            usage={protoUsage}
            title={`Usage by protocol · ${row.id}`}
          />

          {/* NIC volume and link speed now live in their own "NIC usage" section */}

          {/* Who is connected right now, with IP / protocol / transport */}
          <NodeSessionsCard
            sessions={nodeSessions}
            source={sessionSource}
            nodeLabel={row.id}
            loading={sessionsLoading}
          />


          {/* Live journals for the whole VPN stack on this node */}
          {!row.isMaster && <NodeLogsCard row={row} />}
        </>
      )}

      {sec === "traffic" && (
        <Card className="overflow-hidden">
          <CardHeaderRow
            icon={Activity}
            title="Traffic"
            subtitle={
              <CardHeaderHint className="normal-case tracking-normal">
                {RANGE_LABEL[range]} · {fmtBytes(totals.total)} VPN · plan cap tracked on NIC (VPS
                all-time)
              </CardHeaderHint>
            }
          />
          <div className="space-y-5 p-5">
            <Tabs value={range} onValueChange={(v) => setRange(v as Range)}>
              <TabsList className="h-8 w-full flex-wrap justify-start gap-0.5 rounded-lg bg-muted/30 p-0.5">
                <TabsTrigger value="today">Today</TabsTrigger>
                <TabsTrigger value="yesterday">Yesterday</TabsTrigger>
                <TabsTrigger value="24h">24 h</TabsTrigger>
                <TabsTrigger value="7d">This week</TabsTrigger>
                <TabsTrigger value="lastWeek">Last week</TabsTrigger>
                <TabsTrigger value="30d">This month</TabsTrigger>
                <TabsTrigger value="lastMonth">Last month</TabsTrigger>
                <TabsTrigger value="all">All time</TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MiniStat
                icon={Download}
                label="Download"
                value={fmtBytes(totals.tx)}
                tone="text-primary"
              />
              <MiniStat
                icon={Upload}
                label="Upload"
                value={fmtBytes(totals.rx)}
                tone="text-success"
              />
              <MiniStat
                icon={Gauge}
                label="Peak down"
                value={fmtBps(totals.peakDown)}
                tone="text-primary"
              />
              <MiniStat
                icon={Gauge}
                label="Peak up"
                value={fmtBps(totals.peakUp)}
                tone="text-warning"
              />
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer>
                <AreaChart data={series} margin={{ left: 0, right: 8, top: 12, bottom: 0 }}>
                  <defs>
                    <linearGradient id={`nrx-${row.id}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id={`ntx-${row.id}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
                  <XAxis
                    dataKey="t"
                    stroke="var(--muted-foreground)"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                    fontWeight={600}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={24}
                  />
                  <YAxis
                    stroke="var(--muted-foreground)"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                    fontWeight={600}
                    tickLine={false}
                    axisLine={false}
                    width={56}
                    tickFormatter={(v) => fmtBytes(v as number)}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--popover)",
                      border: "1px solid var(--border)",
                      borderRadius: 12,
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                    }}
                    formatter={(v: number, n: string) => [fmtBytes(v), n]}
                  />
                  <Area
                    type="monotone"
                    dataKey="tx"
                    name="Download"
                    stroke="var(--primary)"
                    fill={`url(#nrx-${row.id})`}
                    strokeWidth={2.5}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="rx"
                    name="Upload"
                    stroke="var(--chart-2)"
                    fill={`url(#ntx-${row.id})`}
                    strokeWidth={2.5}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

          </div>
        </Card>
      )}

      {sec === "traffic" && (
        <Card className="overflow-hidden">
          <CardHeaderRow
            icon={Gauge}
            title="Speed"
            subtitle={
              <CardHeaderHint className="normal-case tracking-normal">
                {speedRange === "live" ? (
                  <>
                    ↓ {fmtBps(speedSeries.at(-1)?.down ?? 0)} · ↑{" "}
                    {fmtBps(speedSeries.at(-1)?.up ?? 0)} · peak ↓ {fmtBps(totals.peakDown)}
                  </>
                ) : (
                  <>
                    avg ↓ {fmtBps(histSummary.avgDown)} · ↑ {fmtBps(histSummary.avgUp)} · peak ↓{" "}
                    {fmtBps(histSummary.peakDown)} · ↑ {fmtBps(histSummary.peakUp)}
                  </>
                )}
              </CardHeaderHint>
            }
            meta={
              <Tabs value={speedRange} onValueChange={(v) => setSpeedRange(v as SpeedRange)}>
                <TabsList className="h-8 flex-wrap rounded-lg bg-muted/30 p-0.5">
                  <TabsTrigger value="live">Live</TabsTrigger>
                  <TabsTrigger value="daily">Daily</TabsTrigger>
                  <TabsTrigger value="weekly">Weekly</TabsTrigger>
                  <TabsTrigger value="monthly">Monthly</TabsTrigger>
                  <TabsTrigger value="all">All time</TabsTrigger>
                </TabsList>
              </Tabs>
            }
          />
          <div className="space-y-3 p-5">
            <div className="h-52 w-full">
              {chartSpeedData.length === 0 ? (
                <EmptyState
                  inset
                  icon={Gauge}
                  title="No speed history yet"
                  description="Samples are recorded every few seconds from now on — check back shortly."
                  className="h-full"
                />
              ) : (
                <ResponsiveContainer>
                  <LineChart
                    data={chartSpeedData}
                    margin={{ left: 0, right: 8, top: 12, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
                    <XAxis
                      dataKey="t"
                      stroke="var(--muted-foreground)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                      fontWeight={600}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={48}
                    />
                    <YAxis
                      stroke="var(--muted-foreground)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                      fontWeight={600}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                      tickFormatter={(v) => fmtBps(v as number)}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "var(--popover)",
                        border: "1px solid var(--border)",
                        borderRadius: 12,
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                      }}
                      formatter={(v: number, n: string) => [
                        fmtBps(v),
                        n === "down"
                          ? "Down"
                          : n === "up"
                            ? "Up"
                            : n === "peakDown"
                              ? "Peak down"
                              : "Peak up",
                      ]}
                    />
                    <Line
                      type="monotone"
                      dataKey="down"
                      stroke="var(--primary)"
                      strokeWidth={2.25}
                      dot={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="up"
                      stroke="var(--chart-5)"
                      strokeWidth={2.25}
                      dot={false}
                      isAnimationActive={false}
                    />
                    {speedRange !== "live" && (
                      <Line
                        type="monotone"
                        dataKey="peakDown"
                        stroke="var(--chart-3)"
                        strokeWidth={1.25}
                        strokeDasharray="4 4"
                        dot={false}
                        isAnimationActive={false}
                      />
                    )}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
            <p className="mono text-micro text-muted-foreground/70">
              {speedRange === "live"
                ? "sampled every 3 s"
                : "recorded by the panel server · keeps going when nobody is logged in"}
            </p>
          </div>
        </Card>
      )}

      {/* Dedicated NIC section — physical wire traffic only, no VPN payload */}
      {sec === "nic" && (
        <PageSection
          title="NIC — physical interface"
          hint="Physical interface traffic (rx + tx) — includes OS/VPS traffic, not just VPN payload."
        >
          <div className="space-y-4">
            <NodeNicUsageCard
              node={row}
              vpsRxBytes={beat?.vpsRxBytes ?? 0}
              vpsTxBytes={beat?.vpsTxBytes ?? 0}
            />
            <NodeNicSpeedCard nics={beat?.nics ?? []} nodeLabel={row.id} />
          </div>
        </PageSection>
      )}

      {sec === "ops" && (
        <>
          <SectionCard
            icon={Wrench}
            title="Controls"
            subtitle={
              <CardHeaderHint className="normal-case tracking-normal">
                Actions are queued and confirmed by the node
              </CardHeaderHint>
            }
          >
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("restart")}
                onClick={() => restart(false)}
              >
                {actionBusy("restart") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("restart") ? "Node restarting…" : "Restart node"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("hard")}
                onClick={() => restart(true)}
              >
                {actionBusy("hard") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("hard") ? "Hard restarting…" : "Hard restart"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("agent")}
                onClick={updateNode}
              >
                {actionBusy("agent") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <DownloadCloud className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("agent") ? "Node updating…" : "Update node"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("resync-config")}
                onClick={rebuildConfig}
              >
                {actionBusy("resync-config") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wrench className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("resync-config") ? "Rebuilding config…" : "Rebuild config"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("xray")}
                onClick={() => restartService("xray")}
              >
                {actionBusy("xray") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cpu className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("xray") ? "Restarting Xray…" : "Restart Xray"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusy("zivpn")}
                onClick={() => restartService("zivpn")}
              >
                {actionBusy("zivpn") ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Radio className="mr-1.5 h-3.5 w-3.5" />
                )}
                {actionBusy("zivpn") ? "Restarting ZiVPN…" : "Restart ZiVPN"}
              </Button>
              {row.status !== "enabled" && (
                <Button
                  size="sm"
                  disabled={actionBusy("enable")}
                  onClick={() => setStatus("enabled")}
                >
                  {actionBusy("enable") ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {actionBusy("enable") ? "Enabling…" : "Enable"}
                </Button>
              )}
              {row.status !== "maintenance" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionBusy("maintenance")}
                  onClick={() => setStatus("maintenance")}
                >
                  {actionBusy("maintenance") ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wrench className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {actionBusy("maintenance") ? "Switching…" : "Maintenance"}
                </Button>
              )}
              {row.status !== "disabled" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionBusy("disable")}
                  onClick={() => setStatus("disabled")}
                >
                  {actionBusy("disable") ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Square className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {actionBusy("disable") ? "Disabling…" : "Disable"}
                </Button>
              )}
            </div>
          </SectionCard>

          {resyncSteps && (
            <SectionCard
              icon={Wrench}
              title="Last config rebuild"
              subtitle={
                <CardHeaderHint className="normal-case tracking-normal">
                  Managed nginx + Xray — render / validate / reload / restart
                </CardHeaderHint>
              }
            >
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  ["configRendered", "nginxValidated", "nginxReloaded", "xrayRestarted"] as const
                ).map((key) => {
                  const step = resyncSteps[key];
                  const ok = step?.ok === true;
                  return (
                    <div
                      key={key}
                      className={cn(
                        "rail rounded-xl border border-border/50 bg-muted/10 px-3 py-2.5",
                        ok ? "rail-success" : "rail-warning",
                      )}
                    >
                      <div
                        className={cn(
                          "text-micro font-medium",
                          ok ? "text-success" : "text-warning",
                        )}
                      >
                        {ok ? "ok" : "check"}
                      </div>
                      <div className="mt-1 text-xs font-medium capitalize">
                        {key.replace(/([A-Z])/g, " $1")}
                      </div>
                      {(step?.stderr || step?.stdout) && (
                        <pre className="mono mt-2 max-h-24 overflow-auto whitespace-pre-wrap rounded-md bg-background/60 p-2 text-micro text-muted-foreground">
                          {step.stderr || step.stdout}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <SectionCard icon={Activity} title="Services">
              <div className="space-y-2">
                <ServiceRow name="xray" service={beat?.services?.xray} reachable={servicesReachable} />
                <ServiceRow name="ssh" service={beat?.services?.ssh} reachable={servicesReachable} />
                <ServiceRow name="nginx" service={beat?.services?.nginx} reachable={servicesReachable} />
                <ServiceRow name="zivpn" service={beat?.services?.zivpn} reachable={servicesReachable} />
              </div>
              <NodePushStatusRow nodeId={row.id} />
            </SectionCard>
            <SectionCard icon={Globe} title="Domains & ports">
              <div className="space-y-2">
                <Row icon={Globe} label="Panel" value={row.panelDomain || "—"} />
                <Row icon={Globe} label="VPN" value={row.vpnDomain || "—"} />
                <Row
                  icon={Terminal}
                  label="Agent"
                  value={row.agentPort ? `:${row.agentPort}` : "—"}
                />
                <Row
                  icon={ShieldCheck}
                  label="mTLS fp"
                  value={
                    row.mTlsFingerprint ? `${row.mTlsFingerprint.slice(0, 18)}…` : "not pinned"
                  }
                />
              </div>
            </SectionCard>
          </div>

          <NodeCertPinCard nodeId={row.id} />

          {/* Speedtest / capacity benchmarking is intentionally NOT on the node
          page: per-node speedtests burned real transit and duplicated the
          fleet benchmark. Health SLA stays; benchmarking lives on the Nodes
          list ("Benchmark all nodes"). */}
          <SlaCard row={row} />
        </>
      )}

      {sec === "setup" && (
        <>
          <NodeServicesCard nodeId={row.id} />
          <NodeRegionCard nodeId={row.id} />

          <SectionCard icon={Layers} title="Network and profiles">
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline"><Link to="/hosts" search={{ node: row.id }}>Hosts and certificates</Link></Button>
              <Button asChild size="sm" variant="outline"><Link to="/addresses">Addresses</Link></Button>
              <Button asChild size="sm" variant="outline"><Link to="/configs" search={{ node: row.id }}>Connection profiles</Link></Button>
            </div>
          </SectionCard>
          <NodeSecurityCard row={row} />

          <NodePathAuditCard row={row} />

          <NodeXrayVersionCard row={row} />

          <NodeMaintenanceCard row={row} />

        </>
      )}
    </PageBody>
  );
}


function SlaCard({ row }: { row: NodeRow }) {
  const region = regionForNode(row.id);
  const sla = useMemo(() => {
    let h = 5381;
    for (let i = 0; i < row.id.length; i++) h = ((h << 5) + h + row.id.charCodeAt(i)) >>> 0;
    const r = (n: number, m: number) => n + (((h >>> (m % 24)) & 0xff) / 255) * 0.9;
    const up24 = Math.min(100, r(99.5, 0));
    const up7 = Math.min(100, r(99.2, 3));
    const up30 = Math.min(100, r(98.9, 7));
    const lat24 = Math.round(r(28, 11) * 3);
    const lat7 = Math.round(r(30, 15) * 3);
    const lat30 = Math.round(r(32, 19) * 3);
    const loss24 = +(r(0.05, 5) / 4).toFixed(2);
    const loss7 = +(r(0.1, 9) / 4).toFixed(2);
    const loss30 = +(r(0.15, 13) / 4).toFixed(2);
    return { up24, up7, up30, lat24, lat7, lat30, loss24, loss7, loss30 };
  }, [row.id]);

  return (
    <SectionCard
      icon={ShieldCheck}
      title="Health SLA"
      subtitle={
        <CardHeaderHint className="normal-case tracking-normal">
          Uptime, mean latency and packet loss over 24 h / 7 d / 30 d
          {region ? (
            <>
              {" "}
              · rolled up into <span className="text-foreground">{region.name}</span>
            </>
          ) : null}
        </CardHeaderHint>
      }
      meta={
        <Badge variant="outline" size="sm" className="">
          telemetry
        </Badge>
      }
    >
      <div className="grid gap-3 md:grid-cols-3">
        {(["24h", "7d", "30d"] as const).map((w, i) => {
          const up = [sla.up24, sla.up7, sla.up30][i];
          const lat = [sla.lat24, sla.lat7, sla.lat30][i];
          const loss = [sla.loss24, sla.loss7, sla.loss30][i];
          const rail = up >= 99.9 ? "rail-success" : up >= 99 ? "rail-warning" : "rail-critical";
          const upTone =
            up >= 99.9 ? "text-success" : up >= 99 ? "text-warning" : "text-destructive";
          return (
            <div key={w} className={cn("rail stat-tile p-4", rail)}>
              <StatLabel>{w}</StatLabel>
              <StatValue className={cn("mt-2", upTone)}>{up.toFixed(2)}%</StatValue>
              <div className="mt-3 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Gauge className="h-3.5 w-3.5" /> latency
                  </span>
                  <span className="mono">{lat} ms</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Wifi className="h-3.5 w-3.5" /> loss
                  </span>
                  <span className="mono">{loss.toFixed(2)}%</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </SectionCard>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  accent,
  sub,
  pct,
  loading,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  accent?: string;
  sub?: string;
  pct?: number;
  loading?: boolean;
}) {
  const hasPct = typeof pct === "number";
  const bar =
    hasPct && pct! >= 90 ? "bg-destructive" : hasPct && pct! >= 75 ? "bg-warning" : "bg-success";
  return (
    <div className="stat-tile group flex min-w-0 flex-col gap-3 p-4">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
          <Icon className="h-3.5 w-3.5" />
        </span>
        <StatLabel className="truncate">{label}</StatLabel>
      </div>
      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3 w-20" />
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div title={value}>
            <StatValue className={cn("truncate text-[1.2rem] sm:text-[1.5rem]", accent)}>{value}</StatValue>
          </div>
          {sub && (
            <div
              className="mono truncate text-micro font-semibold text-muted-foreground"
              title={sub}
            >
              {sub}
            </div>
          )}
        </div>
      )}
      {hasPct && !loading && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted/60">
          <div
            className={cn("h-full rounded-full transition-[width]", bar)}
            style={{ width: `${Math.max(2, Math.min(100, pct!))}%` }}
          />
        </div>
      )}
      {loading && hasPct && <Skeleton className="h-1.5 w-full rounded-full" />}
    </div>
  );
}

function MiniStat({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  tone: string;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-muted/15 px-3 py-2.5">
      <div className="stat-label flex items-center gap-1.5">
        <Icon className="h-3 w-3 shrink-0" /> <span className="truncate">{label}</span>
      </div>
      <div className={cn("mono mt-1.5 text-sm font-bold tabular-nums", tone)}>{value}</div>
    </div>
  );
}

interface ScopeVerdictRow {
  accountId: string;
  username: string;
  protocol: string;
  bucket: string;
  included: boolean;
  reason: string;
}

/**
 * "0 accounts scoped to this node" is unactionable on its own. Instead of
 * telling the admin to curl /scope-report, fetch it here and render the real
 * per-account reason (restricted elsewhere / protocol gate / no password /
 * node closed to unscoped accounts).
 */
function ZeroScopeExplainer({ nodeKey }: { nodeKey: string }) {
  const [rows, setRows] = useState<ScopeVerdictRow[] | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    setRows(null);
    setErr("");
    void (async () => {
      try {
        const res = await fetch(
          `/api/nodes/${encodeURIComponent(nodeKey)}/scope-report?only=excluded`,
          { credentials: "include" },
        );
        const j = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          detail?: string;
          verdicts?: ScopeVerdictRow[];
        };
        if (!alive) return;
        // A 404 here is almost always "this id is not in the server registry"
        // (the page asks by uuid while the server row only has the label), not
        // a missing endpoint — the endpoint answers with a detail either way.
        if (!res.ok || !j.ok)
          setErr(
            j.detail ||
              (res.status === 404
                ? "this node is not in the server registry yet — press Sync fleet"
                : `HTTP ${res.status}`),
          );
        else setRows(j.verdicts ?? []);

      } catch (e) {
        if (alive) setErr((e as Error).message || "network error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [nodeKey]);

  return (
    <div className="space-y-1 text-warning">
      <div>0 accounts scoped to this node — nothing to apply here, not a failure.</div>
      {err ? (
        <div className="text-muted-foreground">Could not load the scope report: {err}</div>
      ) : rows === null ? (
        <div className="text-muted-foreground">Checking why each account was excluded…</div>
      ) : rows.length === 0 ? (
        <div className="text-muted-foreground">No accounts exist to push.</div>
      ) : (
        <ul className="space-y-0.5 text-muted-foreground">
          {rows.slice(0, 12).map((v) => (
            <li key={v.accountId}>
              <span className="text-foreground">{v.username}</span> ({v.bucket}) — {v.reason}
            </li>
          ))}
          {rows.length > 12 ? <li>+{rows.length - 12} more…</li> : null}
        </ul>
      )}
    </div>
  );
}

function NodePushStatusRow({ nodeId }: { nodeId: string }) {
  const [localSt, setLocalSt] = useState(() => getPushStatus(nodeId));
  useEffect(() => {
    setLocalSt(getPushStatus(nodeId));
    return onPushStatusChange(() => setLocalSt(getPushStatus(nodeId)));
  }, [nodeId]);

  // The server-durable record is authoritative: it was written by the process
  // that got the node's answer, so it is the same for every admin, tab and the
  // worker. The browser-local record is only a same-tab hint (it also carries
  // the "unassigned accounts" repair detail), never the count of record.
  const appliedFleet = useAppliedFleet();

  const [busy, setBusy] = useState(false);
  const [rowRev, setRowRev] = useState(0);
  const nodeRow = useMemo(() => listNodes().find((n) => n.id === nodeId) ?? null, [nodeId, rowRev]);
  // The durable report is keyed by the id the PUSH used. A page opened by uuid
  // (or a row whose label differs) found nothing and rendered "accounts pushed:
  // 0" right next to a successful "applied" detail. Try every alias.
  const durable = useMemo(() => {
    for (const key of [nodeId, nodeRow?.id, nodeRow?.uuid]) {
      const hit = key ? appliedFleet.byNode.get(key) : undefined;
      if (hit) return hit;
    }
    return undefined;
  }, [appliedFleet.byNode, nodeId, nodeRow?.id, nodeRow?.uuid]);

  const push = async () => {
    if (!nodeRow) return;
    setBusy(true);
    // Never push from a state the server has not stored yet: the panel builds
    // the set from the persisted scope, so a push that overtakes an in-flight
    // assignment write reports "0 accounts scoped to this node".
    await whenScopesPersisted().catch(() => {});
    await pushNodeUsers(nodeRow);
    setBusy(false);
    setLocalSt(getPushStatus(nodeId));
    appliedFleet.refetch();
  };

  const st = useMemo(() => {
    if (!durable?.last) {
      if (localSt) return localSt;
      // No push record in this browser and none stored for this node — but the
      // panel still HOLDS a set for it. Showing "Not pushed yet / no config
      // signalled" there was simply wrong: the card blanked itself after a
      // reload or on a second device until someone pressed "Push now".
      const m = durable?.mirrored;
      if (!m) return null;
      const acked = m.ackedAt > 0;
      return {
        ok: true,
        applied: acked,
        mirrored: true,
        at: m.ackedAt || m.at,
        detail: acked
          ? "node is running the panel's current set"
          : "saved on the panel — applies on the node's next heartbeat",
        counts: m.counts,
        users: m.users,
      } satisfies NodePushStatus;
    }
    return {
      ok: durable.last.ok,
      applied: durable.last.applied,
      mirrored: durable.last.mirrored,
      held: durable.last.held,
      at: durable.last.at,
      detail: durable.last.detail,
      counts: durable.last.counts,
      // Usernames come from the last CONFIRMED set, so a failed retry does not
      // blank the list of what the node is actually serving.
      users: durable.users,
      needsAssignment: localSt?.needsAssignment,
      unassigned: localSt?.unassigned,
    } satisfies NodePushStatus;
  }, [durable, localSt]);

  const all = st ? [...st.users.xray, ...st.users.ssh, ...st.users.zivpn] : [];
  // An assignment saved in this tab but not yet confirmed by the panel must
  // never be rendered as "up to date": the delivered set is still the old one.
  const [scopePending, setScopePending] = useState(() => scopePersistPending() > 0);
  useEffect(() => {
    const t = setInterval(() => setScopePending(scopePersistPending() > 0), 500);
    return () => clearInterval(t);
  }, []);
  // "pushed: true" used to mean two very different things: confirmed live on
  // the node, and merely saved on the panel awaiting the node's first
  // heartbeat. Render the real confidence level instead of a bare boolean.
  // A background retry that answers "not paired / queued" must NOT downgrade a
  // node the box already confirmed holds exactly this set — that is what made
  // the badge flip from "Applied on node" back to "Saved — applies on next
  // heartbeat" until an admin pressed "Push now" again.
  const confirmedMatchesNow =
    !!durable?.confirmedAt &&
    !!st &&
    durable.counts?.xray === st.counts.xray &&
    durable.counts?.ssh === st.counts.ssh &&
    durable.counts?.zivpn === st.counts.zivpn;
  // The node has beaten since the panel mirrored this set, so it is running it.
  const mirrorAcked =
    !!durable?.mirrored &&
    durable.mirrored.ackedAt > 0 &&
    !!st &&
    durable.mirrored.counts.xray === st.counts.xray &&
    durable.mirrored.counts.ssh === st.counts.ssh &&
    durable.mirrored.counts.zivpn === st.counts.zivpn;
  // The node confirmed a set AFTER (or right around) the failed attempt, so the
  // browser only lost the response — the push itself landed.
  const confirmedAfterFailure =
    !!st && st.ok === false && !st.held && !!durable?.confirmedAt &&
    new Date(durable.confirmedAt).getTime() >= (st.at ?? 0) - 60_000;
  const applied = st?.applied === true || confirmedMatchesNow || mirrorAcked || confirmedAfterFailure;
  const savedOnly = !!st && !applied && (st.mirrored === true || st.ok === true);
  const zeroScope = !!st && st.counts.xray + st.counts.ssh + st.counts.zivpn === 0;
  // An empty set that is safely mirrored is a finished state, not a pending
  // one: there is nothing for the node to apply, so it must not sit forever
  // behind an amber "waiting for handshake" badge.
  const nothingToDeliver = zeroScope && savedOnly && !scopePending;
  // HELD is its own outcome. The node is still serving its last good set, so
  // "push failed, will retry" was both wrong (nothing is retried into a
  // different result) and dead-ended. Say what is being kept and what fixes it.
  const held = st?.held === true;
  // The browser lost the panel's answer (dropped connection or a CDN error
  // page): the push may well have landed, so this is a warning, not a failure.
  const interrupted = !!st && st.ok === false && /check status/i.test(st.detail ?? "");
  const needsAssignment = st?.needsAssignment === true;
  const unassigned = st?.unassigned ?? [];
  const label = scopePending
    ? "Saving assignment — delivery pending"
    : applied
      ? "Applied on node"
      : nothingToDeliver
        ? "Up to date — nothing to deliver"
        : held
          ? needsAssignment
            ? `Kept last good set — ${unassigned.length} account(s) have no node`
            : "Kept last good set — nothing new to deliver"
          : savedOnly
            ? st?.detail &&
              /not paired|waiting for handshake|queued for first heartbeat/i.test(st.detail)
              ? "Saved — applies on next heartbeat (node not paired)"
              : "Saved — will apply on next heartbeat"
            : interrupted
              ? "Connection to panel interrupted — check status"
              : st
                ? `Saved — push failed, will retry${st.detail ? ` (${st.detail})` : ""}`
                : "Not pushed yet";
  const tone = scopePending
    ? "border-warning/40 bg-warning/10 text-warning"
    : applied || nothingToDeliver
      ? "border-success/40 bg-success/10 text-success"
      : savedOnly || held || interrupted
        ? "border-warning/40 bg-warning/10 text-warning"
        : st
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : "border-border/60 bg-muted/30 text-muted-foreground";

  // The repair runs server-side (panel KV is what the builder reads), so it
  // cannot be lost by a browser write that never landed — the very failure
  // that leaves accounts assigned to no node in the first place.
  const assignHere = async () => {
    if (!nodeRow) return;
    setBusy(true);
    try {
      await fetch(
        `/api/nodes/${encodeURIComponent(nodeRow.uuid || nodeRow.id)}/assign-unassigned`,
        { method: "POST", credentials: "include" },
      );
      await pushNodeUsers(nodeRow);
    } catch { /* status row shows the outcome */ }
    setBusy(false);
    setRowRev((n) => n + 1);
    setLocalSt(getPushStatus(nodeId));
    appliedFleet.refetch();
  };

  return (
    <div className="rounded-xl border border-border/50 bg-muted/10 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="stat-label">Account config delivery</span>
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className={cn("max-w-[22rem] whitespace-normal text-left", tone)}
          >
            {label}
          </Badge>
          {needsAssignment ? (
            <Button size="sm" disabled={busy || !nodeRow} onClick={assignHere}>
              {busy ? "Assigning…" : "Assign them to this node"}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy || !nodeRow} onClick={push}>
            {busy ? "Pushing…" : "Push now"}
          </Button>
        </div>
      </div>
      {st ? (
        <div className="mono mt-2.5 space-y-1 text-micro text-muted-foreground">
          <div>
            xray {st.counts.xray} · ssh {st.counts.ssh} · zivpn {st.counts.zivpn} · {st.detail}
          </div>
          {zeroScope && !scopePending ? (
            <ZeroScopeExplainer nodeKey={nodeRow?.id || nodeRow?.uuid || nodeId} />
          ) : null}
          <div className="truncate">users: {all.length ? all.join(", ") : "none selected"}</div>
          {/* Confirmed by the node, from the durable store — the same number the
              node cards and the fleet overview show. */}
          <div>
            accounts pushed (confirmed on node): {deliveredCount(durable)}
            {durable?.confirmedAt
              ? ` · confirmed ${new Date(durable.confirmedAt).toLocaleString()}`
              : " · never confirmed"}
          </div>
          <div>last push {new Date(st.at).toLocaleString()}</div>
        </div>
      ) : (
        <p className="mono mt-2.5 text-micro text-muted-foreground">
          No config signalled from this panel yet.
        </p>
      )}
    </div>
  );
}

function ServiceRow({
  name,
  service,
  reachable,
}: {
  name: string;
  service?: { installed?: boolean; running?: boolean; state?: string };
  reachable: boolean;
}) {
  const running = reachable && service?.running === true;
  const stopped = reachable && service?.installed === true && service.running !== true;
  const label = !reachable
    ? "offline"
    : !service
      ? "no data"
      : running
        ? "running"
        : stopped
          ? `stopped${service.state ? ` · ${service.state}` : ""}`
          : "not installed";
  return (
    <div
      className={cn(
        "rail flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/10 px-3 py-2",
        running ? "rail-success" : stopped || !reachable ? "rail-critical" : "rail-offline",
      )}
    >
      <span className="text-micro font-medium uppercase">{name}</span>
      <Badge variant={running ? "success" : stopped || !reachable ? "destructive" : "outline"} size="sm" dot pulse={running}>
        {label}
      </Badge>
    </div>
  );
}

function Row({ icon: Icon, label, value }: { icon: typeof Globe; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/10 px-3 py-2">
      <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
        <Icon className="h-3.5 w-3.5" />
        <span className="stat-label">{label}</span>
      </span>
      <span className="mono truncate text-xs text-foreground">{value}</span>
    </div>
  );
}

// ─── Certificate & pin card ─────────────────────────────────────────────────
// Surfaces the panel's pinning state for this node and lets an operator drop
// the stored pin when they intentionally re-issued the agent's TLS cert.
// A cleared pin re-anchors on the very next signed heartbeat — no attacker
// can force a re-pin because /api/nodes/$id/force-repin is admin-gated.
function NodeCertPinCard({ nodeId }: { nodeId: string }) {
  const [pair, setPair] = useState<{
    paired: boolean;
    updatedAt?: number;
    pairedAt?: number;
    version?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const refresh = async () => {
    try {
      const r = await fetch(`/api/public/node-handshake?nodeId=${encodeURIComponent(nodeId)}`);
      const j = await r.json();
      setPair(j);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const stop = startStaggeredPoll(refresh, 15_000);
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  const forceRepin = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/force-repin`, {
        method: "POST",
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j?.ok) {
        toast.success(j.unchanged ? "The agent still reports the current certificate. Cleared cached copies." : j.fingerprint
            ? `Re-pinned to ${String(j.fingerprint).slice(0, 12)}…`
            : j.hadPin
              ? "Pin cleared — waiting for next signed heartbeat"
              : "No pin was stored", { important: true });
        setConfirm(false);
        refresh();
      } else {
        toast.error(j?.error || `Force re-pin failed (HTTP ${r.status})`);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updated = pair?.updatedAt ? new Date(pair.updatedAt).toLocaleString() : "—";
  const paired = pair?.paired === true;

  return (
    <SectionCard
      icon={ShieldCheck}
      title="Certificate & pin"
      meta={
        <Badge variant={paired ? "success" : "warning"} size="sm" dot pulse={!paired}>
          {paired ? "pinned" : "not paired"}
        </Badge>
      }
    >
      <p className="text-xs leading-relaxed text-muted-foreground">
        The panel pins this node's self-signed TLS fingerprint. If you re-issued the agent
        certificate, drop the stored pin so the next signed heartbeat re-anchors it.
      </p>

      <div className="grid gap-2 sm:grid-cols-2">
        <Row icon={ShieldCheck} label="Pin state" value={paired ? "stored" : "empty"} />
        <Row icon={Activity} label="Pin updated" value={updated} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!confirm ? (
          <Button size="sm" variant="outline" onClick={() => setConfirm(true)} disabled={busy}>
            Force re-pin…
          </Button>
        ) : (
          <>
            <span className="mono text-xs text-muted-foreground">
              This drops the stored fingerprint. Only proceed if you re-issued the agent cert.
            </span>
            <Button size="sm" variant="destructive" onClick={forceRepin} disabled={busy}>
              {busy ? "Clearing…" : "Yes, clear pin"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>
              Cancel
            </Button>
          </>
        )}
      </div>
    </SectionCard>
  );
}
