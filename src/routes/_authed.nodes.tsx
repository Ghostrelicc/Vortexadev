import { UserAutomationCard } from "@/components/user-automation-card";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { DialogSteps } from "@/components/dialog-steps";
import { startStaggeredPoll } from "@/lib/use-staggered-poll";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getV2Nodes } from "@/lib/v2-nodes.functions";
import { memo, useCallback, useEffect, useMemo, useRef, useState, Suspense } from "react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SavedViewsMenu } from "@/components/saved-views";
import { setDensity, useUiPrefs } from "@/lib/ui-prefs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Server,
  Plus,
  Play,
  Square,
  RotateCcw,
  Trash2,
  Pencil,
  Terminal,
  Copy,
  Check,
  CircleDot,
  ShieldCheck,
  Activity,
  Users,
  Users2,
  Globe,
  Search,
  RefreshCw,
  LayoutGrid,
  Cpu,
  MemoryStick,
  HardDrive,
  ArrowDown,
  ArrowUp,
  AlertTriangle,
  MoreVertical,
  ChevronsUpDown,
  Wifi,
  Clock,
  ChevronRight,
  Dices,
  DownloadCloud,
  Loader2,
  Ban,
  Rows3,
  Rows4,
  X,
} from "lucide-react";

import { toast } from "@/lib/toast";
import { pushInboxEntry } from "@/lib/notification-store";
import { purgeNodeEverywhere } from "@/lib/node-purge";
import { newestSemver } from "@/lib/version-order";
import * as registry from "@/lib/port-registry";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";

import {
  listNodes,
  upsertNode,
  patchNode,
  deleteNode,
  bulkUpdate,
  saveNodes,
  refreshNodesFromServer,
  nodeFromHeartbeat,
  isNodeDeleted,
  nodeId,
  nextSeq,
  portInUse,
  liveStatus,
  isNodeUp,
  downServicesOf,
  COUNTRIES,
  countryName,
  cityLabel,
  isReservedPort,
  RESERVED_PORTS,
  type NodeRow,
  type NodeProtocol,
  type AddonProtocol,
  addonInstallEnv,
  type XrayTransport,
  type XhttpMode,
  type LiveStatus,
  type NodeStatus,
  nodeServesProtocol,
  nodeAcceptsProtocol,
  restartNode,
  stopNodeAgent,
  updateNodeAgent,
  startNodeAgent,
  localNodeRow,
  autoUpdateLocalNode,
  NODES_HYDRATED,
  NODES_CHANGED,
  noteLiveBeats,
  displayVersion,
} from "@/lib/nodes-store";
import { withMasterBeat } from "@/lib/master-beat";
import { listTlsDomains } from "@/lib/node-proto-roots-store";
import { api, type Account, type LiveConnection } from "@/lib/api";
import { isSystemLogin } from "@/lib/node-sessions-store";
import {
  homeNodesFor,
  scopeAllowsNode,
  accountExplicitlyPicksNode,
  onScopesChanged,
} from "@/lib/account-node-scope-store";

import {
  listProviders,
  fallbackLogo,
  fallbackLogoAlt,
  nodeCapacity,
  type InfraProvider,
} from "@/lib/infra-providers-store";
import { NodeProvisionProgress } from "@/components/node-provision-progress";
import { FieldError, FormErrorSummary, errorRing } from "@/components/form-errors";
import { CountryFlag } from "@/components/ui/country-flag";
import { CountrySelect } from "@/components/ui/country-select";
import { getBeats } from "@/lib/node-feed";
import { NodesSkeleton } from "@/components/skeletons";
import { EmptyState } from "@/components/patterns/empty-state";
import { MetricCard, StatLabel } from "@/components/patterns/stat-card";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { NodeMonitorCard } from "@/components/nodes/node-monitor-card";
import { BenchmarkAllNodesPanel } from "@/components/nodes/benchmark-all-nodes";
import { getBench } from "@/lib/node-bench-store";
import { fmtAgo } from "@/lib/user-presence-store";
import {
  markTransient,
  clearTransient,
  useNodeTransient,
  type NodeTransient,
} from "@/lib/node-transient-status";
import { accountDelivery, deliverySummary } from "@/lib/node-delivery";
import { deliveryPendingLabel } from "@/lib/node-applied-reports";
import { NodeSecuritySection } from "@/components/node-security-section";
import { GlobalInfraMap } from "@/components/global-infra-map";
import { useAppliedFleet, type AppliedNodeReport } from "@/lib/node-applied-client";

export const Route = createFileRoute("/_authed/nodes")({
  validateSearch: (search: Record<string, unknown>): { section?: "security" | "xray" } =>
    search.section === "security" || search.section === "xray" ? { section: search.section } : {},
  beforeLoad: ({ search, preload }) => {
    if (!preload && search.section === "xray")
      throw redirect({ to: "/protocols", search: { tab: "updates" } });
  },
  loader: ({ context }) => {
    // Prefetch fleet data so it's ready by the time the component mounts.
    // listNodes() is synchronous and returns the last known fleet state from memory.
    // We return it here so the router knows the route is "ready".
    return { nodes: listNodes() };
  },
  head: () => ({
    meta: [
      { title: "Nodes — ReignovaX VPN" },
      {
        name: "description",
        content: "Control plane for every VPN node. Add, edit, restart or disable remote servers.",
      },
      { property: "og:title", content: "Nodes — ReignovaX VPN" },
      {
        property: "og:description",
        content: "Control plane for every VPN node with live telemetry and secure remote actions.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: NodesPage,
});

const ALL_TRANSPORTS: { id: XrayTransport; label: string }[] = [
  { id: "vless-ws", label: "VLESS · WS" },
  { id: "vless-xhttp", label: "VLESS · xHTTP" },
  { id: "vless-httpupgrade", label: "VLESS · HTTPUpgrade" },
  { id: "vless-tcp", label: "VLESS · TCP" },
  { id: "vless-grpc", label: "VLESS · gRPC" },
  { id: "vless-reality-tcp", label: "VLESS · REALITY (TCP)" },
  { id: "vless-reality-xhttp", label: "VLESS · REALITY (xHTTP)" },
  { id: "vmess-ws", label: "VMess · WS" },
  { id: "vmess-xhttp", label: "VMess · xHTTP" },
  { id: "vmess-httpupgrade", label: "VMess · HTTPUpgrade" },
  { id: "vmess-tcp", label: "VMess · TCP" },
  { id: "vmess-grpc", label: "VMess · gRPC" },
  { id: "trojan-ws", label: "Trojan · WS" },
  { id: "trojan-xhttp", label: "Trojan · xHTTP" },
  { id: "trojan-httpupgrade", label: "Trojan · HTTPUpgrade" },
  { id: "trojan-tcp", label: "Trojan · TCP" },
  { id: "trojan-grpc", label: "Trojan · gRPC" },
];

// All four xHTTP modes are independent inbounds on the node (own port + path),
// so a new node publishes every one of them by default.
const ALL_XHTTP_MODES: XhttpMode[] = ["stream-up", "stream-one", "packet-up", "auto"];

const ALL_PROTOCOLS: { id: NodeProtocol; label: string }[] = [
  { id: "ssh", label: "SSH" },
  { id: "xray", label: "Xray" },
  { id: "zivpn", label: "ZIVPN UDP" },
];

// Optional protocols the installer sets up only when picked here. They can be
// installed, removed or switched on/off later from the node page.
const ALL_ADDONS: { id: AddonProtocol; label: string }[] = [
  { id: "wireguard", label: "WireGuard" },
  { id: "amneziawg", label: "AmneziaWG" },
  { id: "mtproto", label: "Telegram proxy" },
];

const DEFAULT_AGENT_PORT = 4001;

/**
 * Suggest an agent port through the global port registry. The registry counts
 * ports held by in-flight installs and non-agent services too, so this can no
 * longer hand out a port another install already claimed. Randomised inside
 * the band (a fixed 4001 everywhere is trivial to scan for) with a
 * deterministic registry allocation as the fallback.
 */
function suggestAgentPort(exceptId?: string): number {
  for (let i = 0; i < 200; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000);
    if (isReservedPort(port)) continue;
    if (portInUse(port, exceptId)) continue;
    return port;
  }
  const { reservePort, releasePort } = registry;
  const claim = reservePort({ kind: "agent", nodeId: exceptId || "", label: "agent port probe" });
  if (claim) {
    releasePort(claim.port);
    return claim.port;
  }
  return DEFAULT_AGENT_PORT;
}

type BeatSample = {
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
  agentPort?: number;
  version?: string;
  ip?: string;
  fingerprint?: string;
  onlineUsers?: string[];
  userDelta?: Record<string, number>;
  statsSource?: string;
  onlineAt?: number;
  installed?: boolean;
  vpnDomain?: string;
  panelDomain?: string;
  services?: Record<string, { installed?: boolean; running?: boolean }>;
  nics?: Array<{ name?: string; rxBps?: number; txBps?: number }>;
  cores?: number;
  ramTotalBytes?: number;
  ramUsedBytes?: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
};

function NodesPage() {
  const qc = useQueryClient();
  const { section } = Route.useSearch();
  const sectionNavigate = useNavigate();
  // Phase 2: paginated relational fleet source. It backs the headline fleet
  // counters below (SQL aggregates over the whole fleet); the card grid still
  // renders from the local registry, which carries the per-node live detail
  // (services, NIC, beats) that the relational rows deliberately do not hold.
  const { data: v2Nodes } = useQuery({
    queryKey: ["v2", "nodes"],
    queryFn: () => getV2Nodes({ data: { limit: 100 } }),
    staleTime: 30_000,
  });

  const [rows, setRows] = useState<NodeRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<NodeRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [installFor, setInstallFor] = useState<NodeRow | null>(null);
  const [deleteFor, setDeleteFor] = useState<NodeRow | null>(null);
  const [beats, setBeats] = useState<Record<string, BeatSample>>({});

  // Skeleton removal: Nodes are pre-warmed.
  const [loading, setLoading] = useState(!listNodes().length && !qc.getQueryData(["nodes"]));

  useEffect(() => {
    const initial = listNodes();
    setRows(initial);
    // Reconcile the global port registry with the live fleet: import agent
    // ports created before the registry existed, drop claims from deleted
    // nodes, and expire reservations left behind by cancelled installs.
    registry.syncPortsFromNodes(initial.map((n) => ({ id: n.id, agentPort: n.agentPort })));
    void registry.hydratePorts();
    // Mirror the fleet to the agent so the public /sub page can advertise every
    // node a user is assigned to, not just the box serving the page.
    void syncFleetToAgent();
    // Server hydration can land after this mount (fresh browser, or the first
    // visit after the installer registered the local node) — re-read then.
    const onHydrated = () => {
      const next = listNodes().slice();
      setRows(next);
      registry.syncPortsFromNodes(next.map((n) => ({ id: n.id, agentPort: n.agentPort })));
      void syncFleetToAgent();
    };
    // The background watcher (app shell) folds heartbeats into the registry on
    // every feed tick. Without listening to that write, this page kept the
    // snapshot it took at mount, whose lastSeenAt went stale on the clock and
    // painted a live node "offline" until a manual refresh.
    const onChanged = () => setRows(listNodes().slice());
    window.addEventListener(NODES_HYDRATED, onHydrated);
    window.addEventListener(NODES_CHANGED, onChanged);
    const tick = setInterval(onChanged, 5000);
    return () => {
      window.removeEventListener(NODES_HYDRATED, onHydrated);
      window.removeEventListener(NODES_CHANGED, onChanged);
      clearInterval(tick);
    };
  }, []);

  // The local node ships with the panel, so it never waits for a click: if it
  // reports an older version than the panel, it updates itself in the
  // background. Remote nodes stay manual (press Update on their card).
  useEffect(() => {
    let alive = true;
    const run = async () => {
      const local = localNodeRow();
      if (!local) return;
      // The amber "updating…" badge is set from the onStart callback, i.e. only
      // when an update actually runs. Marking it before the version check made
      // the local node look like it was updating on every single page visit.
      let marked = false;
      try {
        const res = await autoUpdateLocalNode({
          onStart: () => {
            marked = true;
            markTransient(local.id, "updating", 5 * 60_000);
          },
        });
        if (!alive || res.skipped) return;
        if (res.ok) {
          toast.success(
            res.version ? `Local node self-updated to v${res.version}` : "Local node self-updated",
            { description: res.detail, important: true },
          );
        } else {
          toast.error("Local node self-update failed", { description: res.detail });
        }
        setRows(listNodes().slice());
      } finally {
        if (marked) clearTransient(local.id);
      }
    };
    const t = setTimeout(() => {
      void run();
    }, 1500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);

  // Poll the panel's public heartbeat log every 5 s. Any agent that has
  // checked in gets its lastSeenAt bumped so the badge flips Pending → Online
  // automatically — no more "Mark online" click.
  useEffect(() => {
    let alive = true;
    let firstDone = false;
    const pull = async () => {
      try {
        const raw = await getBeats<BeatSample>();
        // Master runs in-process (no agent) — bridge its real panel metrics in.
        const beats = (await withMasterBeat(raw)) as Record<string, BeatSample>;
        if (!alive) return;
        // Status badges read install completion and version from the live
        // feed as well, so a lagging stored copy cannot flip them back.
        noteLiveBeats(beats);
        setBeats(beats);

        if (!Object.keys(beats).length) return;
        const current = listNodes();
        let changed = false;
        const known = new Set(current.map((r) => r.id));
        const discovered = Object.entries(beats)
          // A deleted node's agent keeps beating for a while; never let
          // discovery resurrect a row the admin removed.
          .filter(([id, b]) => !known.has(id) && !!b.installed && !isNodeDeleted(id))
          // A newly discovered node starts UNPROVISIONED: existing accounts are
          // never auto-assigned to it. The admin picks who goes there.
          .map(([id, b]) => ({ ...nodeFromHeartbeat(id, b), provisioned: false }));
        if (discovered.length) changed = true;
        const next = [...current, ...discovered].map((r) => {
          const b = beats[r.id];
          if (!b) return r;
          const down = downServicesOf(b.services);
          const downChanged = (r.downServices ?? []).join(",") !== down.join(",");
          const fingerprint = /^[0-9a-f]{64}$/i.test(b.fingerprint ?? "")
            ? String(b.fingerprint).toLowerCase()
            : "";
          const pinChanged = !!fingerprint && !r.mTlsFingerprint;
          const domainsChanged =
            (!r.vpnDomain && !!b.vpnDomain) || (!r.panelDomain && !!b.panelDomain);

          if ((r.lastSeenAt ?? 0) >= b.lastSeenAt && !downChanged && !pinChanged && !domainsChanged)
            return r;
          changed = true;
          return {
            ...r,
            downServices: down,
            lastSeenAt: Math.max(r.lastSeenAt ?? 0, b.lastSeenAt),
            // Only a node that finished install.sh flips to "started".
            installedAt: b.installed ? (r.installedAt ?? b.lastSeenAt) : (r.installedAt ?? null),
            lastError: r.status === "disabled" ? r.lastError : "",
            // A cached heartbeat can arrive just after a successful update.
            // Preserve the confirmed newer build instead of flickering back.
            version: newestSemver(r.version, b.version),
            agentPort: b.agentPort || r.agentPort,
            ip: b.ip || r.ip,
            // Backfill the domains the node was actually installed with. Only
            // ever fills a blank field — an admin edit always wins.
            vpnDomain: r.vpnDomain || b.vpnDomain || "",
            panelDomain: r.panelDomain || b.panelDomain || "",
            mTlsFingerprint: r.mTlsFingerprint || fingerprint,
          };
        });
        // View only: the server writes these heartbeat facts into the
        // registry; the page shows the live overlay and pulls the server copy.
        if (changed) {
          setRows(next);
          refreshNodesFromServer();
        }
      } catch {
        /* offline preview → ignore */
      } finally {
        if (alive && !firstDone) {
          firstDone = true;
          // Skeleton removal: Nodes are pre-warmed, so we never gate the UI behind the first beat.
          if (!listNodes().length) setLoading(false);
        }
      }
    };
    const stop = startStaggeredPoll(pull, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Fleet-wide account + live-connection fetch so every glance card can show
  // real online users, per-user throughput and countries — polled every 5 s.
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [live, setLive] = useState<LiveConnection[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [a, l] = await Promise.all([
          qc.fetchQuery({
            queryKey: ["accounts"],
            queryFn: () => api.accounts.list(),
            staleTime: 30_000,
          }),
          qc.fetchQuery({
            queryKey: ["connections"],
            queryFn: () => api.connections.list(),
            staleTime: 30_000,
          }),
        ]);
        if (!alive) return;
        setAccounts(a);
        setLive(l);
      } catch {
        // fail silent
      }
    };

    load();
    // Polling removed in favor of WebSocket feed
    return () => {
      alive = false;
    };
  }, []);

  // Account->node assignments arrive from the panel asynchronously (a fresh
  // browser starts with an empty local map). Recompute when they land, or the
  // card renders "0 assigned / none" forever on a second device.
  const [scopeRev, setScopeRev] = useState(0);
  useEffect(() => onScopesChanged(() => setScopeRev((n) => n + 1)), []);

  // Per-node assignment: honour explicit account scopes first. Users without

  // an explicit scope home to the master node only, so newly-added nodes
  // start empty instead of stealing sessions from siblings via the hash.
  //
  // Online users are whatever the node itself measured: the agent reports the
  // usernames that moved >= 1 KiB of real traffic through Xray in the last
  // interval. A node that is up but passing no user traffic shows 0 online
  // even though its status stays Online.
  const perNode = useMemo(() => {
    const map = new Map<
      string,
      { total: number; sessions: LiveConnection[]; assigned: Account[] }
    >();
    const ids = rows.map((r) => r.id);
    if (ids.length === 0) return map;
    const masterId = rows.find((r) => r.isMaster)?.id ?? ids[0];
    for (const r of rows) map.set(r.id, { total: 0, sessions: [], assigned: [] });
    const homeOf = (accountId: string): string[] => homeNodesFor(accountId, new Set(ids), masterId);
    // ── "Assigned" roster ─────────────────────────────────────────────────
    // Mirror the panel→node credential push (node-sync.server.ts): an account
    // is *added to* a node only when its scope allows that node AND the node
    // serves the account's protocol. Unassigned accounts are not delivered,
    // so a new node remains empty until the admin explicitly binds an account.
    // De-duped by username so Xray siblings count once per node.
    for (const r of rows) {
      const b = map.get(r.id);
      if (!b) continue;
      const seen = new Set<string>();
      for (const a of accounts) {
        const svc: NodeProtocol =
          a.protocol === "ssh" ? "ssh" : a.protocol === "zivpn" ? "zivpn" : "xray";
        // De-dupe PER PROTOCOL: Xray siblings of one username collapse to a
        // single client on the node, but an SSH login and an Xray client that
        // happen to share a username are two real accounts on that box — the
        // old username-only key hid one of them from the node's count.
        const key = `${svc}:${a.username}`;
        if (seen.has(key)) continue;
        if (!scopeAllowsNode(a, r.id, r)) continue;
        // Count with the SAME rule the server pusher uses (node row protocols
        // + explicit assignment), not the browser-local "service installed"
        // map — that map is empty on a freshly added node, which is what made
        // every new node card read "0 / 0" while accounts were really assigned.
        if (!nodeAcceptsProtocol(r, svc, accountExplicitlyPicksNode(a, r))) continue;
        seen.add(key);
        b.assigned.push(a);
      }
      b.total = b.assigned.length;
    }

    // Nodes that report their own measured online list are authoritative.
    const measured = new Set(
      rows.filter((r) => Array.isArray(beats[r.id]?.onlineUsers)).map((r) => r.id),
    );
    for (const nid of measured) {
      const bucket = map.get(nid);
      if (!bucket) continue;
      const names = (beats[nid]?.onlineUsers ?? []).filter((n) => !isSystemLogin(n));
      const delta = beats[nid]?.userDelta ?? {};
      for (const name of names) {
        const acct = accounts.find((a) => a.username === name || a.id === name);
        // The node measured this session itself, so it counts here even when
        // the panel's scope for that account hasn't been pointed at the node
        // yet (typical right after adding a new node).
        const known = live.find((c) => c.username === name || String(c.accountId) === name);
        const moved = Math.max(0, Number(delta[name] ?? 0));
        bucket.sessions.push(
          known ?? {
            id: `${nid}:${name}`,
            accountId: acct?.id ?? name,
            username: name,
            protocol: (acct?.protocol ?? "vless") as LiveConnection["protocol"],
            ip: "—",
            country: "",
            connectedAt: new Date(beats[nid]?.lastSeenAt ?? Date.now()).toISOString(),
            rxBytes: moved,
            txBytes: 0,
            downBps: 0,
            upBps: 0,
          },
        );
      }
    }

    for (const c of live) {
      const svc: NodeProtocol =
        c.protocol === "ssh" ? "ssh" : c.protocol === "zivpn" ? "zivpn" : "xray";
      const targets = homeOf(String(c.accountId ?? c.username)).filter(
        (n) => nodeServesProtocol(n, svc) && !measured.has(n),
      );
      if (targets.length === 0) continue;
      // Live session belongs to one node — pick the first allowed one so
      // counts don't double-count.
      const nid = targets[0];
      const b = map.get(nid);
      if (b) b.sessions.push(c);
    }
    return map;
  }, [rows, accounts, live, beats, scopeRev]);

  // Display-only NIC-cap alerts. Actual disabling/halt is handled by
  // useNodeNicQuotaWatcher, which uses the same physical VPS counters.
  const capAlerts = useRef<Record<string, { warn?: boolean; full?: boolean }>>({});
  useEffect(() => {
    listNodes().forEach((n) => {
      if (n.trafficLimitGiB <= 0) return;
      const beat = beats[n.id];
      if (!beat) return;
      const capBytes = n.trafficLimitGiB * 1024 ** 3;
      const usedBytes = Math.max(0, (beat.vpsRxBytes ?? 0) + (beat.vpsTxBytes ?? 0));
      const pct = (usedBytes / capBytes) * 100;
      const seen = (capAlerts.current[n.id] ||= {});
      if (pct >= 80 && pct < 100 && !seen.warn) {
        seen.warn = true;
        pushInboxEntry({
          id: `traffic-cap:${n.id}:warning`,
          severity: "warning",
          title: `${n.tag || n.id} reached 80 % traffic cap`,
          detail: `${pct.toFixed(1)} % of ${n.trafficLimitGiB} GiB used`,
          source: "Node traffic",
          href: `/nodes/${n.id}`,
        });
      }
      if (pct >= 100 && !seen.full) {
        seen.full = true;
        pushInboxEntry({
          id: `traffic-cap:${n.id}:exhausted`,
          severity: "critical",
          title: `${n.tag || n.id} hit 100 % traffic cap`,
          detail:
            "Backend/node enforcement remains authoritative; change node state explicitly if needed.",
          source: "Node traffic",
          href: `/nodes/${n.id}`,
        });
      }
      if (pct < 80) {
        seen.warn = false;
        seen.full = false;
      }
    });
  }, [beats]);

  const refresh = useCallback(() => setRows(listNodes().slice()), []);

  const counts = useMemo(() => {
    const stats: Record<LiveStatus, number> = {
      online: 0,
      offline: 0,
      disabled: 0,
      maintenance: 0,
      pending: 0,
      installing: 0,
    };
    rows.forEach((r) => {
      stats[liveStatus(r)] += 1;
    });
    // Phase 2 cutover: the headline fleet counters come from a SQL aggregate
    // over rel_nodes (COUNT(*) FILTER ...), so they describe the WHOLE fleet
    // rather than whatever page of the registry this browser happens to hold.
    // The locally-derived counts remain the fallback and still drive the
    // transient states (maintenance/installing) the database does not track.
    // Same guard as the accounts page: an empty or lagging SQL copy must never
    // replace the live node list with zeros.
    const sql = v2Nodes?.ok ? v2Nodes.summary : null;
    const s = sql && sql.total >= rows.length ? sql : null;
    return {
      total: s ? s.total : rows.length,
      ...stats,
      online: s ? s.online : stats.online,
      offline: s ? s.offline : stats.offline,
      disabled: s ? s.disabled : stats.disabled,
    };
  }, [rows, v2Nodes]);

  // CONFIRMED-PUSHED, fleet wide. "Assigned" (above, in perNode) is admin
  // intent; this is what the nodes themselves acknowledged applying, read from
  // the server-durable store so it is identical for every admin and tab.
  const applied = useAppliedFleet();
  const deliveryTotals = useMemo(() => {
    let assigned = 0;
    for (const r of rows) assigned += perNode.get(r.id)?.assigned.length ?? 0;
    let pushed = 0;
    let gap = 0;
    for (const r of rows) {
      const report = applied.byNode.get(r.id);
      const summary = deliverySummary(report, perNode.get(r.id)?.assigned ?? []);
      pushed += summary.pushed;
      gap += summary.failed;
    }
    return { assigned, pushed, gap };
  }, [rows, perNode, applied.byNode]);

  const toggleAll = useCallback(
    (v: boolean) => {
      setSelected(v ? new Set(rows.filter((r) => !r.isMaster).map((r) => r.id)) : new Set());
    },
    [rows],
  );
  const toggleOne = useCallback((id: string, v: boolean) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (v) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Which bulk action is currently in flight — drives per-button spinners.
  const [bulkBusy, setBulkBusy] = useState<
    null | "start" | "stop" | "restart" | "update" | "delete"
  >(null);

  const bulk = useCallback(
    (patch: Partial<NodeRow>, label: string) => {
      if (selected.size === 0) {
        toast.error("No nodes selected");
        return;
      }
      bulkUpdate([...selected], patch);
      toast.success(`${label} · ${selected.size} node${selected.size === 1 ? "" : "s"}`, {
        important: true,
      });
      setSelected(new Set());
      refresh();
    },
    [selected, refresh],
  );

  /** Fire the same RPC in parallel across every selected node and report
   *  ok/failed counts once. Used by "Restart all", "Stop all", "Update all". */
  const bulkRpc = useCallback(
    async (
      kind: "restart" | "stop" | "update" | "start",
      label: string,
      fn: (row: NodeRow) => Promise<{ ok: boolean; detail: string }>,
      confirmMsg?: string,
    ) => {
      if (selected.size === 0) {
        toast.error("No nodes selected");
        return;
      }
      if (confirmMsg && !confirm(confirmMsg.replace("{n}", String(selected.size)))) return;
      const ids = [...selected];
      const targets = rows.filter((r) => !r.isMaster && ids.includes(r.id));
      if (!targets.length) {
        toast.error("No eligible nodes");
        return;
      }
      // Flag every target with a transient label so cards/rows show
      // "Restarting…" / "Stopping…" / "Updating…" while the RPCs run.
      const transientKind: NodeTransient =
        kind === "restart"
          ? "restarting"
          : kind === "stop"
            ? "stopping"
            : kind === "start"
              ? "restarting"
              : "updating";
      for (const n of targets) markTransient(n.id, transientKind);
      setBulkBusy(kind);
      // Row badges go amber while the RPC runs; updates additionally announce the
      // start so the admin knows the fleet is mid-update, then announce the end.
      if (kind === "update") {
        toast.info(`Updating ${targets.length} node${targets.length === 1 ? "" : "s"}…`, {
          description: "Cards stay yellow until each node reports its new version.",
        });
      }
      try {
        const results = await Promise.all(targets.map(async (n) => ({ n, r: await fn(n) })));
        const ok = results.filter((x) => x.r.ok).length;
        const failed = results.length - ok;
        if (ok > 0) {
          toast.success(
            kind === "update"
              ? `Node update successful · ${ok}/${targets.length}`
              : `${label} · ${ok}/${targets.length} ok`,
            {
              description: failed
                ? `${failed} node${failed === 1 ? "" : "s"} did not complete`
                : undefined,
              important: true,
            },
          );
        }

        if (kind === "update" && failed > 0) {
          toast.error(`Node update failed on ${failed} node${failed === 1 ? "" : "s"}`, {
            description: results
              .filter((x) => !x.r.ok)
              .map((x) => `${x.n.tag || x.n.id}: ${x.r.detail}`)
              .join(" · "),
          });
        }
        if (kind === "stop") {
          const stopped = results.filter(({ r }) => r.ok).map(({ n }) => n.id);
          if (stopped.length) bulkUpdate(stopped, { status: "disabled" });
        }
        if (kind === "start") {
          // Only nodes whose agent actually answered are marked enabled — a node
          // whose agent is still dead must not be relabelled as running.
          const alive = results.filter((x) => x.r.ok).map((x) => x.n.id);
          if (alive.length) bulkUpdate(alive, { status: "enabled" });
          const dead = results.filter((x) => !x.r.ok);
          if (dead.length) {
            toast.warning(
              `${dead.length} node(s) still offline — start the agent on the box: ${dead
                .map((x) => x.n.id)
                .join(", ")}`,
            );
          }
        }
        setSelected(new Set());
        refresh();
      } catch (e) {
        // Node-side failures are surfaced on the node row / alerts, not as toasts.
        console.warn(`[nodes] bulk ${kind} failed:`, e);
      } finally {
        setBulkBusy(null);
      }
    },
    [selected, rows, refresh],
  );

  const bulkDelete = useCallback(() => {
    if (selected.size === 0) {
      toast.error("No nodes selected");
      return;
    }
    if (!confirm(`Delete ${selected.size} node(s)? This cannot be undone.`)) return;
    const keep = rows.filter((r) => r.isMaster || !selected.has(r.id));
    saveNodes(keep);
    toast.success("Deleted", { important: true });
    setSelected(new Set());
    refresh();
  }, [selected, rows, refresh]);

  const handleEditRow = useCallback((id: string) => {
    const r = listNodes().find((n) => n.id === id);
    if (r) setEditing(r);
  }, []);
  const handleInstallRow = useCallback((id: string) => {
    const r = listNodes().find((n) => n.id === id);
    if (r) setInstallFor(r);
  }, []);
  const handleDeleteRow = useCallback((id: string) => {
    const r = listNodes().find((n) => n.id === id);
    if (!r) return;
    if (r.isMaster) {
      toast.error("The master node cannot be deleted");
      return;
    }
    setDeleteFor(r);
  }, []);

  const byCountry = useMemo(() => {
    const m = new Map<string, { code: string; online: number; total: number }>();
    rows.forEach((r) => {
      const c = r.country.toUpperCase();
      const cur = m.get(c) ?? { code: c, online: 0, total: 0 };
      cur.total += 1;
      if (isNodeUp(liveStatus(r))) cur.online += 1;
      m.set(c, cur);
    });
    return [...m.values()].sort((a, b) => b.online - a.online || b.total - a.total);
  }, [rows]);

  const [view, setView] = useState<"list" | "map">("list");
  const [nodeQuery, setNodeQuery] = useState("");
  const prefs = useUiPrefs();

  // Presentational fleet filter — clicking a headline stat tile narrows the
  // rendered card list to that status channel. Purely client-side over the
  // already-loaded rows: data fetching, selection and bulk actions are
  // untouched (a selected node stays selected even while filtered out of view).
  type FleetFilter = "all" | "online" | "offline" | "provisioning" | "disabled";
  const [fleetFilter, setFleetFilter] = useState<FleetFilter>("all");
  const matchesFleetFilter = useCallback(
    (s: LiveStatus) =>
      fleetFilter === "all"
        ? true
        : fleetFilter === "provisioning"
          ? s === "pending" || s === "installing"
          : fleetFilter === "disabled"
            ? s === "disabled" || s === "maintenance"
            : s === fleetFilter,
    [fleetFilter],
  );
  const visibleRows = useMemo(() => {
    const needle = nodeQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (!matchesFleetFilter(liveStatus(r))) return false;
      if (!needle) return true;
      return [r.id, r.tag, r.ip, r.country, r.panelDomain, r.vpnDomain].some((v) =>
        String(v ?? "")
          .toLowerCase()
          .includes(needle),
      );
    });
  }, [rows, matchesFleetFilter, nodeQuery]);
  const toggleFleetFilter = useCallback(
    (f: FleetFilter) => setFleetFilter((cur) => (cur === f ? "all" : f)),
    [],
  );

  // Skeleton removal: Nodes are pre-warmed, so we never gate the UI behind the first beat.
  // We only show a skeleton if there is absolutely no data in the local registry yet.
  if (loading && !rows.length) return <NodesSkeleton />;

  return (
    <PageBody>
      <PageHeader
        icon={Server}
        eyebrow={
          <>
            <span className="inline-flex h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
            <span className="tabular-nums">
              {counts.online}/{counts.total} nodes online
            </span>
          </>
        }
        title="Servers"
        description="Every VPN box is a node. The panel itself registers as local-01."
        actions={
          <>
            <div className="flex items-center gap-1 rounded-lg border border-border/60 bg-background/50 p-1">
              <Button
                variant={view === "list" ? "secondary" : "ghost"}
                size="icon-sm"
                onClick={() => setView("list")}
                aria-label="List view"
                className="h-8 w-8"
              >
                <LayoutGrid className="h-4 w-4" />
              </Button>
              <Button
                variant={view === "map" ? "secondary" : "ghost"}
                size="icon-sm"
                onClick={() => setView("map")}
                aria-label="Map view"
                className="h-8 w-8"
              >
                <Globe className="h-4 w-4" />
              </Button>
            </div>
            <Button onClick={() => setCreating(true)} className="gap-2">
              <Plus className="h-4 w-4" /> Add node
            </Button>
          </>
        }
      />

      <div
        className="flex gap-1 border-b border-border pb-3"
        role="tablist"
        aria-label="Node sections"
      >
        <Button
          role="tab"
          aria-selected={!section}
          variant="ghost"
          className={
            !section
              ? "sidebar-active text-primary"
              : "text-muted-foreground"
          }
          onClick={() => void sectionNavigate({ to: "/nodes", search: {} })}
        >
          <Server className="mr-2 h-4 w-4" />
          Nodes
        </Button>
        <Button
          role="tab"
          aria-selected={section === "security"}
          variant="ghost"
          className={
            section === "security"
              ? "sidebar-active text-primary"
              : "text-muted-foreground"
          }
          onClick={() => void sectionNavigate({ to: "/nodes", search: { section: "security" } })}
        >
          <ShieldCheck className="mr-2 h-4 w-4" />
          Security
        </Button>
      </div>
      {section === "security" ? (
        <NodeSecuritySection />
      ) : (
        <>
          {view === "map" && <GlobalInfraMap />}

          {/* Fleet status channels — click a tile to filter the list below. */}
          <div className="compact-stats grid grid-cols-3 gap-2 sm:gap-3 xl:grid-cols-6">
            <MetricCard
              size="compact"
              accent
              label="Total nodes"
              value={counts.total}
              icon={Server}
              hint={
                byCountry.length
                  ? `${byCountry.length} ${byCountry.length === 1 ? "region" : "regions"}`
                  : "fleet-wide"
              }
              onClick={() => setFleetFilter("all")}
              className={fleetFilter === "all" ? "ring-2 ring-primary/50" : undefined}
            />
            <MetricCard
              size="compact"
              tone="success"
              label="Online"
              value={counts.online}
              icon={CircleDot}
              trend={counts.online > 0 ? "up" : "flat"}
              hint={
                counts.total ? `${Math.round((counts.online / counts.total) * 100)}% of fleet` : "—"
              }
              onClick={() => toggleFleetFilter("online")}
              className={fleetFilter === "online" ? "ring-2 ring-success/60" : undefined}
            />
            <MetricCard
              size="compact"
              tone="destructive"
              label="Offline"
              value={counts.offline}
              icon={Square}
              trend={counts.offline > 0 ? "down" : "flat"}
              hint={counts.offline > 0 ? "crashed / unreachable" : "none crashed"}
              onClick={() => toggleFleetFilter("offline")}
              className={fleetFilter === "offline" ? "ring-2 ring-destructive/60" : undefined}
            />
            <MetricCard
              size="compact"
              accentVar="var(--color-chart-3)"
              label="Provisioning"
              value={counts.pending + counts.installing}
              icon={DownloadCloud}
              hint="pending / installing"
              onClick={() => toggleFleetFilter("provisioning")}
              className={fleetFilter === "provisioning" ? "ring-2 ring-primary/60" : undefined}
            />
            <MetricCard
              size="compact"
              accentVar="var(--color-chart-5)"
              label="Disabled"
              value={counts.disabled + counts.maintenance}
              icon={Ban}
              hint="excluded from routing"
              onClick={() => toggleFleetFilter("disabled")}
              className={fleetFilter === "disabled" ? "ring-2 ring-primary/40" : undefined}
            />
            {/* Delivery truth: what the nodes confirmed, next to what was intended.
            A gap here is a real delivery failure, not a display quirk. */}
            <MetricCard
              size="compact"
              tone={deliveryTotals.gap > 0 ? "warning" : undefined}
              label="Accounts pushed"
              value={deliveryTotals.pushed}
              icon={Users2}
              hint={
                deliveryTotals.gap > 0
                  ? `${deliveryTotals.assigned} assigned · ${deliveryTotals.gap} not delivered`
                  : `${deliveryTotals.assigned} assigned · all delivered`
              }
            />
          </div>

          {/* Regional distribution — live online / total per country. */}
          {byCountry.length > 0 && (
            <div className="flex items-center gap-3">
              <StatLabel className="shrink-0 text-muted-foreground/70">Regions</StatLabel>
              <div className="scrollbar-thin flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto pb-1 max-sm:flex-wrap max-sm:overflow-visible">
                {byCountry.map((c) => (
                  <span
                    key={c.code}
                    title={`${c.code} · ${c.online}/${c.total} online`}
                    className="mono inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-card/60 px-2.5 py-1 text-xs"
                  >
                    <CountryFlag code={c.code} className="h-3.5 rounded-[1px]" />
                    <span className="font-semibold text-foreground/90">{c.code}</span>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${c.online > 0 ? "bg-success" : "bg-muted-foreground/40"}`}
                      aria-hidden
                    />
                    <span className="tabular-nums text-muted-foreground">
                      {c.online}/{c.total}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Selection toolbar — lets you grab the whole fleet in one click. */}
          {rows.filter((r) => !r.isMaster).length > 0 && (
            <Card className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-4 py-2.5">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
                <Checkbox
                  checked={
                    selected.size > 0 && selected.size === rows.filter((r) => !r.isMaster).length
                  }
                  onCheckedChange={(v) => toggleAll(v === true)}
                />
                <span>
                  Select all nodes
                  <span className="mono ml-1.5 tabular-nums text-muted-foreground">
                    ({rows.filter((r) => !r.isMaster).length})
                  </span>
                </span>
              </label>
              {selected.size > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear selection
                </Button>
              )}
              <span className="mono ml-auto hidden text-xs text-muted-foreground/80 sm:inline">
                Bulk update runs each node's own updater.
              </span>
            </Card>
          )}

          {/* Bulk actions */}

          {selected.size > 0 && (
            <Card className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-2.5">
              <div className="flex items-center gap-2">
                <StatLabel>Bulk actions</StatLabel>
                <span className="mono text-xs font-semibold tabular-nums text-foreground">
                  {selected.size} selected
                </span>
              </div>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!bulkBusy}
                  onClick={() => bulkRpc("start", "Start", startNodeAgent)}
                >
                  {bulkBusy === "start" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="mr-1 h-3.5 w-3.5" />
                  )}
                  {bulkBusy === "start" ? "Starting…" : "Start"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!bulkBusy}
                  onClick={() =>
                    bulkRpc(
                      "stop",
                      "Stop",
                      stopNodeAgent,
                      "Stop the agent on {n} node(s)? They stop accepting heartbeats until re-enabled.",
                    )
                  }
                >
                  {bulkBusy === "stop" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Square className="mr-1 h-3.5 w-3.5" />
                  )}
                  {bulkBusy === "stop" ? "Stopping…" : "Stop all"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!bulkBusy}
                  onClick={() =>
                    bulkRpc(
                      "restart",
                      "Restart",
                      restartNode,
                      "Restart {n} node(s)? Every service plane + the agent will bounce.",
                    )
                  }
                >
                  {bulkBusy === "restart" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="mr-1 h-3.5 w-3.5" />
                  )}
                  {bulkBusy === "restart" ? "Restarting…" : "Restart all"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!bulkBusy}
                  onClick={() =>
                    bulkRpc(
                      "update",
                      "Update",
                      updateNodeAgent,
                      "Update {n} node(s)? Each node pulls the latest published code through the panel and rebuilds itself — no SSH.",
                    )
                  }
                >
                  {bulkBusy === "update" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <DownloadCloud className="mr-1 h-3.5 w-3.5" />
                  )}
                  {bulkBusy === "update" ? "Updating…" : "Update all"}
                </Button>
                <Button size="sm" variant="destructive" disabled={!!bulkBusy} onClick={bulkDelete}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                </Button>
              </div>
            </Card>
          )}

          {/* Bulk benchmark action */}
          {rows.length > 0 && <BenchmarkAllNodesPanel nodes={rows} />}

          {/* Fleet grid — dense glance cards inspired by hardware ops dashboards */}
          <section className="space-y-3.5">
            {rows.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="card-title text-subtitle">Node grid</h2>
                  <Badge variant="neutral" size="xs" className="font-mono tabular-nums">
                    {fleetFilter === "all" && !nodeQuery.trim()
                      ? rows.length
                      : `${visibleRows.length} / ${rows.length}`}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-full sm:w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={nodeQuery}
                      onChange={(e) => setNodeQuery(e.target.value)}
                      placeholder="Search nodes, IP, region…"
                      className="h-8 w-full pl-8 pr-7 text-xs"
                      aria-label="Search nodes"
                    />
                    {nodeQuery && (
                      <button
                        type="button"
                        onClick={() => setNodeQuery("")}
                        aria-label="Clear node search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <SavedViewsMenu
                    scope="nodes"
                    current={{ fleetFilter, nodeQuery, view }}
                    onApply={(v) => {
                      setFleetFilter(v.fleetFilter);
                      setNodeQuery(v.nodeQuery);
                      setView(v.view);
                    }}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5"
                    aria-pressed={prefs.density === "compact"}
                    title={prefs.density === "compact" ? "Comfortable density" : "Compact density"}
                    onClick={() =>
                      setDensity(prefs.density === "compact" ? "comfortable" : "compact")
                    }
                  >
                    {prefs.density === "compact" ? (
                      <Rows4 className="h-3.5 w-3.5" />
                    ) : (
                      <Rows3 className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden sm:inline">
                      {prefs.density === "compact" ? "Comfortable" : "Compact"}
                    </span>
                  </Button>
                  {(fleetFilter !== "all" || nodeQuery.trim()) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 gap-1.5"
                      onClick={() => {
                        setFleetFilter("all");
                        setNodeQuery("");
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-5">
              {rows.length === 0 ? (
                <EmptyState
                  icon={Server}
                  title="No nodes yet"
                  action={
                    <Button onClick={() => setCreating(true)} className="gap-2">
                      <Plus className="h-4 w-4" /> Add node
                    </Button>
                  }
                />
              ) : visibleRows.length === 0 ? (
                <EmptyState
                  icon={Search}
                  title={nodeQuery.trim() ? "No matching nodes" : `No ${fleetFilter} nodes`}
                  actionLabel="Clear filters"
                  onAction={() => {
                    setFleetFilter("all");
                    setNodeQuery("");
                  }}
                  inset
                />
              ) : (
                visibleRows.map((r) => (
                  <NodeGlanceCard
                    key={r.id}
                    row={r}
                    beat={beats[r.id]}
                    totalOnNode={perNode.get(r.id)?.total ?? 0}
                    liveOnNode={perNode.get(r.id)?.sessions ?? []}
                    assignedOnNode={perNode.get(r.id)?.assigned ?? []}
                    selected={selected.has(r.id)}
                    onSelect={toggleOne}
                    onEdit={handleEditRow}
                    onInstall={handleInstallRow}
                    onDelete={handleDeleteRow}
                    onUpdated={refresh}
                  />
                ))
              )}
            </div>
          </section>
        </>
      )}

      {/* Create / edit dialog */}
      <NodeDialog
        open={creating || !!editing}
        initial={editing}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        onSaved={(row, wasNew) => {
          const oldVpnDomain = editing?.vpnDomain?.trim().toLowerCase() || "";
          const newVpnDomain = row.vpnDomain.trim().toLowerCase();
          const vpnDomainChanged = !wasNew && oldVpnDomain !== newVpnDomain;
          // Explicit admin edit: this dialog owns vpnDomain / trafficLimitGiB,
          // so it may also clear them (blank domain, 0 = unmetered).
          upsertNode(row, { adminEdit: true });
          // upsertNode drops undefined fields, so an admin clearing the provider
          // on edit needs an explicit patch (adminEdit allows deliberate blanks).
          if (!wasNew) {
            patchNode(row.id, { providerId: row.providerId, providerPlanId: row.providerPlanId }, { adminEdit: true });
          }
          // Claim the agent port in the global registry. A brand-new node keeps
          // it "reserved" until the installer reports back; an edit re-points
          // the claim so the old port is freed for reuse.
          if (!row.isMaster && row.agentPort > 0) {
            if (wasNew) {
              registry.reservePort({
                kind: "agent",
                nodeId: row.id,
                port: row.agentPort,
                label: `agent port · ${row.id}`,
              });
            } else {
              registry.releaseNodePorts(row.id);
              const claim = registry.reservePort({
                kind: "agent",
                nodeId: row.id,
                port: row.agentPort,
                label: `agent port · ${row.id}`,
              });
              if (claim) registry.activatePort(claim.port);
            }
          }

          refresh();
          setCreating(false);
          setEditing(null);
          if (wasNew && !row.isMaster) setInstallFor(row);
          // Real-time push: the node gets its user set + policy immediately
          // instead of waiting for the next heartbeat. When a Local Node VPN
          // root domain changes, this regenerates only that node's Xray/user
          // config, client links and subscription material without touching
          // other nodes or replacing the node-specific domain with the panel
          // hostname.
          // The local/master node is pushed too — its set is applied through the
          // panel backend, so an edit there takes effect immediately as well.
          void import("@/lib/nodes-store").then(({ syncPolicyToNodes, pushNodeConfig }) => {
            void syncPolicyToNodes(row.id);
            if (!row.isMaster && vpnDomainChanged) {
              toast.loading(`${row.tag || row.id} domain changed — regenerating node configs…`);
              void pushNodeConfig(row).then((res) => {
                if (res.ok)
                  toast.success(
                    `${row.tag || row.id} configs regenerated for ${newVpnDomain || "node domain"}`,
                    { important: true },
                  );
                else toast.error(`${row.tag || row.id} config regeneration failed · ${res.detail}`);
                refresh();
              });
            }
          });
        }}
      />

      {/* Install steps */}
      <InstallDialog row={installFor} onClose={() => setInstallFor(null)} />

      {/* Delete + uninstall */}
      <DeleteNodeDialog
        row={deleteFor}
        onClose={() => setDeleteFor(null)}
        onConfirm={(row) => {
          // Removal is instant and local-first: the panel row, its port claims
          // and the dialog go away immediately. Talking to the box (clearing
          // users) and the server-side purge happen in the background, so an
          // offline or slow node can never freeze the delete action.
          deleteNode(row.id);
          registry.releaseNodePorts(row.id);
          setDeleteFor(null);
          refresh();
          toast.success(`${row.tag || row.id} removed · cleaning up in the background`, {
            important: true,
          });

          void (async () => {
            // Strip every user from the box so their credentials stop working.
            try {
              const { clearNodeUsers } = await import("@/lib/nodes-store");
              const cleared = await clearNodeUsers(row);
              if (!cleared.ok && !row.isMaster) {
                toast.warning(`Could not clear users on ${row.tag || row.id}: ${cleared.detail}`);
              }
            } catch {
              /* node may already be gone */
            }
            // Wipe every trace of the node — local stores + server snapshot.
            // Its past traffic is archived first, so fleet totals never drop.
            try {
              const report = await purgeNodeEverywhere(row.id);
              if (!report.server.ok) {
                toast.error(`Node deleted, but server-side purge failed: ${report.server.detail}`);
              }
            } catch (e) {
              toast.error(
                `Node deleted, but purge threw: ${(e as Error).message || "unknown error"}`,
              );
            }
            refresh();
          })();
        }}
      />
      <UserAutomationCard
        title="Fleet policy activity"
        emptyText="No enforcement actions recorded."
      />
    </PageBody>
  );
}

function DeleteNodeDialog({
  row,
  onClose,
  onConfirm,
}: {
  row: NodeRow | null;
  onClose: () => void;
  onConfirm: (row: NodeRow) => void;
}) {
  const [purgeVpn, setPurgeVpn] = useState(false);
  const [ran, setRan] = useState(false);
  useEffect(() => {
    if (row) {
      setPurgeVpn(false);
      setRan(false);
    }
  }, [row?.id]);
  if (!row) return null;

  const panel = typeof window !== "undefined" ? window.location.origin : "";
  const cmd = `curl -fsSL ${panel}/api/public/node-uninstall | sudo ${purgeVpn ? "PURGE_VPN=1 " : ""}bash`;

  return (
    <Dialog
      open={!!row}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <Trash2 className="h-4 w-4" /> Delete {row.tag || row.id}
          </DialogTitle>
          <DialogDescription>
            First clean the VPS, then remove the node from the panel. Deleting here only stops the
            panel from routing users to this node — it does not touch the server by itself.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-destructive" />
              <h3 className="font-display text-sm text-destructive">
                1 · Run this on the server over SSH
              </h3>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Removes the agent, its systemd units and{" "}
              <span className="mono">/opt/autoscript-node</span>. SSH access itself is never
              touched, so you keep your way in.
            </p>

            <div className="mt-3 flex items-center gap-2">
              <Switch id="purge-del" checked={purgeVpn} onCheckedChange={setPurgeVpn} />
              <Label htmlFor="purge-del" className="text-xs">
                Also purge the VPN stack (Xray, ZIVPN, nginx vhost, TLS certs)
              </Label>
            </div>

            <div className="mono mt-3 flex items-start gap-2 rounded-lg border border-border/60 bg-background/60 p-3 text-xs break-all">
              <code className="flex-1">{cmd}</code>
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 shrink-0"
                onClick={() => {
                  navigator.clipboard.writeText(cmd);
                  toast.success("Uninstall command copied", { important: true });
                }}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/40 p-3 text-xs">
            <Checkbox
              checked={ran}
              onCheckedChange={(v) => setRan(v === true)}
              className="mt-0.5"
            />
            <span>
              2 · I ran the script on the server (or the box is already gone). Remove{" "}
              <span className="mono">{row.id}</span> from the panel.
            </span>
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={!ran} onClick={() => onConfirm(row)}>
            <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Remove node
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function fmtBytesShort(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0,
    v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 2 : v < 100 ? 1 : 0)} ${u[i]}`;
}
function fmtBpsShort(bps: number): string {
  if (!bps) return "0 b/s";
  const u = ["b/s", "Kb/s", "Mb/s", "Gb/s"];
  let i = 0,
    v = bps;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 2 : 1)} ${u[i]}`;
}
const MAX_REALISTIC_NODE_BPS = 100_000_000_000; // 100 Gbps hard UI sanity cap
function cleanBps(v: number | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 && n <= MAX_REALISTIC_NODE_BPS ? Math.round(n) : 0;
}
function fmtUptime(ms: number): string {
  if (ms <= 0) return "—";
  const d = Math.floor(ms / 86400000);
  if (d >= 1) return `${d}d`;
  const h = Math.floor(ms / 3600000);
  if (h >= 1) return `${h}h`;
  const m = Math.floor(ms / 60000);
  return `${Math.max(1, m)}m`;
}
/** One cell of the node-card metric strip. Fixed four slots (label / value /
 *  detail / meter rail) so every cell — and every card — lines up exactly,
 *  whether or not the node is reporting. */
function MetricCell({
  icon: Icon,
  label,
  value,
  detail,
  bar,
  title,
}: {
  icon: typeof Cpu;
  label: string;
  value: React.ReactNode;
  detail: React.ReactNode;
  bar?: { pct: number; color: string };
  title?: string;
}) {
  return (
    <div className="min-w-0 px-3 first:pl-0 last:pr-0" title={title}>
      <div className="flex items-center gap-1.5 text-micro font-medium uppercase tracking-[0.08em] text-muted-foreground">
        <Icon className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <div className="mono mt-1.5 truncate text-[15px] font-semibold leading-none tabular-nums text-foreground">
        {value}
      </div>
      <div className="mono mt-1.5 truncate text-micro leading-none tabular-nums text-muted-foreground">
        {detail}
      </div>
      <div className={`mt-2 h-[3px] overflow-hidden rounded-full ${bar ? "bg-muted/60" : "bg-transparent"}`}>
        {bar ? (
          <div
            className={`h-full rounded-full ${bar.color} transition-[width] duration-500`}
            style={{ width: `${Math.max(2, Math.min(100, bar.pct))}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}

const NodeGlanceCard = memo(function NodeGlanceCard({
  row,
  selected,
  onSelect,
  onEdit,
  onInstall,
  onDelete,
  onUpdated,
  totalOnNode,
  liveOnNode,
  assignedOnNode = [],
  beat,
}: {
  row: NodeRow;
  selected: boolean;
  totalOnNode: number;
  liveOnNode: LiveConnection[];
  assignedOnNode?: Account[];
  beat?: BeatSample;
  onSelect: (id: string, v: boolean) => void;
  onEdit: (id: string) => void;
  onInstall: (id: string) => void;
  onDelete: (id: string) => void;
  onUpdated?: () => void;
}) {
  const status = liveStatus(row);
  const bench = useMemo(() => getBench(row.id), [row.id, beat?.lastSeenAt]);
  const transient = useNodeTransient(row.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const runUpdate = async () => {
    if (updating || row.isMaster) return;
    setUpdating(true);
    // "updating…" badge on the row is the progress indicator (amber while it
    // runs); a toast fires immediately so the admin knows the update started,
    // and again once the node has rebuilt itself and reported its version.
    markTransient(row.id, "updating", 5 * 60_000);
    const startName = row.tag || row.id;
    toast.info(`${startName}: updating node…`, {
      description: "The node card stays yellow until the node reports its new version.",
    });
    try {
      const res = await updateNodeAgent(row);
      const name = row.tag || row.id;
      if (res.ok) {
        toast.success(
          res.version ? `${name}: updated to v${res.version}` : `${name}: node update successful`,
          { description: res.detail, important: true },
        );
      } else {
        toast.error(`${name}: node update failed`, { description: res.detail });
      }
      onUpdated?.();
    } catch (e) {
      toast.error(`${row.tag || row.id}: node update failed`, {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      clearTransient(row.id);
      setUpdating(false);
    }
  };

  const isReporting = isNodeUp(status) && !!beat;
  const users = isNodeUp(status) ? Math.max(totalOnNode, 0) : 0;
  const activeUsers = isNodeUp(status) ? liveOnNode.length : 0;
  const cpu = isReporting ? Math.round(beat.cpu) : 0;
  // Never render throughput unless real sessions exist on this node — a node
  // with 0 online users must always read 0 b/s (no synthetic NIC noise).
  const hasVpnTraffic = isReporting && activeUsers > 0 && liveOnNode.length > 0;
  // User download = what the box sent out (nicOut); upload = what it took in.
  const downBps = hasVpnTraffic ? cleanBps(beat.nicOut) : 0;
  const upBps = hasVpnTraffic ? cleanBps(beat.nicIn) : 0;
  // Live NIC throughput straight from the agent's per-interface sample when
  // present (rx = download into the box, tx = upload out of it). Falls back to
  // the VPN session rates above on older agents that only send nicIn/nicOut.
  const nicSum = (beat?.nics ?? []).reduce(
    (acc, n) => ({
      rx: acc.rx + Math.max(0, Number(n.rxBps) || 0),
      tx: acc.tx + Math.max(0, Number(n.txBps) || 0),
    }),
    { rx: 0, tx: 0 },
  );
  const hasNicSample = isReporting && nicSum.rx + nicSum.tx > 0;
  const liveDown = hasNicSample ? nicSum.tx : downBps;
  const liveUp = hasNicSample ? nicSum.rx : upBps;

  const providers = listProviders();
  const provider = providers.find((p) => p.id === row.providerId) as InfraProvider | undefined;
  const providerPlan = provider?.plans.find((pl) => pl.id === row.providerPlanId);

  // Lifetime usage is cumulative: keep showing the last counters the node
  // reported even when the VPN is idle or the node went offline (Remnawave-style
  // "total traffic" instead of collapsing the card to 0 B).
  const usedBytes = Math.max(0, (beat?.vpsRxBytes ?? 0) + (beat?.vpsTxBytes ?? 0));

  const capBytes = row.trafficLimitGiB > 0 ? row.trafficLimitGiB * 1024 ** 3 : 0;
  const isUnlimited = capBytes === 0;

  const cpuBar = cpu >= 90 ? "bg-destructive" : cpu >= 75 ? "bg-warning" : "bg-success";

  // Prefer the real boot time the box reports (remote agent or the panel's own
  // system status), so the local node shows a true uptime like every other node
  // instead of "time since it was added".
  const beatUptimeSec = Number((beat as { uptimeSec?: number } | undefined)?.uptimeSec ?? 0);
  const uptimeMs =
    beatUptimeSec > 0
      ? beatUptimeSec * 1000
      : row.isMaster || row.lastSeenAt
        ? Date.now() - (row.createdAt || Date.now())
        : 0;

  // Only ever render hardware the agent actually measured (psutil on the node).
  // Nothing is inferred from the provider plan — if a node hasn't reported its
  // specs the tile says "not available" instead of showing an invented number.
  const GB = 1024 ** 3;
  const coresReal = Number(beat?.cores ?? 0);
  const ramTotalB = Number(beat?.ramTotalBytes ?? 0);
  const diskTotalB = Number(beat?.diskTotalBytes ?? 0);
  const ramUsedB = Number(beat?.ramUsedBytes ?? 0);
  const diskUsedB = Number(beat?.diskUsedBytes ?? 0);

  const cpuKnown = isReporting && coresReal > 0;
  const ramKnown = isReporting && ramTotalB > 0 && ramUsedB > 0;
  const diskKnown = isReporting && diskTotalB > 0 && diskUsedB > 0;

  const cap = {
    cores: coresReal,
    ramGb: ramTotalB > 0 ? +(ramTotalB / GB).toFixed(1) : 0,
    diskGb: diskTotalB > 0 ? Math.round(diskTotalB / GB) : 0,
  };
  const ramPct = ramKnown ? Math.round((ramUsedB / ramTotalB) * 100) : 0;
  const diskPct = diskKnown ? Math.round((diskUsedB / diskTotalB) * 100) : 0;
  const ramUsedGb = ramKnown ? +(ramUsedB / GB).toFixed(1) : 0;
  const diskUsedGb = diskKnown ? +(diskUsedB / GB).toFixed(1) : 0;
  const cpuUsedCores = cpuKnown ? +((cap.cores * cpu) / 100).toFixed(2) : 0;
  const ramBar = ramPct >= 90 ? "bg-destructive" : ramPct >= 75 ? "bg-warning" : "bg-success";
  const diskBar = diskPct >= 90 ? "bg-destructive" : diskPct >= 80 ? "bg-warning" : "bg-success";

  // Slim status rail + a soft state tint on the card shell. Maintenance reads
  // blue (info), offline reads red (destructive) with a warning line so the
  // state is visible at a glance without relying on the badge alone.
  const railColor = transient
    ? "bg-warning"
    : status === "online"
      ? "bg-success"
      : status === "pending"
        ? "bg-warning"
        : status === "offline"
          ? "bg-destructive"
          : status === "maintenance"
            ? "bg-info"
            : status === "installing"
              ? "bg-primary"
              : "bg-muted-foreground/40";
  const stateShell =
    status === "offline"
      ? "border-destructive/40 bg-[color-mix(in_oklab,var(--color-destructive)_9%,var(--color-card))]"
      : status === "maintenance"
        ? "border-info/40 bg-[color-mix(in_oklab,var(--color-info)_9%,var(--color-card))]"
        : "border-border bg-card";
  const stateHead =
    status === "offline"
      ? "bg-[color-mix(in_oklab,var(--color-destructive)_6%,transparent)]"
      : status === "maintenance"
        ? "bg-[color-mix(in_oklab,var(--color-info)_6%,transparent)]"
        : "bg-muted/25";
  const offlineWarning =
    status === "offline"
      ? `Node is offline${beat?.lastSeenAt ? ` — last heartbeat ${fmtAgo(Math.max(0, Date.now() - beat.lastSeenAt))}` : " — no heartbeat yet"}${
          (row.downServices ?? []).length ? ` · ${(row.downServices ?? []).join(", ")} stopped` : ""
        }`
      : null;
  const navigate = useNavigate();
  const neverConnected = !row.isMaster && !row.lastSeenAt;
  const openNode = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(
        'button, a, input, label, [role="checkbox"], [role="switch"], [role="menu"], [data-no-row-open]',
      )
    )
      return;
    if (neverConnected) {
      toast.info(`${row.id} hasn't connected yet — finish the install to open its dashboard.`);
      return;
    }
    navigate({ to: "/nodes/$id", params: { id: row.id } });
  };

  // Explicit status label so state is never conveyed by colour alone. Transient
  // work (updating/restarting) always reads amber until the node reports back.
  const statusBadge: {
    variant: React.ComponentProps<typeof Badge>["variant"];
    label: string;
    pulse: boolean;
  } = transient
    ? { variant: "warning", label: `${transient}…`, pulse: true }
    : status === "online"
      ? { variant: "success", label: "Online", pulse: true }
      : status === "offline"
        ? {
            variant: "destructive",
            label: (row.downServices ?? []).length
              ? `Offline · ${(row.downServices ?? []).join(", ")} stopped`
              : "Offline",
            pulse: false,
          }
        : status === "pending"
          ? { variant: "warning", label: "Pending", pulse: true }
          : status === "installing"
            ? { variant: "info", label: "Installing", pulse: true }
            : status === "maintenance"
              ? { variant: "info", label: "Maintenance", pulse: false }
              : { variant: "neutral", label: "Disabled", pulse: false };

  return (
    <Card
      onClick={openNode}
      className={`group relative isolate cursor-pointer overflow-hidden rounded-xl border p-0 shadow-none transition-colors hover:z-10 hover:border-primary/35 focus-within:z-10 ${
        selected ? "border-primary/50 ring-1 ring-primary/20" : stateShell
      }`}
    >
      {/* Slim status rail on the left edge — the card's only chrome. */}
      <div className={`pointer-events-none absolute inset-y-0 left-0 w-[3px] ${railColor}`} />

      {/* ─── HEADER — flag tile, identity, state, actions ─────────────────── */}
      <div className={`relative flex items-center gap-3.5 border-b border-border/70 px-4 py-3.5 sm:px-5 ${stateHead}`}>
        <Checkbox
          checked={selected}
          disabled={row.isMaster}
          onCheckedChange={(v) => onSelect(row.id, !!v)}
          data-no-row-open
        />

        {/* Flag — fixed 4:3 box so the artwork never squashes. */}
        <span className="flex h-8 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[4px] bg-background/50 ring-1 ring-border/60">
          <CountryFlag
            code={row.country}
            className="!h-full !w-full rounded-[4px] object-cover"
            title={countryName(row.country)}
          />
        </span>

        {/* Identity: node id + state, then region + provider. */}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to="/nodes/$id"
              params={{ id: row.id }}
              className="mono truncate text-[16px] font-semibold leading-5 text-foreground hover:text-primary"
              title={row.id}
            >
              {row.id}
            </Link>
            {row.isMaster && (
              <span className="shrink-0 rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-micro font-medium leading-none text-primary">
                master
              </span>
            )}
            <Badge
              variant={statusBadge.variant}
              size="xs"
              dot
              pulse={statusBadge.pulse}
              className="shrink-0"
              title={
                beat?.lastSeenAt
                  ? `Last seen ${fmtAgo(Date.now() - beat.lastSeenAt)}`
                  : statusBadge.label
              }
            >
              {statusBadge.label}
            </Badge>
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-2 text-xs leading-4 text-muted-foreground">
            <span
              className="truncate"
              title={row.city ? `${countryName(row.country)} · ${cityLabel(row.city, row.seq)}` : countryName(row.country)}
            >
              {countryName(row.country)}
              {row.city ? ` · ${cityLabel(row.city, row.seq)}` : ""}
            </span>
            {provider && (
              <span
                className="shrink-0 rounded border border-border/70 bg-background/60 px-1.5 py-0.5 text-micro font-medium leading-none text-muted-foreground"
                title={providerPlan ? `${provider.name} · ${providerPlan.name}` : provider.name}
              >
                {provider.name}
                {providerPlan ? ` · ${providerPlan.name}` : ""}
              </span>
            )}
          </div>
        </div>

        {/* Actions: version badge + overflow menu. */}
        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          <span
            className="hidden shrink-0 sm:inline-flex"
            title={`Agent version v${displayVersion(row)}`}
          >
            <Badge variant="info" size="xs" icon={ShieldCheck} className="">
              v{displayVersion(row)}
            </Badge>
          </span>

          <div className="relative" data-no-row-open>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Row actions"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
            {menuOpen && (
              <>
                <div
                  className="fixed inset-0 z-10"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen(false);
                  }}
                />
                <div
                  className="absolute right-0 top-9 z-20 min-w-[180px] overflow-hidden rounded-lg border border-border/70 bg-popover elev-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="mono flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/60"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onEdit(row.id);
                      setMenuOpen(false);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit node
                  </button>
                  {!row.isMaster && (
                    <button
                      type="button"
                      className="mono flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/60"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onInstall(row.id);
                        setMenuOpen(false);
                      }}
                    >
                      <Terminal className="h-3.5 w-3.5" /> Install script
                    </button>
                  )}
                  {!row.isMaster && (
                    <button
                      type="button"
                      disabled={updating}
                      className="mono flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setMenuOpen(false);
                        void runUpdate();
                      }}
                    >
                      {updating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <DownloadCloud className="h-3.5 w-3.5" />
                      )}
                      {updating ? "Updating..." : "Update node"}
                    </button>
                  )}
                  <Link
                    to="/nodes/$id"
                    params={{ id: row.id }}
                    className="mono flex w-full items-center gap-2 px-3 py-2 text-xs hover:bg-muted/60"
                  >
                    <CircleDot className="h-3.5 w-3.5" /> Open details
                  </Link>
                  {!row.isMaster && (
                    <button
                      type="button"
                      className="mono flex w-full items-center gap-2 border-t border-border/60 px-3 py-2 text-left text-xs text-destructive hover:bg-destructive/10"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onDelete(row.id);
                        setMenuOpen(false);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ─── BODY — one metric strip: resources + live usage ──────────────── */}
      {/* Seven equal cells (CPU / RAM / Disk / Users / Traffic / Live NIC /
          Uptime) with hairline dividers on wide screens. Every cell has the
          same four slots so all cards stay exactly the same height. */}
      <div className="grid grid-cols-2 gap-x-5 gap-y-4 px-4 py-4 sm:grid-cols-4 sm:px-5 xl:grid-cols-7 xl:divide-x xl:divide-border/50">
        <MetricCell
          icon={Cpu}
          label="CPU"
          value={cpuKnown ? `${cpu}%` : "—"}
          detail={cpuKnown ? `${cpuUsedCores}/${cap.cores} vCPU` : "not reporting"}
          bar={cpuKnown ? { pct: cpu, color: cpuBar } : undefined}
          title={cpuKnown ? `CPU ${cpu}% · ${cpuUsedCores} of ${cap.cores} vCPU` : "CPU not reported yet"}
        />
        <MetricCell
          icon={MemoryStick}
          label="RAM"
          value={ramKnown ? `${ramPct}%` : "—"}
          detail={ramKnown ? `${ramUsedGb}/${cap.ramGb} GiB` : "not reporting"}
          bar={ramKnown ? { pct: ramPct, color: ramBar } : undefined}
          title={ramKnown ? `RAM ${ramPct}% · ${ramUsedGb} of ${cap.ramGb} GiB` : "RAM not reported yet"}
        />
        <MetricCell
          icon={HardDrive}
          label="Disk"
          value={diskKnown ? `${diskPct}%` : "—"}
          detail={diskKnown ? `${diskUsedGb}/${cap.diskGb} GB` : "not reporting"}
          bar={diskKnown ? { pct: diskPct, color: diskBar } : undefined}
          title={diskKnown ? `Disk ${diskPct}% · ${diskUsedGb} of ${cap.diskGb} GB` : "Disk not reported yet"}
        />
        <MetricCell
          icon={Users}
          label="Users"
          value={assignedOnNode.length ? `${activeUsers}/${assignedOnNode.length}` : String(activeUsers)}
          detail={`${activeUsers} online`}
          bar={
            assignedOnNode.length
              ? { pct: Math.round((activeUsers / Math.max(1, assignedOnNode.length)) * 100), color: "bg-primary" }
              : undefined
          }
          title={
            assignedOnNode.length
              ? `${activeUsers} connected of ${assignedOnNode.length} assigned`
              : `${activeUsers} connected`
          }
        />
        <MetricCell
          icon={Wifi}
          label="Traffic"
          value={fmtBytesShort(usedBytes)}
          detail={isUnlimited ? "unmetered" : `of ${fmtBytesShort(capBytes)}`}
          bar={
            isUnlimited
              ? undefined
              : {
                  pct: capBytes > 0 ? Math.round((usedBytes / capBytes) * 100) : 0,
                  color:
                    usedBytes / capBytes >= 0.9
                      ? "bg-destructive"
                      : usedBytes / capBytes >= 0.8
                        ? "bg-warning"
                        : "bg-primary",
                }
          }
          title={
            isUnlimited
              ? `Unmetered traffic · ${fmtBytesShort(usedBytes)} used`
              : `${fmtBytesShort(usedBytes)} of ${fmtBytesShort(capBytes)} used`
          }
        />
        <MetricCell
          icon={Activity}
          label="Live NIC"
          value={
            <span className="inline-flex items-center gap-1">
              <ArrowDown className="h-3 w-3 shrink-0 text-success" />
              {fmtBpsShort(liveDown)}
            </span>
          }
          detail={
            hasNicSample || hasVpnTraffic || isReporting ? (
              <span className="inline-flex items-center gap-1">
                <ArrowUp className="h-2.5 w-2.5 shrink-0 text-primary" />
                {fmtBpsShort(liveUp)}
                <span className="text-muted-foreground/70">up</span>
              </span>
            ) : (
              "not reporting"
            )
          }
          title={`Live NIC throughput — ↓ ${fmtBpsShort(liveDown)} ↑ ${fmtBpsShort(liveUp)}`}
        />
        <MetricCell
          icon={Clock}
          label="Uptime"
          value={isReporting && uptimeMs > 0 ? fmtUptime(uptimeMs) : "—"}
          detail={
            beat?.lastSeenAt
              ? `seen ${fmtAgo(Math.max(0, Date.now() - beat.lastSeenAt))}`
              : isNodeUp(status)
                ? "online"
                : "offline"
          }
          title={beat?.lastSeenAt ? `Last heartbeat ${fmtAgo(Math.max(0, Date.now() - beat.lastSeenAt))}` : undefined}
        />
      </div>

      {/* ─── FOOTER — IP, live NIC speed, last seen ───────────────────────── */}
      <div className="mono flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/70 bg-background/30 px-4 py-2 text-micro tabular-nums text-muted-foreground sm:px-5">
        <span className="inline-flex min-w-0 items-center gap-1.5" title={row.ip || row.panelDomain || ""}>
          <Globe className="h-3 w-3 shrink-0" />
          <span className="max-w-[150px] truncate text-foreground/80">{row.ip || row.panelDomain || "no ip"}</span>
        </span>
        <span
          className={`inline-flex items-center gap-1.5 ${hasNicSample ? "text-foreground/75" : ""}`}
          title={`Live NIC throughput${hasNicSample || hasVpnTraffic ? "" : " (idle)"} — ↓ ${fmtBpsShort(liveDown)} ↑ ${fmtBpsShort(liveUp)}`}
        >
          <Activity className="h-3 w-3 shrink-0" />
          <ArrowDown className="h-2.5 w-2.5 text-success" />
          {fmtBpsShort(liveDown)}
          <ArrowUp className="ml-1 h-2.5 w-2.5 text-primary" />
          {fmtBpsShort(liveUp)}
        </span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <Clock className="h-3 w-3 shrink-0" />
          {beat?.lastSeenAt ? `last seen ${fmtAgo(Math.max(0, Date.now() - beat.lastSeenAt))}` : "no heartbeat yet"}
        </span>
      </div>

      {offlineWarning && (
        <div
          className="flex items-center gap-2 border-t border-destructive/25 bg-destructive/8 px-4 py-1.5 text-caption text-destructive sm:px-5"
          title={offlineWarning}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">{offlineWarning}</span>
        </div>
      )}

      {row.lastError && (
        <div
          className="flex items-center gap-2 border-t border-destructive/25 bg-destructive/8 px-4 py-1.5 text-caption text-destructive sm:px-5"
          title={row.lastError}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{row.lastError}</span>
        </div>
      )}
    </Card>
  );
});

function MeterTile({
  icon: Icon,
  label,
  pct,
  used,
  total,
  unit,
  colorBar,
  unknown,
  reason,
}: {
  icon: typeof Cpu;
  label: string;
  pct: number;
  used: string | number;
  total: string | number;
  unit: string;
  colorBar: string;
  unknown?: boolean;
  reason?: string;
}) {
  return (
    <div className="col-span-6 sm:col-span-3 lg:col-span-2 space-y-1.5">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="text-micro">{label}</span>
      </div>
      {unknown ? (
        <div className="text-caption text-muted-foreground/70">{reason ?? "not reporting"}</div>
      ) : (
        <>
          <div className="mono text-caption font-bold tabular-nums text-foreground">
            {used}
            <span className="ml-0.5 text-xs font-normal text-muted-foreground">
              {" "}
              / {total} {unit}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted/50">
              <div
                className={`h-full rounded-full ${colorBar} transition-all duration-500`}
                style={{ width: `${Math.max(2, pct)}%` }}
              />
            </div>
            <span className="mono w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
              {Math.round(pct)}%
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function NodeRowView({
  row,
  selected,
  beat,
  onSelect,
  onEdit,
  onInstall,
  onDelete,
}: {
  row: NodeRow;
  selected: boolean;
  beat?: BeatSample;
  onSelect: (v: boolean) => void;
  onEdit: () => void;
  onInstall: () => void;
  onDelete: () => void;
}) {
  const status = liveStatus(row);
  const transient = useNodeTransient(row.id);
  const tone: Record<LiveStatus, string> = {
    online: "bg-success/15 text-success ring-success/30",
    offline: "bg-destructive/15 text-destructive ring-destructive/30",
    disabled: "bg-muted/40 text-muted-foreground ring-border/60",
    maintenance: "bg-chart-5/15 text-chart-5 ring-chart-5/30",
    pending: "bg-warning/15 text-warning ring-warning/30",
    installing: "bg-primary/15 text-primary ring-primary/30",
  };
  // Yellow (amber) is the fleet-wide colour for "work in flight on this node".
  const transientTone = "bg-warning/15 text-warning ring-warning/40";
  return (
    <tr className="border-t border-border/40 hover:bg-muted/20">
      <td className="px-3 py-3">
        <Checkbox
          checked={selected}
          disabled={row.isMaster}
          onCheckedChange={(v) => onSelect(!!v)}
        />
      </td>
      <td className="px-3 py-3">
        <Link to="/nodes/$id" params={{ id: row.id }} className="flex items-center gap-2 group">
          <CountryFlag code={row.country} className="h-4 rounded-[1px]" />
          <div className="min-w-0">
            <div className="mono truncate text-caption font-medium group-hover:text-primary">
              {row.id}
            </div>
            <div className="text-xs text-muted-foreground">
              {row.tag || "—"}
              {row.isMaster && (
                <span className="ml-1 rounded bg-primary/15 px-1 text-primary">master</span>
              )}
            </div>
          </div>
        </Link>
      </td>
      <td className="px-3 py-3">
        <Badge
          className={`gap-1 ring-1 ${transient ? transientTone : tone[status]}`}
          variant="outline"
        >
          <CircleDot className={`h-3 w-3 ${transient ? "animate-pulse" : ""}`} />
          {transient
            ? `${transient.charAt(0).toUpperCase()}${transient.slice(1)}…`
            : status === "pending"
              ? "Pending install"
              : status === "installing"
                ? "Installing…"
                : status === "maintenance"
                  ? "Maintenance"
                  : status === "offline" && (row.downServices ?? []).length
                    ? `Offline · ${(row.downServices ?? []).join(", ")} stopped`
                    : status}
        </Badge>
        {row.lastError && (
          <div
            className="mt-1 max-w-[220px] truncate text-xs text-destructive"
            title={row.lastError}
          >
            {row.lastError}
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        <div className="mono text-caption">{row.panelDomain || row.ip || "—"}</div>
        <div className="text-xs text-muted-foreground">
          {row.ip || "—"}
          {row.agentPort ? ` · :${row.agentPort}` : ""}
        </div>
      </td>
      <td className="px-3 py-3">
        <div className="flex flex-wrap gap-1">
          {row.protocols.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
          {row.protocols.map((p) => (
            <Badge key={p} variant="secondary" className="text-xs">
              {p}
            </Badge>
          ))}
        </div>
      </td>
      <td className="px-3 py-3">
        <TrafficCell row={row} beat={beat} />
      </td>
      <td className="px-3 py-3">
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" asChild title="Details">
            <Link to="/nodes/$id" params={{ id: row.id }}>
              <CircleDot className="h-3.5 w-3.5" />
            </Link>
          </Button>
          {!row.isMaster && (
            <Button size="sm" variant="ghost" onClick={onInstall} title="Install script">
              <Terminal className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onEdit} title="Edit">
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          {!row.isMaster && (
            <Button size="sm" variant="ghost" onClick={onDelete} title="Delete">
              <Trash2 className="h-3.5 w-3.5 text-destructive" />
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}

function TrafficCell({ row, beat }: { row: NodeRow; beat?: BeatSample }) {
  if (row.trafficLimitGiB <= 0) {
    return <span className="mono text-caption text-muted-foreground">Unlimited</span>;
  }
  const used = ((beat?.vpsRxBytes ?? 0) + (beat?.vpsTxBytes ?? 0)) / 1024 ** 3;
  const pct = Math.min(100, (used / row.trafficLimitGiB) * 100);
  const bar = pct >= 95 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-success";
  return (
    <div className="w-[160px]">
      <div className="mono flex justify-between text-xs text-muted-foreground">
        <span>{used.toFixed(1)} GiB</span>
        <span>{row.trafficLimitGiB} GiB</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={`h-full ${bar}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function trafficGiBFromPlanBandwidth(value?: string): number | null {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!text || /unlimited|unmetered|∞|no\s*cap/.test(text)) return null;
  const m = text.match(/([0-9]+(?:\.[0-9]+)?)\s*(tib|tb|gib|gb)\b/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return m[2].startsWith("t") ? Math.round(n * 1024) : Math.round(n);
}

function NodeDialog({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: NodeRow | null;
  onClose: () => void;
  onSaved: (row: NodeRow, wasNew: boolean) => void;
}) {
  const isEdit = !!initial;
  const [searchQuery, setSearchQuery] = useState("");

  const [country, setCountry] = useState("NL");
  const [city, setCity] = useState("ams");
  const [seq, setSeq] = useState(1);
  const [tag, setTag] = useState("");
  const [ip, setIp] = useState("");
  const [panelDomain, setPanelDomain] = useState("");
  const [vpnDomain, setVpnDomain] = useState("");
  const [agentPort, setAgentPort] = useState(DEFAULT_AGENT_PORT);
  const [protocols, setProtocols] = useState<NodeProtocol[]>(["ssh", "xray", "zivpn"]);
  const [addons, setAddons] = useState<AddonProtocol[]>(["wireguard", "amneziawg", "mtproto"]);
  const [transports, setTransports] = useState<XrayTransport[]>(ALL_TRANSPORTS.map((t) => t.id));
  const [xhttpModes, setXhttpModes] = useState<XhttpMode[]>([...ALL_XHTTP_MODES]);
  const [trafficLimitGiB, setTrafficLimitGiB] = useState(0);
  const [trafficUnit, setTrafficUnit] = useState<"GB" | "TB">("GB");
  const trafficAmount =
    trafficUnit === "TB" ? +(trafficLimitGiB / 1024).toFixed(2) : trafficLimitGiB;
  const setTrafficAmount = (n: number) =>
    setTrafficLimitGiB(trafficUnit === "TB" ? Math.round(n * 1024) : Math.round(n));
  const [status, setStatus] = useState<NodeStatus>("enabled");
  const [providerId, setProviderId] = useState<string>("");
  const [providerPlanId, setProviderPlanId] = useState<string>("");
  const [providers, setProviders] = useState<InfraProvider[]>([]);
  useEffect(() => {
    if (open) setProviders(listProviders());
  }, [open]);

  useEffect(() => {
    if (!open || !providerId || !providerPlanId || trafficLimitGiB > 0) return;
    const plan = providers
      .find((p) => p.id === providerId)
      ?.plans.find((pl) => pl.id === providerPlanId);
    const cap = trafficGiBFromPlanBandwidth(plan?.bandwidth);
    if (cap !== null) {
      setTrafficLimitGiB(cap);
      setTrafficUnit(cap >= 1024 ? "TB" : "GB");
    }
  }, [open, providerId, providerPlanId, providers, trafficLimitGiB]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (initial) {
      setCountry(initial.country);
      setCity(initial.city);
      setSeq(initial.seq);
      setTag(initial.tag ?? "");
      setIp(initial.ip ?? "");
      setPanelDomain(initial.panelDomain ?? "");
      setVpnDomain(initial.vpnDomain ?? "");
      setAgentPort(initial.agentPort || DEFAULT_AGENT_PORT);
      setProtocols(initial.protocols);
      setAddons(initial.addonProtocols ?? []);
      setTransports(initial.xrayTransports);
      setXhttpModes(
        Array.isArray(initial.xhttpMode) ? initial.xhttpMode : [initial.xhttpMode || "stream-up"],
      );
      setTrafficLimitGiB(Number(initial.trafficLimitGiB) || 0);

      setStatus(initial.status);
      setProviderId(initial.providerId ?? "");
      setProviderPlanId(initial.providerPlanId ?? "");
    } else {
      setCountry("NL");
      setCity("ams");
      setSeq(nextSeq("NL", "ams"));
      setTag("");
      setIp("");
      setPanelDomain("");
      setVpnDomain("");
      setAgentPort(DEFAULT_AGENT_PORT);
      setProtocols(["ssh", "xray", "zivpn"]);
      setAddons(["wireguard", "amneziawg", "mtproto"]);
      setTransports(ALL_TRANSPORTS.map((t) => t.id));
      setXhttpModes([...ALL_XHTTP_MODES]);
      setTrafficLimitGiB(0);
      setStatus("enabled");
      setProviderId("");
      setProviderPlanId("");
    }
  }, [open, initial]);

  // Auto-suggest a sensible panel sub-domain
  useEffect(() => {
    if (isEdit || panelDomain) return;
    const hint = `ns-${city}${String(seq).padStart(2, "0")}-node.example.com`;
    setPanelDomain(hint);
  }, [city, seq, isEdit, panelDomain]);

  useEffect(() => {
    if (isEdit) return;
    setSeq(nextSeq(country, city));
  }, [country, city, isEdit]);

  const id = nodeId(country, city, seq);
  const portTaken = !isEdit && portInUse(agentPort);
  const portReserved = isReservedPort(agentPort);
  // Scoped to THIS dialog only — never share this with other buttons.
  const [saving, setSaving] = useState(false);
  // Inline validation state — nothing in this dialog may fail silently.
  const [errors, setErrors] = useState<Record<string, string>>({});
  const clearError = (k: string) => setErrors((e) => (e[k] ? { ...e, [k]: "" } : e));
  // New nodes are added in three steps; editing keeps one page.
  const NODE_STEPS = ["Location", "Domains & ports", "Services"];
  const STEP_OF: Record<string, number> = {
    country: 0,
    city: 0,
    ip: 0,
    panelDomain: 1,
    vpnDomain: 1,
    agentPort: 1,
    protocols: 2,
    transports: 2,
  };
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (open) setStep(0);
  }, [open]);
  const stepCls = (i: number) => (isEdit || step === i ? "grid gap-4" : "hidden");
  const errorSteps = [
    ...new Set(
      Object.entries(errors)
        .filter(([, v]) => v)
        .map(([k]) => STEP_OF[k] ?? 0),
    ),
  ];

  const save = async () => {
    // The master node is the panel box itself: it has no remote agent, no
    // dedicated VPN sub-domain requirement and its IP defaults to loopback.
    // `local-01` is that same box after the auto-demotion from "master", so it
    // gets the same relaxed rules — otherwise its panel / root VPN domain
    // never saved and the panel kept showing "not set".
    const editingMaster = !!initial?.isMaster || initial?.id === "local-01" || id === "local-01";
    const next: Record<string, string> = {};
    if (!editingMaster) {
      if (!ip.trim())
        next.ip = "Server IP is required — the installer needs this node's public IP.";
      if (!panelDomain.trim()) next.panelDomain = "Node panel sub-domain is required.";
      if (!vpnDomain.trim()) next.vpnDomain = "VPN root domain for this node is required.";
      // Serving the panel and the VPN from one hostname is legitimate, so this
      // is no longer an error.
      if (agentPort < 1 || agentPort > 65535)
        next.agentPort = "Agent port must be between 1 and 65535.";
      else if (portReserved)
        next.agentPort = `Port ${agentPort} is reserved by nginx / core services — pick another.`;
      else {
        const portChanged = !isEdit || agentPort !== (initial?.agentPort ?? agentPort);
        if (portChanged && portInUse(agentPort, initial?.id))
          next.agentPort = "That agent port is already in use on another node.";
      }
      if (!isEdit) {
        if (!country.trim() || country.trim().length !== 2)
          next.country = "Two-letter ISO country code is required.";
        if (!city.trim()) next.city = "City slug is required.";
        if (protocols.length + addons.length === 0)
          next.protocols = "Pick at least one protocol this node runs.";
        if (protocols.includes("xray") && transports.length === 0)
          next.transports = "Pick at least one Xray transport.";
      }
    }
    setErrors(next);
    const missing = Object.values(next).filter(Boolean);
    if (missing.length && !isEdit) {
      const first = Object.keys(next).find((k) => next[k]);
      if (first) setStep(STEP_OF[first] ?? 0);
    }
    if (missing.length) {
      toast.error(
        missing.length === 1 ? missing[0] : `${missing.length} fields need attention`,
        missing.length > 1 ? { description: missing.join(" · ") } : undefined,
      );
      return;
    }

    const row: NodeRow = {
      ...(initial ?? {}),
      id: initial?.id ?? id,
      // Preserve uuid on edit; mint a brand-new one for a fresh node so state
      // that accrues over time can never collide with a previously-deleted
      // node that happened to reuse this country/city/seq label.
      uuid:
        initial?.uuid ??
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`),
      country: initial ? initial.country : country,
      city: initial ? initial.city : city,
      seq: initial ? initial.seq : seq,

      tag: tag.trim(),
      // Master stays reachable on loopback even if the field is left blank.
      ip: ip.trim() || (editingMaster ? initial?.ip || "127.0.0.1" : ""),
      panelDomain: panelDomain.trim() || (editingMaster ? (initial?.panelDomain ?? "") : ""),
      vpnDomain: vpnDomain.trim() || (editingMaster ? (initial?.vpnDomain ?? "") : ""),
      agentPort: initial ? initial.agentPort : agentPort,
      allowedPanelIps: initial?.allowedPanelIps ?? [],
      bearerSecret: initial?.bearerSecret ?? "",
      mTlsFingerprint: initial?.mTlsFingerprint ?? "",
      protocols: initial ? initial.protocols : protocols,
      addonProtocols: initial ? initial.addonProtocols : addons,
      xrayTransports: initial ? initial.xrayTransports : transports,
      xhttpMode: initial ? initial.xhttpMode : xhttpModes.length ? xhttpModes : ["stream-up"],
      trafficLimitGiB,
      trafficUsedBytes: initial?.trafficUsedBytes ?? 0,
      status,
      lastSeenAt: initial?.lastSeenAt ?? null,
      // New nodes start as "installing" until the installer reports completion.
      installedAt: initial ? (initial.installedAt ?? null) : null,
      lastError: initial?.lastError ?? "",
      version: initial?.version ?? "pending",
      isMaster: initial?.isMaster ?? false,
      // A row created from this admin form is an intentional fleet member,
      // not an untrusted auto-discovery. It must accept the account's default
      // (unscoped) users as soon as its installer checks in. Leaving it false
      // made a newly added, online node report x0/s0/z0 and reject every
      // account with "node is not provisioned" until another browser tab
      // happened to repair the registry from a heartbeat.
      provisioned: initial?.provisioned ?? (!initial ? true : undefined),
      downServices: initial?.downServices,
      createdAt: initial?.createdAt ?? Date.now(),
      providerId: providerId || undefined,
      providerPlanId: providerPlanId || undefined,
      billingStartAt: initial?.billingStartAt ?? Date.now(),
    };
    // New nodes and the master row have no remote agent to push to: keep the
    // synchronous behaviour. For a real edit, await the push and only report
    // success once the agent actually accepted the change.
    if (!isEdit || row.isMaster) {
      onSaved(row, !isEdit);
      toast.success(isEdit ? "Node updated" : "Node created — install pending", {
        important: true,
      });
      return;
    }

    setSaving(true);
    try {
      const { pushNodeConfig } = await import("@/lib/nodes-store");
      const r = await pushNodeConfig(row);
      const alerts = await import("@/lib/node-alerts-store");
      if (!r.ok) {
        alerts.raiseNodeAlert({
          id: `push:${row.id}`,
          nodeId: row.id,
          severity: "critical",
          label: "Node config push failed",
          detail: r.detail,
        });
        // Requirement 2: node config stays fully editable even when the box is
        // unreachable. Persist the edit locally and close, then let the alert +
        // the next heartbeat/push retry reconcile the agent. Discarding the
        // edit here made offline nodes impossible to reconfigure.
        onSaved(row, false);
        toast.warning(
          `Saved in panel — agent not reachable (${r.detail || "push failed"}). It will be pushed on reconnect.`,
        );
        return;
      }
      alerts.clearNodeAlert(`push:${row.id}`);
      onSaved(row, false);

      toast.success("Node updated", { important: true });
    } catch (e) {
      // Persist the form even if starting the RPC push throws (offline node,
      // stale auth, chunk-load failure). The saved row will be retried by the
      // normal reconnect/push flow instead of reopening with old values.
      onSaved(row, false);
      toast.warning(
        `Saved in panel — agent push could not start (${e instanceof Error ? e.message : String(e)}). It will be retried on reconnect.`,
      );
    } finally {
      setSaving(false);
    }
  };

  const toggle = <T,>(arr: T[], v: T): T[] =>
    arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Server className="h-5 w-5" /> {isEdit ? `Edit ${initial?.id}` : "Add node"}
          </DialogTitle>
          <DialogDescription>
            {isEdit ? (
              "Installed nodes can be renamed and have their domains or bandwidth cap changed. Installer-only settings stay locked so existing node credentials are not discarded."
            ) : (
              <>
                Node ID becomes <code className="mono">{id}</code>. This will be pushed to that node
                during install.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {!isEdit && (
          <DialogSteps
            steps={NODE_STEPS}
            current={step}
            onSelect={setStep}
            errorSteps={errorSteps}
          />
        )}
        <div className="grid max-h-[65vh] gap-4 overflow-y-auto pr-1">
          <div className={stepCls(0)}>
            <div className={`space-y-4 ${isEdit ? "hidden" : ""}`}>
              <div className="space-y-2">
                <Label>Country search</Label>
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Type country name (e.g. Ireland)..."
                    className="pl-8"
                    value={searchQuery}
                    onChange={(e) => {
                      const q = e.target.value;
                      setSearchQuery(q);
                      const query = q.toLowerCase().trim();
                      if (query.length < 2) return;

                      const matches = COUNTRIES.filter((c) =>
                        c.name.toLowerCase().startsWith(query),
                      );
                      const contains = COUNTRIES.filter(
                        (c) =>
                          c.name.toLowerCase().includes(query) &&
                          !c.name.toLowerCase().startsWith(query),
                      );
                      const allMatches = [...matches, ...contains];

                      if (allMatches.length > 0) {
                        setCountry(allMatches[0].code);
                      }
                    }}
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5 min-h-[24px]">
                    {(function () {
                      const q = searchQuery.toLowerCase().trim();
                      if (q.length < 2) return null;

                      const matches = COUNTRIES.filter((c) => c.name.toLowerCase().startsWith(q));
                      const contains = COUNTRIES.filter(
                        (c) =>
                          c.name.toLowerCase().includes(q) && !c.name.toLowerCase().startsWith(q),
                      );
                      const list = [...matches, ...contains].slice(0, 8);

                      return list.map((c) => (
                        <button
                          key={c.code}
                          type="button"
                          onClick={() => {
                            setCountry(c.code);
                            setSearchQuery(c.name);
                          }}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium transition-colors ${
                            country === c.code
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border/60 bg-background/50 text-muted-foreground hover:border-primary/40 hover:text-primary"
                          }`}
                        >
                          <CountryFlag code={c.code} className="h-2.5 w-3.5 rounded-[1px]" />
                          {c.name}
                        </button>
                      ));
                    })()}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Country code (ISO)">
                  <div className="flex items-center gap-2">
                    <Input
                      placeholder="NL"
                      maxLength={2}
                      className={`uppercase mono ${errorRing(errors.country)}`}
                      value={country}
                      onChange={(e) => {
                        setCountry(e.target.value.toUpperCase());
                        clearError("country");
                      }}
                    />
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-input bg-background/50">
                      <CountryFlag code={country} className="h-5 w-7 rounded-[1px]" />
                    </div>
                  </div>
                </Field>

                <Field label="City slug">
                  <Input
                    value={city}
                    onChange={(e) => {
                      setCity(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, ""));
                      clearError("city");
                    }}
                    placeholder="ams"
                    className={errorRing(errors.city)}
                  />
                  <FieldError message={errors.city} />
                </Field>
                <Field label="Sequence" hint="Two digits — 01, 02, 03…">
                  <Input
                    inputMode="numeric"
                    value={String(seq).padStart(2, "0")}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
                      setSeq(Math.max(1, Number(digits) || 0));
                    }}
                    className="mono"
                  />
                </Field>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={isEdit ? "Node name" : "Tag (for sorting)"}>
                <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="ams01" />
              </Field>
              {!isEdit && (
                <Field
                  label="Server IP"
                  hint="This node's own public IP (curl -s ifconfig.me on the node) — used as the installer's safety guard"
                >
                  <Input
                    value={ip}
                    onChange={(e) => {
                      setIp(e.target.value);
                      clearError("ip");
                    }}
                    placeholder="203.0.113.5"
                    className={`mono ${errorRing(errors.ip)}`}
                  />
                  <FieldError message={errors.ip} />
                </Field>
              )}
            </div>
          </div>
          <div className={stepCls(1)}>
            <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
              <Field
                label="1 · Node panel domain"
                hint="Single hostname only, no wildcard — e.g. it-mil01.node-example.net"
              >
                <Input
                  value={panelDomain}
                  onChange={(e) => {
                    setPanelDomain(e.target.value);
                    clearError("panelDomain");
                  }}
                  className={`mono ${errorRing(errors.panelDomain)}`}
                  placeholder="it-mil01.node-example.net"
                />
                <FieldError message={errors.panelDomain} />
              </Field>

              <Field
                label="2 · VPN domain for this node"
                hint="Must be a different hostname than the panel domain. Single: it-mil01.edge-example.com · Wildcard: *.edge-example.com (needs DNS-01)."
              >
                <Input
                  value={vpnDomain}
                  onChange={(e) => {
                    setVpnDomain(e.target.value);
                    clearError("vpnDomain");
                  }}
                  className={`mono ${errorRing(errors.vpnDomain)}`}
                  placeholder="it-mil01.edge-example.com"
                />
                <FieldError message={errors.vpnDomain} />
              </Field>
              <p className="text-xs text-muted-foreground">
                The panel domain is only for the secure TLS control channel between panel and node;
                the VPN domain carries user traffic. They must be two different hostnames, both
                pointing (A record) to this node's IP before you run the installer. The installer
                issues real Let's Encrypt certificates for each.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {!isEdit && (
                <Field
                  label="Agent port"
                  hint={
                    portReserved
                      ? `Reserved (nginx / SSH / Cloudflare origin / ZiVPN: ${RESERVED_PORTS.join(", ")}). Pick a free port such as 4001, 4401 or 51443.`
                      : portTaken
                        ? "Already used on another node"
                        : "mTLS port master ↔ node. Avoid Cloudflare-supported ports and anything nginx / core services bind."
                  }
                >
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      value={agentPort}
                      onChange={(e) => {
                        setAgentPort(Number(e.target.value) || 0);
                        clearError("agentPort");
                      }}
                      className={
                        portTaken || portReserved || errors.agentPort ? "border-destructive" : ""
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      title="Pick a random free high port"
                      onClick={() => setAgentPort(suggestAgentPort(undefined))}
                    >
                      <Dices className="h-4 w-4" />
                    </Button>
                  </div>
                  <FieldError message={errors.agentPort} />
                </Field>
              )}

              <Field
                label="Total traffic cap"
                hint="0 = unlimited. Toast at 80 %, node auto-disables at 100 %."
              >
                <div className="flex gap-2">
                  <Input
                    type="number"
                    min={0}
                    step={trafficUnit === "TB" ? 0.1 : 1}
                    value={trafficAmount}
                    onChange={(e) => setTrafficAmount(Number(e.target.value) || 0)}
                  />
                  <div className="inline-flex rounded-md border border-border/60 p-0.5">
                    {(["GB", "TB"] as const).map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setTrafficUnit(u)}
                        className={`px-2.5 text-xs rounded ${trafficUnit === u ? "bg-primary/15 text-primary" : "text-muted-foreground"}`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                </div>
              </Field>
            </div>
          </div>
          <div className={stepCls(2)}>
            {!isEdit && (
              <div>
                <div className="mb-2 stat-label">Protocols this node runs</div>
                <div className="flex flex-wrap gap-2">
                  {ALL_PROTOCOLS.map((p) => (
                    <label
                      key={p.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${protocols.includes(p.id) ? "border-primary bg-primary/10" : "border-border/60"}`}
                    >
                      <Checkbox
                        checked={protocols.includes(p.id)}
                        onCheckedChange={() => {
                          setProtocols((s) => toggle(s, p.id));
                          clearError("protocols");
                        }}
                      />
                      {p.label}
                    </label>
                  ))}
                  {ALL_ADDONS.map((p) => (
                    <label
                      key={p.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${addons.includes(p.id) ? "border-primary bg-primary/10" : "border-border/60"}`}
                    >
                      <Checkbox
                        checked={addons.includes(p.id)}
                        onCheckedChange={() => {
                          setAddons((s) => toggle(s, p.id));
                          clearError("protocols");
                        }}
                      />
                      {p.label}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-caption text-muted-foreground">
                  You can install, remove or switch any of these on and off later from the server's
                  Setup page.
                </p>
                <FieldError message={errors.protocols} />
              </div>
            )}

            {(
              <div className="rounded-md border border-border/60 bg-muted/30 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="stat-label">
                    Infrastructure provider (optional — powers cost tracking)
                  </div>
                  <Link
                    to="/providers"
                    className="text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    Manage providers
                  </Link>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Provider">
                    <Select
                      value={providerId || "__none"}
                      onValueChange={(v) => {
                        setProviderId(v === "__none" ? "" : v);
                        setProviderPlanId("");
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="No provider" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">— None —</SelectItem>
                        {providers.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Plan">
                    <Select
                      value={providerPlanId || "__none"}
                      onValueChange={(v) => {
                        const nextPlanId = v === "__none" ? "" : v;
                        setProviderPlanId(nextPlanId);
                        const plan = providers
                          .find((p) => p.id === providerId)
                          ?.plans.find((pl) => pl.id === nextPlanId);
                        const cap = trafficGiBFromPlanBandwidth(plan?.bandwidth);
                        if (cap !== null) {
                          setTrafficLimitGiB(cap);
                          setTrafficUnit(cap >= 1024 ? "TB" : "GB");
                        }
                      }}
                      disabled={!providerId}
                    >
                      <SelectTrigger>
                        <SelectValue
                          placeholder={providerId ? "Select plan" : "Pick provider first"}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">— None —</SelectItem>
                        {providers
                          .find((p) => p.id === providerId)
                          ?.plans.map((pl) => (
                            <SelectItem key={pl.id} value={pl.id}>
                              {pl.name} · ${pl.priceUsd}/{pl.cycle === "yearly" ? "yr" : "mo"}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
                {providers.length === 0 && (
                  <div className="text-xs text-muted-foreground">
                    No providers configured. Add one on the Providers page to track spend.
                  </div>
                )}
              </div>
            )}

            {!isEdit && (
              <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/30 p-3">
                <div>
                  <div className="text-sm font-medium">Node state</div>
                  <div className="text-xs text-muted-foreground">
                    Enabled routes traffic normally · Maintenance keeps it monitored but takes it
                    out of new assignments · Disabled stops services and polling.
                  </div>
                </div>
                <Select value={status} onValueChange={(v) => setStatus(v as NodeStatus)}>
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enabled">Enabled</SelectItem>
                    <SelectItem value="maintenance">Maintenance</SelectItem>
                    <SelectItem value="disabled">Disabled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            {/* Outbound routing is per-USER (Accounts → user → Outbound), not
              per-node, so the node-wide override block was removed here. */}
          </div>
        </div>

        <FormErrorSummary errors={errors} />

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {!isEdit && step > 0 && (
            <Button variant="outline" onClick={() => setStep(step - 1)} disabled={saving}>
              Back
            </Button>
          )}
          {!isEdit && step < NODE_STEPS.length - 1 && (
            <Button onClick={() => setStep(step + 1)}>Next</Button>
          )}
          {(isEdit || step === NODE_STEPS.length - 1) && (
            <Button onClick={save} disabled={saving}>
              {saving ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <ShieldCheck className="mr-1 h-4 w-4" />
              )}
              {saving ? "Updating…" : isEdit ? "Save" : "Create node"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="stat-label">{label}</Label>
      {children}
      {hint && <div className="text-xs leading-relaxed text-muted-foreground">{hint}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function InstallDialog({ row, onClose }: { row: NodeRow | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  // The installer body carries the shared secret, so the public endpoint only
  // answers with a per-node key. Admin session required to mint it.
  const [installKey, setInstallKey] = useState("");
  // "pending" until the mint call answers. An empty key after it answers means
  // the one-liner would have no ?k= and the installer 404s/403s — say so
  // instead of handing the operator a command that silently fails.
  const [keyState, setKeyState] = useState<"pending" | "ok" | "error">("pending");
  const nodeId = row?.id || "";
  useEffect(() => {
    let alive = true;
    setInstallKey("");
    setKeyState("pending");
    if (!nodeId) return;
    fetch(`/api/nodes/${encodeURIComponent(nodeId)}/install-key`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive) return;
        if (typeof j?.key === "string" && /^[0-9a-f]{48}$/.test(j.key)) {
          setInstallKey(String(j.key));
          setKeyState("ok");
        } else {
          setKeyState("error");
        }
      })
      .catch(() => {
        if (alive) setKeyState("error");
      });
    return () => {
      alive = false;
    };
  }, [nodeId]);

  if (!row) return null;

  if (row.isMaster) {
    // The local node has no bootstrap command, so this dialog answers the two
    // questions an admin actually has about it: which RPC endpoint the panel
    // talks to, and which domains this node serves / which ones to type in.
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const localPanelDomain = (row.panelDomain || "").trim();
    const localVpnDomain = (row.vpnDomain || "").trim();
    const localExtras = listTlsDomains(row.id, localVpnDomain || localPanelDomain).filter(
      (d) => d && d !== localVpnDomain.toLowerCase() && d !== localPanelDomain.toLowerCase(),
    );
    const facts: Array<[string, string, string]> = [
      [
        "RPC endpoint",
        row.agentPort
          ? `${origin || "this panel"} → in-process agent`
          : `${origin || "this panel"} (in-process)`,
        "No mTLS RPC hop: the panel calls its own agent directly, so there is no agent port, bearer or certificate pin to configure.",
      ],
      [
        "Agent port",
        row.agentPort ? String(row.agentPort) : "not used",
        "Only remote nodes listen on an agent port. Leave it empty for the local node.",
      ],
      [
        "Panel domain",
        localPanelDomain || "— not set —",
        "The hostname you open this panel on. Enter it in node settings → Panel domain so login links and the admin TLS cert match.",
      ],
      [
        "VPN domain",
        localVpnDomain || "— not set —",
        "The hostname clients connect to for SSH / Xray / ZIVPN on this box. This is the one that goes into every generated import link.",
      ],
      [
        "Extra TLS domains",
        localExtras.length ? localExtras.join(", ") : "none",
        "Per-protocol / per-transport domains configured for this node. They are all covered by the same certificate.",
      ],
    ];
    return (
      <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-success" /> Local node
            </DialogTitle>
            <DialogDescription>
              <span className="mono">{row.id}</span> is the master — it runs inside this panel
              process. Nothing to install: it is auto-detected and always online while the panel is
              up. Here is what it uses and what you should type in.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-2.5 overflow-y-auto overscroll-contain pr-1">
            {facts.map(([k, v, hint]) => (
              <div key={k} className="rounded-lg border border-border/60 bg-muted/20 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="stat-label">{k}</span>
                  <span className="mono break-all text-xs font-semibold">{v}</span>
                </div>
                <p className="mt-1 text-xs leading-snug text-muted-foreground">{hint}</p>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button onClick={onClose}>Got it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const master =
    typeof window !== "undefined" ? window.location.origin : "https://panel.example.com";
  const port = row.agentPort || DEFAULT_AGENT_PORT;
  const masterHost = typeof window !== "undefined" ? window.location.hostname : "";
  // The IP guard must match the machine you are SSH'd into — never the panel.
  // Edit it in node settings → Server IP; this dialog only reads it.
  const trimmedIp = (row.ip || "").trim();
  // Guard against pasting the panel's own address in as the node IP — that made
  // the installer abort with "WRONG SERVER" on a perfectly good node.
  const ipIsPanel = !!trimmedIp && trimmedIp === masterHost;
  const expectedIp = ipIsPanel ? "" : trimmedIp;
  const vpnDomain = (row.vpnDomain || "").trim();
  const panelDomain = (row.panelDomain || "").trim();
  // Every per-protocol / per-transport TLS domain configured for this node is
  // passed along so the installer issues one SAN cert covering all of them.
  const extraDomains = listTlsDomains(row.id, vpnDomain || panelDomain).filter(
    (d) => d && d !== vpnDomain.toLowerCase(),
  );
  const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const options = new URLSearchParams({ port: String(port) });
  if (expectedIp) options.set("ip", expectedIp);
  const installerUrl =
    master + "/api/public/node-install/" + encodeURIComponent(row.id) + "?" + options;
  const variables = {
    NODE_ID: row.id,
    MASTER: master,
    AGENT_PORT: String(port),
    EXPECTED_IP: expectedIp,
    VPN_DOMAIN: vpnDomain,
    PANEL_DOMAIN: panelDomain,
    EXTRA_DOMAINS: extraDomains.join(","),
    ALLOWED_PANEL_IPS: (row.allowedPanelIps ?? [])
      .map((ip) => ip.trim())
      .filter(Boolean)
      .join(","),
  };
  const envArgs = Object.entries(variables)
    .filter(([, value]) => value)
    .map(([name, value]) => name + "=" + shellQuote(value))
    .join(" ");
  const oneLiner = installKey
    ? [
        "(bootstrap=$(mktemp)",
        `trap 'rm -f -- "$bootstrap"' EXIT`,
        'status=$(curl -fsS --proto "=https" --max-time 120 -w "%{http_code}" -o "$bootstrap" -H ' +
          shellQuote("X-Install-Key: " + installKey) +
          " -- " +
          shellQuote(installerUrl) +
          ")",
        '[ "$status" = 200 ]',
        "sudo env " + envArgs + addonInstallEnv(row.addonProtocols) + ' bash "$bootstrap")',
      ].join(" && ")
    : "";

  const copy = () => {
    if (!oneLiner) return;
    navigator.clipboard.writeText(oneLiner).then(() => {
      setCopied(true);
      toast.success("Copied", { important: true });
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Terminal className="h-5 w-5" /> Install {row.id}
          </DialogTitle>
          <DialogDescription>
            SSH into <code className="mono">{expectedIp || "the node server"}</code> as root, then
            paste:
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[62vh] space-y-4 overflow-y-auto overscroll-contain pr-1">
          <div className="relative">
            <pre className="mono max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded-md border border-border/60 bg-muted/30 p-3 pr-24 text-xs leading-relaxed">
              {oneLiner ||
                (keyState === "pending"
                  ? "Preparing install command…"
                  : "Install command unavailable.")}
            </pre>
            <Button
              size="sm"
              variant="outline"
              onClick={copy}
              disabled={!oneLiner}
              className="absolute right-2 top-2 gap-1"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{" "}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>

          {keyState === "error" && (
            <p className="text-xs text-destructive">
              The panel could not issue an install key. Sign in again if your session expired, then
              reopen this dialog.
            </p>
          )}

          {oneLiner && (
            <p className="text-xs text-muted-foreground">
              This command expires in two hours. Keep it private.
            </p>
          )}

          {ipIsPanel && (
            <p className="text-xs text-warning">
              This node's saved IP is the panel address, so the IP guard was dropped. Set the node's
              own public IP in node settings → <b>Server IP</b>.
            </p>
          )}

          {/* Real-time feed of the node's own reports — the admin can watch the
              handshake, install and config push land instead of guessing. */}
          <NodeProvisionProgress row={row} />

          <ol className="space-y-2 text-xs text-muted-foreground">
            <li>
              1. The bootstrap installs the agent in <b>node mode</b> — no panel UI, no bot, no DB.
            </li>
            <li>
              2. It installs the full VPN stack on the node — <b>SSH</b>, <b>Xray</b> and{" "}
              <b>ZIVPN</b> — and starts every unit.
            </li>
            <li>
              3. Let's Encrypt issues a certificate for this node's own hostname{" "}
              <code className="mono">
                {row.vpnDomain || row.panelDomain || "(set a VPN domain first)"}
              </code>{" "}
              via nginx, installs it to <code className="mono">/etc/autoscript/tls</code> and wires
              it into Xray + ZIVPN with auto-renew.
            </li>
            <li>
              4. The installer prints the full logs (certificate, nginx, Xray, ZIVPN, SSH, agent);
              the same tails are readable later from the node page → <b>Service logs</b>.
            </li>
            <li>
              5. The agent generates a client cert, POSTs its fingerprint back and pins the master.
            </li>
            <li>
              6. Once handshake succeeds, this node flips to <b>Online</b> automatically.
            </li>
          </ol>
        </div>

        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CountryCombobox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const sel = COUNTRIES.find((c) => c.code === value);
  // Filter here and cap the rendered slice: mounting all ~250 rows (each with a
  // flag image) made the popover take a visible beat to open.
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? COUNTRIES.filter((c) =>
          [c.name, c.code, ...c.aliases].some((s) => s.toLowerCase().includes(q)),
        )
      : COUNTRIES;
    return list.slice(0, 50);
  }, [query]);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          <span className="truncate">
            {sel ? (
              <span className="flex items-center gap-2">
                <CountryFlag code={sel.code} className="h-3.5 rounded-[1px]" /> {sel.name}
              </span>
            ) : (
              <span className="text-muted-foreground">Select country…</span>
            )}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search country…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-[300px] overflow-y-auto scroll-smooth overscroll-contain">
            <CommandEmpty>No country found.</CommandEmpty>
            <CommandGroup>
              {visible.map((c) => (
                <CommandItem
                  key={c.code}
                  value={[c.name, c.code, ...c.aliases].join(" ")}
                  onSelect={() => {
                    onChange(c.code);
                    setOpen(false);
                  }}
                >
                  <CountryFlag code={c.code} className="mr-2 h-4 rounded-[1px]" />
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className="mono text-xs text-muted-foreground">{c.code}</span>
                  {value === c.code && <Check className="ml-2 h-4 w-4 text-primary" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
