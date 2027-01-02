import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import QRCode from "qrcode";
import { NodeConfigPicker } from "@/components/accounts/node-config-picker";
import { accountConfigIds, findNodeConfig, setAccountConfigIds, useNodeConfigsVersion } from "@/lib/node-configs-store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect, useMemo, useRef } from "react";
import { req } from "@/lib/api";
import { setRealityParams, setFleetReality } from "@/lib/reality-link";
import { scopeAllowsNode, getScope, onScopesChanged, saveScope, scopesHydrated } from "@/lib/account-node-scope-store";
import {
  loadOutboundScopes,
  saveNodeOutbound,
} from "@/lib/account-outbound-store";
import {
  ArrowLeft,
  Trash2,
  Save,
  Send,
  ShieldCheck,
  Wifi,
  HardDrive,
  Users,
  Globe2,
  Wrench,
  Check,
  Network,
  ChevronDown,
  ChevronUp,
  CalendarClock,
  Database,
  ExternalLink,
  Server,
  Gauge,
  Activity,
  RotateCcw,
  SlidersHorizontal,
  Link2,
  QrCode,
  Layers,
  Terminal,
  KeyRound,
  Lock,
  MonitorSmartphone,
  Waypoints,
} from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  PageBody,
  PageBreadcrumb,
  PageHeader,
  PageSection,
  GRID_3,
  GRID_5,
  GRID_6,
  SectionRule,
} from "@/components/patterns/page";
import { SectionCard } from "@/components/patterns/section-card";
import { CardHeaderRow, CardHeaderHint } from "@/components/patterns/card-header";
import { StatCard, StatLabel, StatValue, MetricBand, StatCell, MetricCard } from "@/components/patterns/stat-card";
import { EmptyState } from "@/components/patterns/empty-state";
import { WireguardConfigs } from "@/components/accounts/wireguard-configs";
import { MtprotoLinks } from "@/components/accounts/mtproto-links";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Badge, StatusChip, type ChipStatus } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { cn } from "@/lib/utils";

import { Textarea } from "@/components/ui/textarea";
import { purgeAccountEverywhere } from "@/lib/account-purge";
import { resetAccountUsageEverywhere } from "@/lib/account-usage-reset";
import {
  api,
  formatBytes,
  formatRemaining,
  isWgProtocol,
  isNodeOnlyProtocol,
  XRAY_TRANSPORTS,
  XRAY_TRANSPORT_LABELS,
  type Account,
  type ConnectionProfile,
  type XrayTransport,
} from "@/lib/api";
import { buildProfilesFor, buildCdnProfilesFor, explainNodeGaps, accountHostLabel, assignedNodesFor, hostFor, type CdnEndpointInput } from "@/lib/connection-profiles";
import { buildAccountSummary } from "@/lib/account-summary";
import { ConnectionList } from "@/components/accounts/connection-list";
import { sshLoginName } from "@/lib/ssh-login";
import { listNodes, flagFor, countryName, cityLabel, NODES_CHANGED } from "@/lib/nodes-store";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  recordSpeed,
  readSpeedHistory,
  speedInRange,
  speedSummary,
  formatSpeedTick,
  type SpeedBucket,
  type SpeedRange,
} from "@/lib/speed-history-store";

import {
  useNodeUserTotals,
  usageByNodeForNames,
  accountScopedUsedBytes,
  protoGroupOf,
  isRetiredLedgerKey,
  RETIRED_LEDGER_SUFFIX,
} from "@/lib/node-user-usage-store";
import {
  useUserSeries,
  hourlyBuckets,
  minuteBuckets,
  liveRateFromSeries,
  applyDownShare,
  isLegacyHistory,
  pickHistory,
} from "@/lib/user-series-store";
import {
  windowSeries,
  dailyFromRows,
  preferRows,
  hoursPlusFreshMinutes,
  deltaRows,
  totalRows,
  type ChartRow,
} from "@/lib/usage-chart-series";
import { useFleetIps, fleetDevices, fleetIpsForPlane } from "@/lib/fleet-ips-store";
import {
  usePresence,
  presenceOf,
  onlineSessionsForUser,
  sessionsForUser,
  fmtAgo,
  accountIdsOf,
  OFFLINE_GRACE_MS,
} from "@/lib/user-presence-store";

import { toast } from "@/lib/toast";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { DailyCandleChart } from "@/components/daily-candle-chart";
import { LastConnectedCard } from "@/components/last-connected-card";
import { FleetDevicesCard } from "@/components/fleet-devices-card";
import { AssignedNodesCard } from "@/components/assigned-nodes-card";
import { useUserActivity } from "@/lib/user-activity-store";

import { PeriodUsageGrid, type UsageBucket } from "@/components/period-usage-grid";
import { UsageExplorerCard } from "@/components/usage-explorer-card";
import { RouteError } from "@/components/route-error";

import {
  CdnAccessPicker,
  CfPortPicker,
  activationTag,
} from "@/components/accounts/account-pickers";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authed/accounts_/$id")({
  // This page is entirely driven by browser state (localStorage stores, live
  // heartbeat/presence data). Rendering it on the server produced HTML that
  // could not hydrate, which showed up as a blank white account page.
  ssr: false,
  head: () => ({
    meta: [
      { title: "Account details — ReignovaX VPN" },
      {
        name: "description",
        content:
          "Manage a VPN account, selected nodes, traffic, and node-specific connection configs.",
      },
      { property: "og:title", content: "Account details — ReignovaX VPN" },
      {
        property: "og:description",
        content:
          "Manage a VPN account, selected nodes, traffic, and node-specific connection configs.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AccountDetail,
  errorComponent: ({ error, reset }) => <RouteError error={error} reset={reset} />,
  notFoundComponent: () => (
    <div className="p-4 text-sm text-muted-foreground">Account not found.</div>
  ),
});

function AccountDetail() {
  // Public REALITY params per node; the profile builder emits a REALITY link
  // only for nodes listed here. Re-render once they arrive.
  const { data: realityMap } = useQuery({
    queryKey: ["reality-nodes"],
    queryFn: () => req<Record<string, unknown>>("/reality/nodes"),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  if (realityMap) setRealityParams(realityMap);
  const { data: fleetReality } = useQuery({
    queryKey: ["panel-reality"],
    queryFn: async () => {
      const r = await fetch("/api/panel/reality", { credentials: "include" });
      const j = (await r.json().catch(() => ({}))) as { keys?: unknown };
      return j.keys ?? null;
    },
    staleTime: 60_000,
  });
  setFleetReality(fleetReality);
  // The URL uses the account UUID. The production API resolves UUID handles
  // itself, so load it directly instead of first waiting for /accounts and then
  // retrying a second request. That dependency made a transient list 401 keep
  // this page on a blank/loading screen for ~40 seconds.
  const { id: routeKey } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const {
    data: detail,
    error: detailError,
    isError: detailIsError,
    isFetched: detailFetched,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ["account-detail", routeKey],
    queryFn: () => api.accounts.detail(routeKey),
    enabled: !!routeKey,
    refetchInterval: 10000,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
    retry: 1,
    throwOnError: false,
  });

  const { data: accounts = [], isFetched: accountsFetched } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    staleTime: 300000,
  });
  // The URL carries the account UUID (or, for a protocol row link, its id).
  const routeKeyLc = routeKey.toLowerCase();
  const matchesRoute = (a: Account) =>
    [a.accountUuid, a.uuid, a.id].some((v) => v && String(v).toLowerCase() === routeKeyLc);
  const cachedAccount = accounts.find(matchesRoute);
  const data = useMemo(() => detail?.account
    ? {
        ...cachedAccount,
        ...detail.account,
        accountUuid: detail.account.accountUuid || cachedAccount?.accountUuid,
        uuid: detail.account.uuid || cachedAccount?.uuid,
      }
    : cachedAccount, [detail?.account, cachedAccount]);
  // Both sources answered and neither knows this key: it is genuinely gone.
  const accountMissing = !data && detailFetched && !detailIsError && accountsFetched;
  // A bare skeleton gives the operator no way out when the panel API is slow.
  // After a few seconds without data, swap it for a visible, retryable state.
  const [loadSlow, setLoadSlow] = useState(false);
  useEffect(() => {
    if (data) {
      setLoadSlow(false);
      return;
    }
    const t = setTimeout(() => setLoadSlow(true), 8000);
    return () => clearTimeout(t);
  }, [data, routeKey]);

  // Older/restarted nodes may briefly publish SSH series under the concrete
  // Linux login rather than the panel username. Include that deterministic
  // alias so traffic buckets and live speed remain visible during recovery.
  const sshSeriesLogin = data?.username ? sshLoginName(data.username, data.id) : undefined;
  // URLs stay on the stable UUID, while every API action uses the canonical
  // internal id returned by GET /accounts (for example vless-73967b74).
  const id = data?.id ?? routeKey;
  // Scope rows may be keyed by the internal row id, the account UUID or the
  // credential UUID (older builds wrote different aliases). Resolve the same
  // set the panel server resolves when it builds the node user set.
  const scopeAccount = { id, accountUuid: data?.accountUuid, uuid: data?.uuid,
    planNodeIds: detail?.assignedNodeIds?.length ? detail.assignedNodeIds : data?.planNodeIds };
  const [f, setF] = useState<Partial<Account>>({});
  // Seed the form once per account id — refetches (every 4s) must NOT clobber
  // in-progress edits like a protocol switch to VMess/Trojan.
  useEffect(() => {
    if (data) setF(data); /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [data?.id]);

  const [justSaved, setJustSaved] = useState(false);
  // Node picks for this account. Two-state model (see
  // account-node-scope-store.ts): every account must have an explicit node
  // selection. An empty selection is intentionally unassigned and cannot be
  // delivered to any node.
  const [scopeNodes, setScopeNodes] = useState<string[]>(() => getScope(scopeAccount).nodes);
  const scopeRestricted = true;
  const scopeEdits = useRef(false);
  const [configIds, setConfigIds] = useState<string[]>(() => accountConfigIds(scopeAccount));
  const configVersion = useNodeConfigsVersion();
  const configEdits = useRef(false);
  useEffect(() => {
    configEdits.current = false;
    setConfigIds(accountConfigIds({ id, accountUuid: data?.accountUuid, uuid: data?.uuid }));
  }, [id, data?.accountUuid, data?.uuid]);
  useEffect(() => {
    if (!configEdits.current) {
      setConfigIds(accountConfigIds({ id, accountUuid: data?.accountUuid, uuid: data?.uuid }));
    }
  }, [id, configVersion, data?.accountUuid, data?.uuid]);
  useEffect(() => {
    scopeEdits.current = false;
    const refresh = () => {
      if (scopeEdits.current) return;
      const stored = getScope(scopeAccount);
      const scope = stored.nodes.length || !routeKey || id === routeKey ? stored : getScope(routeKey);
      const nodeIds = new Map(listNodes().map((node) => [node.uuid, node.id]));
      setScopeNodes(Array.from(new Set(scope.nodes.map((key) => nodeIds.get(key) ?? key))));
    };
    refresh();
    const offScopes = onScopesChanged(refresh);
    window.addEventListener(NODES_CHANGED, refresh);
    return () => {
      offScopes();
      window.removeEventListener(NODES_CHANGED, refresh);
    };
  }, [id, routeKey, data?.accountUuid, data?.uuid, scopeAccount.planNodeIds?.join(",")]);
  const save = useMutation({
    mutationFn: async () => {
      if (scopeNodes.length === 0) {
        throw new Error("Select at least one assigned node before saving this account");
      }
      const proto = (f.protocol ?? data?.protocol ?? "vless") as string;
      const tps =
        (f.transports as string[] | undefined) ?? (data?.transports as string[] | undefined) ?? [];
      // AWAIT: the panel must have durably stored the new assignment before
      // onSuccess asks the server to rebuild this node's user set, otherwise
      // the push is computed from the previous scope ("0 accounts scoped").
      const nodeUuids = new Map(listNodes().map((node) => [node.id, node.uuid]));
      const scopeSaved = await saveScope({
        ...getScope(scopeAccount),
        accountId: id,
        nodes: scopeNodes.map((ref) => nodeUuids.get(ref) || ref),
        restricted: scopeRestricted,
        transports: tps.map((t) => `${proto}-${t}`) as any,
        // Non-xray accounts have no transports, so the protocol group is what
        // gates them on a node. Keep it in step with the account's protocol or
        // an SSH user could stay blocked on a node the admin just ticked.
        protocols: (proto === "ssh"
          ? ["ssh"]
          : proto === "zivpn"
            ? ["zivpn"]
            : getScope(scopeAccount).protocols) as any,
        protoByNode: {},
        transportsByNode: {},
      } as any, scopeAccount);
      if (!scopeSaved) {
        throw new Error("The assigned-node selection could not be saved to the panel");
      }
      const selectedNodes = listNodes().filter((node) =>
        scopeNodes.some((key) => [node.id, node.uuid].some((ref) => ref?.toLowerCase() === key.toLowerCase())),
      );
      const keepIds = configIds.filter((cid) => {
        const c = findNodeConfig(cid);
        return !c || (c.protocol === proto && selectedNodes.some((node) =>
          [node.id, node.uuid].some((ref) => ref?.toLowerCase() === c.nodeId.toLowerCase()),
        ));
      });
      if (!(await setAccountConfigIds(scopeAccount, keepIds))) {
        throw new Error("The config selection could not be saved to the panel");
      }
      configEdits.current = false;
      scopeEdits.current = false;
      setConfigIds(keepIds);
      void import("@/lib/fleet-sub-sync").then(({ syncFleetToAgent }) =>
        syncFleetToAgent([{
          id: String(data?.id ?? id), accountUuid: data?.accountUuid, uuid: data?.uuid, protocol: String(proto),
        }], { merge: true }),
      );
      // NOTE: assigning this account to a node deliberately does NOT flip the
      // node to "provisioned". Doing so used to auto-assign every existing
      // unscoped user to the newly added node.

      return api.accounts.update(id, { ...f, cdnOnly: isXrayProto(proto) && cdnOnlyNow });
    },

    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["account", id] });
      qc.invalidateQueries({ queryKey: ["account-detail", routeKey] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      void import("@/lib/nodes-store").then(({ syncAccountToNodes }) =>
        syncAccountToNodes(id, { instant: true }),
      );
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1800);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    // Delete in the database, then immediately re-push the user set to every
    // node so the credentials vanish from Xray / SSH / ZIVPN at the same time.
    mutationFn: async () => {
      const r = await api.accounts.remove(id);
      return r;
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["purchased-accounts"] });
      navigate({ to: "/accounts" });
      toast.success("Account deleted · node cleanup running", { important: true });
      if (result.retainedPurchase) {
        void import("@/lib/nodes-store").then(({ syncAccountToNodes }) => syncAccountToNodes(id, { instant: true }));
        return;
      }
      void purgeAccountEverywhere(id, data?.username, {
        loginUsername: (data as { loginUsername?: string } | undefined)?.loginUsername,
        protocol: data?.protocol,
      }).then((report) => {
        const failed = report.nodes.filter((n) => !n.ok);
        if (failed.length)
          toast.warning(
            `${failed.length} node(s) still need cleanup: ${failed.map((f) => f.id).join(", ")}`,
          );
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Cancel-with-refund flow (mirrors the Telegram users page). Loads
  // payments + prepaid txns just to infer the funding source for the badge.
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelRefund, setCancelRefund] = useState(false);
  const [cancelReason, setCancelReason] = useState("Admin cancellation");
  const { data: payments = [] } = useQuery({
    queryKey: ["payments-approved"],
    queryFn: () => api.payments.list("approved"),
  });
  const cancelMut = useMutation({
    mutationFn: () =>
      api.accounts.cancelPrepaid(id, {
        refund: cancelRefund,
        reason: cancelReason || "Admin cancellation",
      }),
    onSuccess: (res: any) => {
      toast.success(res.refunded ? "Subscription cancelled and one prepaid credit refunded" : "Subscription cancelled", { important: true });

      qc.invalidateQueries({ queryKey: ["accounts"] });
      setCancelOpen(false);
      navigate({ to: "/accounts" });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const sendTg = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: () => api.accounts.sendTelegram(id),
    onSuccess: () => toast.success("Config sent via Telegram", { important: true }),
  });
  const repair = useMutation({
    mutationFn: () => api.accounts.repair(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["account-detail", routeKey] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("SSH account repaired", { important: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const resetTraffic = useMutation({
    mutationFn: async () => {
      // The node-side wipe must run even if the panel row update fails, or a
      // partial failure leaves the measured ledger showing the old total.
      let r: unknown;
      let err: unknown;
      try {
        r = await api.accounts.resetTraffic(id);
      } catch (e) {
        err = e;
      }
      await resetAccountUsageEverywhere(
        data?.username,
        detail?.loginUsername,
        data?.protocol,
        data?.id,
      );
      if (err) throw err;
      return r;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["account-detail", routeKey] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("Traffic reset on the panel and every node", { important: true });
    },

    onError: (e: Error) => toast.error(e.message),
  });

  // Traffic the nodes themselves measured for this user (Xray/SSH counters),
  // split per node — proof that a connection actually landed on that server.
  const nodeTotals = useNodeUserTotals();
  // Traffic history + live presence measured on the nodes themselves. Without
  // this every period card read 0 B for accounts that never touch the panel VPS.
  const userSeries = useUserSeries();
  const fleetIps = useFleetIps();
  const presence = usePresence();
  // Ledger-delta activity: works even on nodes that report no session list.
  const activity = useUserActivity(data?.username, detail?.loginUsername);

  type Sec = "overview" | "settings" | "nodes" | "devices" | "traffic" | "configs";
  const SECS: Sec[] = ["overview", "settings", "nodes", "devices", "traffic", "configs"];
  const secKey = `grvpn.accountSec.v1.${id}`;
  // Always start at "overview" so the server HTML and the first client render
  // agree. Reading localStorage in a useState initializer made hydration
  // mismatch and blanked the whole page on the deployed panel.
  const [sec, setSec] = useState<Sec>("overview");
  const [secLoaded, setSecLoaded] = useState(false);
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(secKey) as Sec | null;
      if (v && v !== "overview" && SECS.includes(v)) setSec(v);
    } catch {
      /* private mode */
    }
    setSecLoaded(true);
  }, [secKey]);
  useEffect(() => {
    if (!secLoaded) return;
    try {
      window.localStorage.setItem(secKey, sec);
    } catch {
      /* private mode */
    }
  }, [sec, secKey, secLoaded]);

  if (accountMissing) {
    return (
      <PageBody>
        <PageBreadcrumb parentLabel="VPN Accounts" parentTo="/accounts" current={routeKey} />
        <EmptyState
          icon={Users}
          title="Account not found"
          description={
            <>
              No account matches <span className="mono text-foreground">{routeKey}</span>. It may
              have been deleted, or the link uses an old identifier.
            </>
          }
          action={
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void refetchDetail()}>
                Retry
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link to="/accounts">Back to accounts</Link>
              </Button>
            </div>
          }
        />
      </PageBody>
    );
  }

  if (!data) {
    return (
      <PageBody>
        <PageBreadcrumb
          parentLabel="VPN Accounts"
          parentTo="/accounts"
          current={detailIsError ? "reconnecting" : "loading"}
        />
        {detailIsError ? (
          <EmptyState
            icon={Wifi}
            title="Account page is reconnecting…"
            description={`Could not load ${id} yet: ${(detailError as Error)?.message || "temporary API error"}. The panel will keep retrying; you can also retry now.`}
            actionLabel="Retry now"
            onAction={() => void refetchDetail()}
          />
        ) : loadSlow ? (
          <EmptyState
            icon={Wifi}
            title="Account is taking longer than usual…"
            description={`The panel has not answered for ${routeKey} yet. It keeps trying in the background; you can also retry now.`}
            action={
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void refetchDetail()}>
                  Retry now
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/accounts">Back to accounts</Link>
                </Button>
              </div>
            }
          />
        ) : (
          <div className="space-y-3.5">
            <div className="h-9 w-72 max-w-full animate-pulse rounded-lg bg-muted/50" />
            <div className={GRID_5}>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-[104px] animate-pulse rounded-lg border border-border bg-card" />
              ))}
            </div>
            <div className="h-48 animate-pulse rounded-lg border border-border bg-muted/20" />
          </div>
        )}
      </PageBody>
    );
  }

  // ZIVPN is a UDP password daemon: it reports no traffic, no devices and has
  // no IP/quota/speed limits. Every usage-derived surface is hidden for it —
  // showing "0 B used / 0 devices" would be fabricated, not measured.
  const isZivpn = data.protocol === "zivpn";
  const limitBytes = detail?.usage?.limitBytes ?? (data.quotaGb ? data.quotaGb * 1024 ** 3 : 0);

  // Fleet-wide usage: 50 GB on node A + 50 GB on node B = 100 GB for this user.
  const usedBytes = accountScopedUsedBytes(
    data.usedBytes,
    nodeTotals,
    data.protocol,
    data.username,
    detail?.loginUsername,
    data.id,
  );
  const remainingBytes = Math.max(0, limitBytes - usedBytes);
  const profileAccount = { ...data, planNodeIds: scopeAccount.planNodeIds };
  const nodeAwareProfiles = buildProfilesFor(profileAccount);
  // Host shown to the admin must be the host of the node(s) THIS account is
  // assigned to, never the master's own domain that the backend reports.
  const hostLabel = accountHostLabel(data, detail?.host);
  const backendProfiles = detail?.connectionProfiles ?? [];
  const realityKey = (profile: ConnectionProfile) =>
    [profile.nodeId, profile.network, profile.port, profile.path || ""].join("|");
  const visibleReality = new Set(nodeAwareProfiles.filter((profile) => profile.security === "reality").map(realityKey));
  const missingReality = backendProfiles.filter((profile) =>
    profile.security === "reality" && !visibleReality.has(realityKey(profile)));
  const profiles = isZivpn || !nodeAwareProfiles.length ? backendProfiles : [...nodeAwareProfiles, ...missingReality];
  const cdnOnlyNow = isXrayProto(data.protocol) && !!(f.cdnOnly ?? data.cdnOnly);
  const directProfiles = cdnOnlyNow ? [] : profiles.filter((profile) => !(profile.cdn || "").trim());
  const generatedCdn = buildCdnProfilesFor(profileAccount, detail?.cdns as CdnEndpointInput[] | undefined);
  const publishedCdn = backendProfiles.filter((profile) => !!profile.cdn?.trim());
  const cdnProfiles = publishedCdn.length ? publishedCdn : generatedCdn;

  const hasEverConnected = usedBytes > 0;
  const panelIps = (detail?.activeIps ?? []) as any[];
  // A node that reports this user as connected is authoritative — the panel's
  // own IP table only sees sessions terminating on the master VPS. Presence is
  // keyed per (node, user), so a user riding two nodes at once yields two rows
  // and both IPs surface instead of one overwriting the other.
  const accountIds = [...accountIdsOf(data as any), id];
  // Authoritative live session detection
  const liveSessions = onlineSessionsForUser(
    presence,
    data.username,
    detail?.loginUsername,
    protoGroupOf(data.protocol),
    accountIds,
  );
  const nodePresence = liveSessions[0];
  const nodeOnline = liveSessions.length > 0;
  // Most recent session the fleet ever reported for this account — the only
  // honest source for "last seen" when nothing is connected right now.
  const lastSession = sessionsForUser(
    presence,
    data.username,
    detail?.loginUsername,
    protoGroupOf(data.protocol),
    accountIds,
  ).filter((r) => (r.lastSeenAt ?? 0) >= new Date(data.createdAt).getTime())[0];
  // Devices are counted across the WHOLE fleet — that combined number is what
  // the IP limit is enforced against, so it is what we show.
  const fleet = fleetDevices(
    fleetIpsForPlane(fleetIps, protoGroupOf(data.protocol)),
    String(data.id),
    data.username,
    detail?.loginUsername,
  );
  // Do not let username-only byte activity make a sibling protocol account
  // (same username on Xray + SSH) look online. Presence is protocol-scoped.
  const activityNow = false;
  // Liveness (online / offline) is still decided by presence on its 10 s grace
  // window. Which DEVICES to list is a different question: the fleet registry
  // is refreshed from node heartbeats every ~10-30 s and the panel polls it on
  // a 10 s tick, so a perfectly live device routinely carries a timestamp far
  // older than 20 s. A tight freshness filter here collapsed 10 connected IPs
  // down to the single freshest one while "Devices by node" (which reads the
  // registry unfiltered) still listed them all. Both surfaces must show the
  // SAME rows, so keep every device the fleet registry still reports while the
  // account is online, and only use the window to drop clearly stale rows.
  const DEVICE_FRESH_MS = 120_000;
  const nowMs = Date.now();
  const isFresh = (at: number) => Number.isFinite(at) && at > 0 && nowMs - at <= DEVICE_FRESH_MS;
  const fleetInWindow = nodeOnline ? fleet.devices.filter((d) => isFresh(Number(d.at))) : [];
  // If every row is older than the window but the account is still online, keep
  // the registry list rather than shrinking it to nothing / to one IP.
  const freshFleetDevices = nodeOnline
    ? fleetInWindow.length
      ? fleetInWindow
      : fleet.devices
    : [];

  const freshPanelIps = nodeOnline
    ? panelIps.filter((row: any) => {
        const at = row?.lastSeen ? new Date(row.lastSeen).getTime() : NaN;
        // Rows without a timestamp are only trusted while a node reports a session.
        return Number.isFinite(at) ? isFresh(at) : nodeOnline;
      })
    : [];
  // Every IP of every live session — a session row lists all of its client
  // addresses (`ips`), not just the first one.
  const presenceIps = liveSessions.flatMap((s) =>
    [...new Set([...(s.ips ?? []), ...(s.ip ? [s.ip] : [])])].map((ip) => ({
      ip,
      lastSeen: new Date(s.lastSeenAt ?? s.connectedAt ?? Date.now()).toISOString(),
    })),
  );
  // ONE source of truth for the device list. Unioning the fleet registry with
  // the panel's own IP table AND per-(node,user) presence rows counted the same
  // physical device up to three times, which is how "Connected IPs" claimed 25
  // devices while "Devices by node" — reading only the deduped fleet registry —
  // showed 8. The fleet registry (IP-deduped, node-attributed, refreshed by
  // heartbeat) wins whenever it has rows; the other sources are only a fallback
  // for accounts served by a plane that does not report into it.
  const activeIpMap = new Map<string, any>();
  if (freshFleetDevices.length) {
    for (const row of freshFleetDevices) {
      if (row.ip) activeIpMap.set(row.ip, { ip: row.ip, lastSeen: new Date(row.at).toISOString() });
    }
  } else {
    for (const row of [...freshPanelIps, ...presenceIps]) if (row?.ip) activeIpMap.set(row.ip, row);
  }
  const activeIps = [...activeIpMap.values()];

  // SINGLE SOURCE OF TRUTH: the shared presence map decides liveness, exactly
  // like the accounts-list card does. Stale IP/device rows can no longer keep
  // this page green after the user disconnected, so both surfaces flip
  // together on the same 10 s tick.
  const onlineCount = nodeOnline ? Math.max(1, activeIps.length) : 0;

  // Live speed: prefer the panel's own meter, then the per-minute buckets the
  // nodes pushed, then the ledger delta — so a remote-node user never reads
  // 0 bps while their usage counter is climbing.
  // Modern remote nodes key telemetry by the stable account UUID. Keep the
  // username aliases for older agents, but consult the id first so the same
  // remote bytes that advance the all-time ledger also drive live speed.
  const seriesRate = liveRateFromSeries(
    userSeries,
    data.id,
    data.username,
    detail?.loginUsername,
    sshSeriesLogin,
  );
  const freshFleetCount = freshFleetDevices.reduce((n, d) => n + Math.max(1, d.conns ?? 1), 0);
  const deviceCount =
    onlineCount > 0 ? Math.max(freshFleetCount, activeIps.length, onlineCount) : 0;
  const nodeSpread = new Set(liveSessions.map((session) => session.onlineNodeId ?? session.nodeId))
    .size;
  // Authoritative ip -> node map straight from the node heartbeats, so the
  // "Connected IPs" list shows the node that actually serves each device.
  // Not memoized: a hook here would sit after the `if (!data) return` early
  // return above and violate the rules of hooks.
  const ipNodes: Record<string, string[]> = {};
  // Live tunnels per IP: several phones behind one home router are several
  // devices, even though the fleet only ever sees a single public address.
  const ipConns: Record<string, number> = {};
  // Only devices the fleet still considers live feed the per-IP tunnel count,
  // so a stale row can no longer inflate the "Connected IPs" badge past the
  // per-node device list below it.
  for (const d of freshFleetDevices.length ? freshFleetDevices : fleet.devices) {
    ipNodes[d.ip] = d.nodes;
    ipConns[d.ip] = Math.max(1, d.conns ?? 1);
  }
  // Only measured, directional throughput is shown. There is no synthetic
  // 80/20 split of a combined figure any more: a number on this page must be
  // something a node actually reported — and an offline user has no live rate
  // at all, so the meter reads 0 the moment presence flips (never a stale
  // "781 bps" for someone who already disconnected).
  const liveDownBps = onlineCount > 0 ? detail?.liveRate?.downBps || seriesRate.downBps : 0;
  const liveUpBps = onlineCount > 0 ? detail?.liveRate?.upBps || seriesRate.upBps : 0;

  return (
    <PageBody>
      {/* Masthead: identity in the eyebrow + title, primary actions pinned
          right. The status chips ride their own row below the hairline so a
          wrapping badge set can never orphan the destructive button. */}
      <PageBreadcrumb parentLabel="VPN Accounts" parentTo="/accounts" current={data.username} />
      <PageHeader
        title={<span className="mono">{data.username}</span>}
        actions={
          <>
            {data.protocol === "ssh" && data.status === "pending" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => repair.mutate()}
                disabled={repair.isPending}
              >
                <Wrench className="mr-1 h-4 w-4" /> {repair.isPending ? "Repairing…" : "Repair SSH"}
              </Button>
            )}
            {data.status !== "expired" && data.telegramId && (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  setCancelReason("Admin cancellation");
                  setCancelRefund(true);
                  setCancelOpen(true);
                }}
              >
                <Trash2 className="mr-1 h-4 w-4" /> Cancel subscription
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-1.5">
        {onlineCount > 0 ? (
          <StatusChip status="online" label="Connected" size="sm" />
        ) : !hasEverConnected ? (
          <StatusChip status="warning" label="Never connected" size="sm" />
        ) : (
          <StatusChip status="offline" label="Disconnected" size="sm" />
        )}
        {(() => {
          const map: Record<string, ChipStatus> = {
            active: "active",
            expired: "expired",
            pending: "pending",
            suspended: "disabled",
            disabled: "disabled",
            locked: "disabled",
            limited: "limited",
            trial: "info",
          };
          const status = map[data.status] ?? "unknown";
          const title = (data.note ||
            (typeof data.warning === "string" ? data.warning : "") ||
            data.status) as string;
          return <StatusChip status={status} label={data.status.charAt(0).toUpperCase() + data.status.slice(1)} size="sm" title={title} />;
        })()}
        {(() => {
          const isXray = ["vless", "vmess", "trojan"].includes(data.protocol);
          if (!isXray) {
            return <ProtocolBadge protocol={data.protocol} size="sm" />;
          }
          const found = new Set<string>();
          for (const p of profiles) {
            const m = /^(VLESS|VMESS|TROJAN)/i.exec(p.label || "");
            if (m) found.add(m[1].toUpperCase());
          }
          if (found.size === 0) found.add(data.protocol.toUpperCase());
          return Array.from(found).map((proto) => (
            <ProtocolBadge key={proto} protocol={proto} size="sm" />
          ));
        })()}
        {(() => {
          const tag = activationTag(data);
          if (!tag) return null;
          return (
            <Badge variant="outline" size="sm" className={`${tag.cls} font-medium`} title={tag.title}>
              {tag.label}
            </Badge>
          );
        })()}
      </div>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this subscription</DialogTitle>
            <DialogDescription>
              Cancel access for <span className="mono">{data.username}</span> and notify the customer in Telegram.
              The panel can return one credit if this order used prepaid credit.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label className="mb-1 block text-xs text-muted-foreground">
                Reason (shown to user &amp; audit log)
              </Label>
              <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 rounded-md border border-border bg-muted/20 p-3 text-sm">
              <input
                type="checkbox"
                checked={cancelRefund}
                onChange={(e) => setCancelRefund(e.target.checked)}
              />
              <span>Refund 1 prepaid credit</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              Close
            </Button>
            <Button
              variant="destructive"
              disabled={cancelMut.isPending}
              onClick={() => cancelMut.mutate()}
            >
              <Trash2 className="mr-1 h-4 w-4" /> Cancel subscription
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {data.status === "pending" && (data.note || data.warning) && (
        <Card className="rail-warning flex items-start gap-2.5 border-warning/40 bg-warning/5 p-4 text-sm text-warning">
          <Wrench className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">SSH provisioning error</span> ·{" "}
            <span className="mono">{data.note || data.warning}</span>
          </div>
        </Card>
      )}

      {/* Section nav — a hairline tab-rail. The active tab is marked by a cyan
          underline, not a filled pill: structure from the rule, not a box. */}
      <div className="sticky top-14 z-10 -mt-1 flex gap-0.5 overflow-x-auto border-b border-border bg-background">
        {(
          [
            { id: "overview", label: "Overview", icon: Gauge },
            { id: "settings", label: "Settings", icon: SlidersHorizontal },
            { id: "nodes", label: "Nodes", icon: Server },
            { id: "devices", label: "Devices", icon: MonitorSmartphone },
            { id: "traffic", label: "Traffic", icon: Activity },
            { id: "configs", label: "Configs", icon: Link2 },
          ] as const
        )
          // ZIVPN nodes report neither devices nor traffic — drop the tabs
          // instead of showing permanently empty ones.
          .filter((s) => !(isZivpn && (s.id === "devices" || s.id === "traffic")))
          .map((s) => {

          const active = sec === s.id;
          const Icon = s.icon;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSec(s.id)}
              aria-pressed={active}
              className={`relative inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-body-sm font-medium transition-colors ${
                active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {s.label}
              {active && (
                <span
                  aria-hidden
                  className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* ZIVPN has no devices/traffic tabs — a stored selection falls back here. */}
      {(sec === "overview" || (isZivpn && (sec === "devices" || sec === "traffic"))) && (
        <>
          {isZivpn ? (
            /* ZIVPN reports no usage at all — show only what is real:
               identity, credential, host(s), assigned node and expiry. */
            <section className="space-y-2.5">
              <SectionRule label="Account" hint="ZiVPN UDP · no usage reported" />
              <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard
                  size="compact"
                  icon={KeyRound}
                  label="Username"
                  tone="primary"
                  value={detail?.loginUsername ?? data.username}
                  hint="ZiVPN reference"
                />
                <MetricCard
                  size="compact"
                  icon={Lock}
                  label="UDP password"
                  value={data.password || "—"}
                  hint="what the client authenticates with"
                />
                <MetricCard
                  size="compact"
                  icon={Globe2}
                  label={hostLabel.nodeNames.length > 1 ? "Hosts" : "Host"}
                  value={hostLabel.value}
                  hint={hostLabel.sub}
                />
                <MetricCard
                  size="compact"
                  icon={CalendarClock}
                  label="Expires"
                  value={formatRemaining(data.expiresAt)}
                  tone={(() => {
                    const ms = new Date(data.expiresAt).getTime() - Date.now();
                    if (ms <= 0) return "destructive";
                    if (ms < 3 * 86400_000) return "warning";
                    return "success";
                  })()}
                  hint={new Date(data.expiresAt).toLocaleDateString()}
                />
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard
                  size="compact"
                  icon={Network}
                  label="Port range"
                  value="6000-19999"
                  hint="UDP range the app dials"
                />
                <MetricCard
                  size="compact"
                  icon={Lock}
                  label="Obfs"
                  value="hu``hqb`c"
                  hint="built-in Salamander key"
                />
              </div>
              <AssignedNodesCard
                accountId={String(data.id)}
                accountUuid={data.accountUuid}
                uuid={data.uuid}
                username={data.username}
                loginUsername={detail?.loginUsername}
                protocol={data.protocol}
              />
            </section>
          ) : (
          <>
          {/* Live telemetry — each signal is its own content-sized card, not one
              flat row. Structure comes from a labelled hairline (the panel-wide
              idiom), and the cards reuse the standard MetricCard so this keeps the
              existing visual language. Two bands: real-time "now" signals up top
              (the connection anchor is wider), quota + identity below. */}
          <section className="space-y-2.5">
            <SectionRule label="Live telemetry" hint="real time · from the serving nodes">
              <StatusChip status={onlineCount > 0 ? "online" : "offline"} className="text-caption font-medium">
                {onlineCount > 0 ? "live" : "idle"}
              </StatusChip>
            </SectionRule>

            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                size="compact"
                className="sm:col-span-2"
                icon={Waypoints}
                label="Connection"
                tone={onlineCount > 0 ? "success" : undefined}
                live={onlineCount > 0}
                value={
                  onlineCount > 0
                    ? "Connected"
                    : hasEverConnected || lastSession
                      ? "Not connected"
                      : "Never connected"
                }
                hint={
                  onlineCount > 0
                    ? [
                        nodePresence?.onlineNodeId ?? nodePresence?.nodeId,
                        nodeOnline ? nodePresence?.ip || activeIps[0]?.ip : activeIps[0]?.ip,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "active now"
                    : lastSession
                      ? `last seen ${fmtAgo(Date.now() - lastSession.lastSeenAt)} ago · ${
                          lastSession.onlineNodeId ?? lastSession.nodeId
                        }`
                      : hasEverConnected
                        ? "No active session · service is running"
                        : "Awaiting first connection"
                }
              />
              <MetricCard
                size="compact"
                icon={Gauge}
                label="Live speed"
                tone="info"
                live={liveDownBps > 0 || liveUpBps > 0}
                value={`↓ ${formatBps(liveDownBps)}`}
                hint={`↑ ${formatBps(liveUpBps)} · cap ↓${speed(data.speedDnKbps)} / ↑${speed(data.speedUpKbps)} Mbps`}
              />
              <MetricCard
                size="compact"
                icon={MonitorSmartphone}
                label="Devices"
                value={data.ipLimit ? `${deviceCount} / ${data.ipLimit}` : `${deviceCount} / ∞`}
                tone={
                  data.ipLimit
                    ? deviceCount > data.ipLimit
                      ? "destructive"
                      : deviceCount >= data.ipLimit
                        ? "warning"
                        : "success"
                    : undefined
                }
                meter={data.ipLimit ? { value: (deviceCount / data.ipLimit) * 100 } : undefined}
                hint={nodeSpread > 1 ? `across ${nodeSpread} nodes` : "online now · all nodes"}
              />
            </div>

            <div
              className={`grid gap-2.5 sm:grid-cols-2 ${
                data.protocol !== "vless" && data.protocol !== "vmess" && data.protocol !== "trojan"
                  ? "xl:grid-cols-5"
                  : "xl:grid-cols-4"
              }`}
            >
              <MetricCard
                size="compact"
                icon={KeyRound}
                label="Username"
                tone="primary"
                value={
                  data.protocol === "ssh"
                    ? sshLoginName(data.username, data.id)
                    : (detail?.loginUsername ?? data.username)
                }
                hint={
                  data.protocol === "ssh"
                    ? "SSH login — use exactly this"
                    : data.protocol === "zivpn"
                      ? "ZiVPN reference"
                      : data.protocol === "mtproto"
                        ? "Name shown in the panel"
                        : "Client username"
                }
              />
              {data.protocol !== "vless" &&
                data.protocol !== "vmess" &&
                data.protocol !== "trojan" && (
                  <MetricCard size="compact" icon={Globe2} label="Host" value={hostLabel.value} hint={hostLabel.sub} />
                )}
              <MetricCard
                size="compact"
                icon={HardDrive}
                label="Data used"
                value={formatBytes(usedBytes)}
                hint={limitBytes ? `of ${formatBytes(limitBytes)} quota` : "unlimited quota"}
              />
              <MetricCard
                size="compact"
                icon={Database}
                label="Remaining"
                value={limitBytes ? formatBytes(remainingBytes) : "Unlimited"}
                tone={
                  limitBytes
                    ? remainingBytes / limitBytes > 0.3
                      ? "success"
                      : remainingBytes / limitBytes > 0.1
                        ? "warning"
                        : "destructive"
                    : undefined
                }
                meter={limitBytes ? { value: (remainingBytes / limitBytes) * 100 } : undefined}
                hint={limitBytes ? `${Math.round((remainingBytes / limitBytes) * 100)}% left` : "no cap set"}
              />
              <MetricCard
                size="compact"
                icon={CalendarClock}
                label="Expires"
                value={formatRemaining(data.expiresAt)}
                tone={(() => {
                  const ms = new Date(data.expiresAt).getTime() - Date.now();
                  if (ms <= 0) return "destructive";
                  if (ms < 3 * 86400_000) return "warning";
                  return "success";
                })()}
                hint={new Date(data.expiresAt).toLocaleDateString()}
              />
            </div>

          </section>

          <div className="grid gap-2.5 lg:grid-cols-5 lg:items-start">
            <div className="lg:col-span-2">
              <LastConnectedCard
                username={data.username}
                loginUsername={detail?.loginUsername}
                since={new Date(data.createdAt).getTime()}
                onlineNow={onlineCount}
                service={protoGroupOf(data.protocol)}
                accountIds={accountIds}
              />
            </div>

            <SectionCard
              icon={Gauge}
              title="Identity & quota"
              className="lg:col-span-3"
              compact
              bodyClassName="space-y-2.5"
            >
              {/* Usage, expiry, username, host and live connection state all
                  have their own cards above — this card keeps only what they
                  do not already show. */}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3 xl:grid-cols-4">
                <Field
                  label="Quota"
                  value={limitBytes ? formatBytes(limitBytes) : "Unlimited"}
                  mono
                />
                <Field label="Created" value={new Date(data.createdAt).toLocaleDateString()} mono />
                {data.telegramId && (
                  <div className="min-w-0">
                    <dt className="stat-label truncate">Telegram ID</dt>
                    <dd className="mono mt-0.5 truncate text-body-sm leading-tight">
                      <Link
                        to="/users"
                        search={{ tg: data.telegramId }}
                        className="text-primary hover:underline"
                        title="Open this user in the panel"
                      >
                        {data.telegramId}
                      </Link>
                    </dd>
                  </div>
                )}
              </dl>

              {isXrayProto(data.protocol) && (data.accountUuid || data.uuid) && (
                <dl className="grid gap-x-4 gap-y-2 border-t border-border/60 pt-2.5 sm:grid-cols-2">
                  {data.accountUuid && (
                    <Field label="Account UUID" value={data.accountUuid} mono secondary />
                  )}
                  {data.uuid && <Field label="Xray UUID" value={data.uuid} mono secondary />}
                </dl>
              )}
            </SectionCard>
          </div>

          </>
          )}
        </>
      )}

      {sec === "nodes" && (
        <PageSection
          title="Node assignment"
          hint="Nodes serving this account + the traffic each one measured"
        >
          <AssignedNodesCard
            accountId={String(data.id)}
            accountUuid={data.accountUuid}
            uuid={data.uuid}
            username={data.username}
            loginUsername={detail?.loginUsername}
            protocol={data.protocol}
          />
          <NodeMeasuredUsageCard
            accountId={String(data.id)}
            username={data.username}
            loginUsername={detail?.loginUsername}
            totals={nodeTotals}
          />
        </PageSection>
      )}

      {sec === "devices" && !isZivpn && (
        <PageSection title="Connected devices" hint="Live client IPs and per-node device breakdown">
          <ActiveIpsCard
            ips={activeIps}
            accountId={String(data.id)}
            accountUuid={data.accountUuid}
            uuid={data.uuid}
            ipNodes={ipNodes}
            ipConns={ipConns}
          />
          <FleetDevicesCard
            accountId={String(data.id)}
            username={data.username}
            loginUsername={detail?.loginUsername}
            service={protoGroupOf(data.protocol)}
          />
        </PageSection>
      )}

      {sec === "traffic" && !isZivpn && (
        <PageSection title="Traffic & usage" hint="Per-user history reconciled across every node">
          {(() => {
            const daily = detail?.traffic?.daily ?? [];
            const fine = (detail?.traffic as any)?.fine ?? [];
            const yearly: UsageBucket[] = daily.map((d: any) => ({
              t: new Date(d.day + "T00:00:00").toISOString(),
              rxBytes: d.rxBytes ?? 0,
              txBytes: d.txBytes ?? 0,
            }));
            const hourly: UsageBucket[] = fine.map((h: any) => ({
              t: h.t,
              rxBytes: h.rxBytes ?? 0,
              txBytes: h.txBytes ?? 0,
            }));
            // The nodes measure the same traffic the panel proxies, so summing both
            // sources double-counts it. Prefer whichever complete series is farther
            // ahead; merely having one recent node bucket must not hide older panel
            // history. Finally reconcile the chosen history to the authoritative
            // cumulative account counter. This covers counters that predate the
            // history ledger (upgrades/restarts) instead of showing 259 MiB above an
            // all-time value of 616 MiB for the same account.
            const nodeHours = hourlyBuckets(
              userSeries,
              data.id,
              data.username,
              detail?.loginUsername,
              sshSeriesLogin,
            );
            const nodeMinutes = minuteBuckets(
              userSeries,
              data.id,
              data.username,
              detail?.loginUsername,
              sshSeriesLogin,
            );
            // Live-first: hour buckets lag by up to an hour, so fold in every
            // minute bucket newer than the last hour bucket. Without this a user
            // who just connected saw only the previous (stale) totals.
            const lastHourT = nodeHours.length
              ? new Date(nodeHours[nodeHours.length - 1].t).getTime()
              : 0;
            const freshMinutes = nodeMinutes.filter(
              (m) => new Date(m.t).getTime() >= lastHourT + 3600_000,
            );
            const nodeBase = [...nodeHours, ...freshMinutes];
            const totalOf = (rows: UsageBucket[]) =>
              rows.reduce(
                (sum, row) => sum + (Number(row.rxBytes) || 0) + (Number(row.txBytes) || 0),
                0,
              );
            void totalOf;
            const chosen = pickHistory(nodeBase, yearly, usedBytes);
            const picked = chosen.rows;
            // Minute buckets come from the same node series; drop them too
            // when that series was rejected as larger than lifetime usage.
            const trustedMinutes = chosen.fromNode || !nodeBase.length ? nodeMinutes : [];
            // The bucket history is rendered EXACTLY as stored. No scaling, no
            // reconciliation, no estimation: the authoritative ledger (`usedBytes`)
            // owns lifetime usage and quota, the buckets own the time distribution.
            // If an upgraded install still holds pre-fix buckets that exceed the
            // ledger we say so explicitly instead of silently shrinking them.
            const legacyHistory = isLegacyHistory(picked, usedBytes);
            const downShare = null;
            const base = applyDownShare(picked, downShare);
            const nodeMinutesScaled = applyDownShare(trustedMinutes, downShare);
            const baseDown = base.reduce((s, b) => s + (Number(b.txBytes) || 0), 0);
            const baseUp = base.reduce((s, b) => s + (Number(b.rxBytes) || 0), 0);
            // ONE all-time number for the whole page: the authoritative ledger.
            const allTimeTotal = usedBytes;
            // Direction split is the MEASURED one; never re-proportioned to the
            // lifetime figure.
            const allTimeDown = baseDown;
            const allTimeUp = baseUp;

            const explorerRows = base.map((b) => ({
              t: b.t,
              rx: Number(b.rxBytes) || 0,
              tx: Number(b.txBytes) || 0,
            }));
            const rate = chosen.fromNode || !nodeBase.length
              ? liveRateFromSeries(
              userSeries,
              data.id,
              data.username,
              detail?.loginUsername,
              sshSeriesLogin,
            )
              : { downBps: 0, upBps: 0 };
            const liveNow = rate.downBps + rate.upBps > 0;

            // The graph and the period cards read the SAME unmodified buckets.
            const chartBase: ChartRow[] = base.map((b) => ({
              t: b.t,
              rxBytes: Number(b.rxBytes) || 0,
              txBytes: Number(b.txBytes) || 0,
            }));
            const panelFine = deltaRows(((detail?.traffic as any)?.fine ?? []) as ChartRow[]);
            const fineSrc: ChartRow[] = nodeMinutesScaled.length
              ? nodeMinutesScaled.map((b) => ({
                  t: b.t,
                  rxBytes: Number(b.rxBytes) || 0,
                  txBytes: Number(b.txBytes) || 0,
                }))
              : panelFine;

            return (
              <div className="space-y-4">
                {legacyHistory && (
                  // Display-only notice. It never touches usage, quota, node/user
                  // totals, billing or the authoritative ledger.
                  <div
                    data-testid="legacy-history-notice"
                    className="rail-warning rounded-xl border border-warning/40 bg-warning/5 px-3.5 py-2.5 text-xs text-muted-foreground"
                  >
                    Historical traffic may differ from lifetime usage ({formatBytes(usedBytes)}).
                  </div>
                )}
                <UsageExplorerCard
                  title={`${data.username} · data used`}
                  badge="vpn traffic (rx + tx)"
                  userPerspective
                  icon={HardDrive}
                  rows={explorerRows}
                  limitBytes={limitBytes}
                  // The rows below are the measured ledger; the cumulative counter
                  // can lag behind them (older installs, restarts). Showing the
                  // smaller of the two made "Per day 111 MiB" sit next to an
                  // "all-time 969 KB" on the SAME card. Report the larger.
                  allTimeBytes={allTimeTotal}
                  totalLabel="Used"
                  capLabel="Quota · remaining"
                  capEmptyHint="unlimited quota"
                  emptyHistoryHint="No monthly traffic recorded for this user yet."
                  footer={
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span
                        className={`inline-flex items-center gap-1.5 ${liveNow ? "text-success" : ""}`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${liveNow ? "bg-success online-dot-glow" : "bg-muted-foreground/50"}`}
                        />
                        {liveNow ? "live" : "idle"}
                      </span>
                      <span className="mono tabular-nums">
                        ↓ {(rate.downBps / 1e6).toFixed(2)} Mbps · ↑ {(rate.upBps / 1e6).toFixed(2)}{" "}
                        Mbps
                      </span>
                      <span>· all-time {formatBytes(usedBytes)} · refreshes every 4s</span>
                    </div>
                  }
                />
                <PeriodUsageGrid
                  yearly={base.length ? base : yearly}
                  hourly={nodeMinutesScaled.length ? nodeMinutesScaled : hourly}
                  liveTotal={allTimeTotal}
                  liveDownload={allTimeDown}
                  liveUpload={allTimeUp}
                  title={`${data.username} · usage by period`}
                  subtitle="Per-user · ↓ Download · ↑ Upload"
                  showProtocolSplit={false}
                  attributedSeries
                />
              </div>
            );
          })()}

          <SpeedSparkline id={id} liveDownBps={liveDownBps} liveUpBps={liveUpBps} />

          {(() => {
            // Recompute the same scaled series as above (the chart lives in its own
            // memo/IIFE) so the graph can never show a number the period cards
            // above it disagree with.
            const daily = detail?.traffic?.daily ?? [];
            const yearly: UsageBucket[] = daily.map((d: any) => ({
              t: new Date(d.day + "T00:00:00").toISOString(),
              rxBytes: d.rxBytes ?? 0,
              txBytes: d.txBytes ?? 0,
            }));
            const nodeHours = hourlyBuckets(
              userSeries,
              data.id,
              data.username,
              detail?.loginUsername,
              sshSeriesLogin,
            );
            const nodeMinutes = minuteBuckets(
              userSeries,
              data.id,
              data.username,
              detail?.loginUsername,
              sshSeriesLogin,
            );
            const lastHourT = nodeHours.length
              ? new Date(nodeHours[nodeHours.length - 1].t).getTime()
              : 0;
            const freshMinutes = nodeMinutes.filter(
              (m) => new Date(m.t).getTime() >= lastHourT + 3600_000,
            );
            const nodeBase = [...nodeHours, ...freshMinutes];
            const totalOf = (rows: UsageBucket[]) =>
              rows.reduce(
                (sum, row) => sum + (Number(row.rxBytes) || 0) + (Number(row.txBytes) || 0),
                0,
              );
            void totalOf;
            const chosen = pickHistory(nodeBase, yearly, usedBytes);
            const picked = chosen.rows;
            // Minute buckets come from the same node series; drop them too
            // when that series was rejected as larger than lifetime usage.
            const trustedMinutes = chosen.fromNode || !nodeBase.length ? nodeMinutes : [];
            // Buckets are drawn exactly as stored — no scaling, no reconciliation.
            const downShare = null;
            const base = applyDownShare(picked, downShare);
            const nodeMinutesScaled = applyDownShare(trustedMinutes, downShare);

            const chartBase: ChartRow[] = base.map((b) => ({
              t: b.t,
              rxBytes: Number(b.rxBytes) || 0,
              txBytes: Number(b.txBytes) || 0,
            }));
            const panelFine = deltaRows(((detail?.traffic as any)?.fine ?? []) as ChartRow[]);
            const fineSrc: ChartRow[] = nodeMinutesScaled.length
              ? nodeMinutesScaled.map((b) => ({
                  t: b.t,
                  rxBytes: Number(b.rxBytes) || 0,
                  txBytes: Number(b.txBytes) || 0,
                }))
              : panelFine;

            return (
              <DailyCandleChart
                daily={dailyFromRows(chartBase, [])}
                fine={windowSeries(fineSrc, 5 * 60_000, 60 * 60_000)}
                bihour={windowSeries(chartBase, 2 * 60 * 60_000, 24 * 60 * 60_000)}
                createdAt={data.createdAt}
              />
            );
          })()}
        </PageSection>
      )}
      {sec === "settings" && (
        <PageSection title="Account configuration">
          <SectionCard
            icon={SlidersHorizontal}
            title="Details"
            subtitle={
              <CardHeaderHint>
                <ProtocolBadge protocol={data.protocol} size="xs" /> · {data.id}
              </CardHeaderHint>
            }
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="col-span-full space-y-1.5">
                <Label>Expires</Label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    className="flex-1 min-w-[180px]"
                    type="date"
                    value={f.expiresAt?.slice(0, 10) ?? ""}
                    onChange={(e) =>
                      setF({ ...f, expiresAt: new Date(e.target.value).toISOString() })
                    }
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setF({ ...f, expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() })
                    }
                  >
                    +7d
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setF({ ...f, expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString() })
                    }
                  >
                    +30d
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setF({ ...f, expiresAt: new Date(Date.now() + 90 * 86400_000).toISOString() })
                    }
                  >
                    +90d
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setF({
                        ...f,
                        expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
                      })
                    }
                  >
                    +1y
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Telegram ID</Label>
                <Input
                  value={f.telegramId ?? ""}
                  onChange={(e) => setF({ ...f, telegramId: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>IP limit</Label>
                <NumberField
                  value={f.ipLimit ?? 0}
                  onChange={(e) => setF({ ...f, ipLimit: +e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Quota (GB)</Label>
                <NumberField
                  value={f.quotaGb ?? 0}
                  onChange={(e) => setF({ ...f, quotaGb: +e.target.value })}
                />
              </div>
              {/* The Telegram proxy has no per-user speed shaping. */}
              {data.protocol !== "mtproto" && (
              <>
              <div className="space-y-1.5">
                <Label>Download cap (Mbps)</Label>
                <NumberField
                  step="0.1"
                  min="0"
                  value={(f.speedDnKbps ?? 0) / 1000}
                  onChange={(e) => setF({ ...f, speedDnKbps: Math.round(+e.target.value * 1000) })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Upload cap (Mbps)</Label>
                <NumberField
                  step="0.1"
                  min="0"
                  value={(f.speedUpKbps ?? 0) / 1000}
                  onChange={(e) => setF({ ...f, speedUpKbps: Math.round(+e.target.value * 1000) })}
                />
              </div>
              <p className="col-span-full text-xs text-muted-foreground">
                Each server applies the cap across this account’s connections. Enter 0 for unlimited.
              </p>
              </>
              )}
              <div className="col-span-full rounded-xl border border-border p-4 space-y-2 bg-muted/20">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm">Daily data limit</Label>
                    <p className="text-xs text-muted-foreground">
                      Auto-locks when today's usage hits the cap. Releases automatically at 00:00
                      UTC.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-xs">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={!!f.dailyQuotaEnabled}
                      onChange={(e) => setF({ ...f, dailyQuotaEnabled: e.target.checked })}
                    />
                    {f.dailyQuotaEnabled ? "Enabled" : "Disabled"}
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <NumberField
                    min={0}
                    placeholder="e.g. 5"
                    value={f.dailyQuotaGb ?? 0}
                    disabled={!f.dailyQuotaEnabled}
                    onChange={(e) => setF({ ...f, dailyQuotaGb: +e.target.value })}
                  />
                  <span className="text-xs text-muted-foreground">GB / day</span>
                </div>
              </div>
              {(data.protocol === "ssh" || data.protocol === "zivpn") && (
                <div className="col-span-full space-y-1.5">
                  <Label>{data.protocol === "zivpn" ? "UDP password" : "Password"}</Label>
                  <Input
                    value={f.password ?? ""}
                    onChange={(e) => setF({ ...f, password: e.target.value })}
                  />
                  {data.protocol === "zivpn" && (
                    <p className="text-xs text-muted-foreground">
                      Per-user UDP password — saved here it is inserted into the ZIVPN daemon on
                      every node you selected for this account. The ZiVPN app uses the bundled
                      server’s built-in obfs (hu``hqb`c) and UDP port range 6000-19999; the
                      fleet OBFS value in Settings is stored on nodes but does not change the wire
                      key. Revoking or expiring this account removes only this password.
                    </p>
                  )}
                </div>
              )}
              {["vless", "vmess", "trojan"].includes(data.protocol) && (
                <div className="col-span-full rounded-lg border border-border bg-muted/10 p-4 space-y-3">
                  <div className="flex items-center gap-2 stat-label">
                    <Layers className="h-3.5 w-3.5 text-muted-foreground" /> Xray protocol &amp;
                    transports
                  </div>
                  <div>
                    <Label className="text-xs">Protocol</Label>
                    <div className="mt-1.5 grid grid-cols-3 gap-2">
                      {(["vless", "vmess", "trojan"] as const).map((p) => {
                        const active = (f.protocol ?? data.protocol) === p;
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setF({ ...f, protocol: p })}
                            className={`rounded-md border px-2 py-2 text-xs font-semibold transition ${
                              active
                                ? "border-primary bg-primary/10 text-primary"
                                : "border-border bg-background/60 hover:bg-muted"
                            }`}
                          >
                            {p}
                          </button>
                        );
                      })}
                    </div>
                    {f.protocol && f.protocol !== data.protocol && (
                      <p className="mt-2 text-xs text-warning">
                        Switching protocol revokes the current inbound entry and reprovisions under{" "}
                        {String(f.protocol).toUpperCase()}. Clients will need the new config link.
                      </p>
                    )}
                  </div>
                  <div>
                    <Label className="text-xs">Enabled transports</Label>
                    <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {XRAY_TRANSPORTS.map((t) => {
                        const current =
                          (f.transports as XrayTransport[] | undefined) ??
                          (data.transports as XrayTransport[] | undefined) ??
                          [];
                        const on = current.includes(t);
                        return (
                          <button
                            key={t}
                            type="button"
                            onClick={() => {
                              const next = on ? current.filter((x) => x !== t) : [...current, t];
                              setF({ ...f, transports: next });
                            }}
                            className={`rounded-md border px-2 py-2 text-xs font-medium transition ${
                              on
                                ? "border-primary bg-primary/10 text-primary"
                                : "border-border bg-background/60 hover:bg-muted"
                            }`}
                          >
                            {XRAY_TRANSPORT_LABELS[t]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Node assignment — available for EVERY protocol (ssh, zivpn and
                xray alike). It used to live inside the Xray-only block, which
                made SSH accounts impossible to assign or de-assign nodes for. */}
              <div className="col-span-full rounded-lg border border-border bg-muted/10 p-4">
                <div className="mb-2 flex items-center gap-2 stat-label">
                  <Server className="h-3.5 w-3.5 text-muted-foreground" /> Assigned nodes
                </div>
                {/* Nodes that receive the protocol/transport picks above */}
                <div>
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">
                      Nodes{" "}
                      {scopeNodes.length === 0
                          ? "(select at least one node)"
                          : `(${scopeNodes.length} selected)`}
                    </Label>
                    <div className="flex gap-2 text-xs">
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => {
                          scopeEdits.current = true;
                          setScopeNodes(listNodes().map((n) => n.id));
                        }}
                      >
                        All
                      </button>
                    </div>
                  </div>
                  <div className="mt-1.5 grid gap-1.5">
                    {listNodes().map((n) => {
                      // Every checkbox is literal membership. No implicit
                      // local/default assignment exists for an account.
                      const on = scopeNodes.includes(n.id);
                      return (
                        <label
                          key={n.id}
                          className={`flex items-center gap-2 rounded-md border p-2 text-sm ${on ? "bg-background/60" : "bg-muted/20 opacity-60"}`}
                        >
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={on}
                            onChange={(e) => {
                              // First interaction locks the account into
                              // `restricted: true` — from here on, "unchecked"
                              // means unchecked, not "all nodes".
                              const base = scopeNodes;
                              const next = e.target.checked
                                ? Array.from(new Set([...base, n.id]))
                                : base.filter((x) => x !== n.id);
                              scopeEdits.current = true;
                              setScopeNodes(next);
                            }}
                          />
                          <span>
                            <CountryFlag code={n.country} /> <span className="mono">{n.id}</span>
                          </span>
                          <span className="ml-auto text-xs text-muted-foreground">
                            {n.tag || ""}
                          </span>
                        </label>
                      );
                    })}
                    {listNodes().length === 0 && (
                      <div className="text-xs text-muted-foreground">No nodes yet.</div>
                    )}
                  </div>
                  {scopeNodes.length === 0 && (
                    <p className="mt-1.5 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-xs text-warning dark:text-warning">
                      An account must have at least one assigned node. Pick a node before saving.
                    </p>
                  )}
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {data.protocol === "ssh"
                      ? "This SSH user is provisioned on every ticked node. Unticking a node removes the Linux user (and its host) from that node."
                      : "The protocol + transports selected above apply to every selected node. Unticking a node removes its configs from this user."}
                  </p>
                </div>
              </div>

              {isXrayProto(data.protocol) && (
                <div className="col-span-full">
                  <NodeConfigPicker
                    nodeIds={scopeNodes}
                    protocols={[data.protocol]}
                    transports={{ [data.protocol]: f.transports ?? data.transports ?? ["ws"] }}
                    value={configIds}
                    onChange={(ids) => { configEdits.current = true; setConfigIds(ids); }}
                  />
                </div>
              )}

              {data.protocol !== "zivpn" && data.protocol !== "mtproto" && (
                <div className="col-span-full rounded-lg border border-border bg-muted/10 p-4">
                  <div className="mb-2 flex items-center gap-2 stat-label">
                    <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" /> Per-user
                    permissions
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between rounded-md border bg-background/60 p-3">
                      <div>
                        <div className="text-sm font-medium">Allow torrents (BitTorrent)</div>
                        <div className="text-xs text-muted-foreground">
                          Torrents are allowed unless blocking is turned on for the server (Routing
                          page). Turn this on to keep this user allowed even on servers that block.
                        </div>
                      </div>
                      <label className="relative inline-flex cursor-pointer items-center">
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={!(f.blockTorrent ?? true)}
                          onChange={(e) => setF({ ...f, blockTorrent: !e.target.checked })}
                        />
                        <div className="h-6 w-11 rounded-full bg-muted transition peer-checked:bg-primary" />
                        <div className="absolute left-1 h-4 w-4 rounded-full bg-background transition peer-checked:translate-x-5" />
                      </label>
                    </div>
                    <div className="flex items-center justify-between rounded-md border bg-background/60 p-3">
                      <div>
                        <div className="text-sm font-medium">Unlock all sites</div>
                        <div className="text-xs text-muted-foreground">
                          Bypass the global site blocklist for this user.
                        </div>
                      </div>
                      <label className="relative inline-flex cursor-pointer items-center">
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={f.unlockAll ?? false}
                          onChange={(e) => setF({ ...f, unlockAll: e.target.checked })}
                        />
                        <div className="h-6 w-11 rounded-full bg-muted transition peer-checked:bg-primary" />
                        <div className="absolute left-1 h-4 w-4 rounded-full bg-background transition peer-checked:translate-x-5" />
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {(isXrayProto(data.protocol) || data.protocol === "ssh") && (
                <div className="col-span-full">
                  <OutboundPicker accountId={id} protocol={data.protocol} nodeIds={getScope(scopeAccount).nodes} />
                </div>
              )}

              <div className="col-span-full grid grid-cols-1 gap-3">
                {(isXrayProto(data.protocol) || data.protocol === "ssh") && (
                  <CdnAccessPicker
                    group={data.protocol === "ssh" ? "ssh" : "xray"}
                    xrayProtos={
                      data.protocol === "ssh"
                        ? undefined
                        : [data.protocol as "vless" | "vmess" | "trojan"]
                    }
                    value={f.cdnIds ?? []}
                    cdnOnly={cdnOnlyNow}
                    onChange={(ids) =>
                      setF((previous) => ({ ...previous, cdnIds: ids }))
                    }
                    onCdnOnly={isXrayProto(data.protocol)
                      ? (v) => setF((previous) => ({ ...previous, cdnOnly: v }))
                      : undefined}
                  />
                )}
                {!cdnOnlyNow && isXrayProto(data.protocol) && (
                  <CfPortPicker
                    tlsPort={Number(f.cfTlsPort) || 0}
                    ntlsPort={Number(f.cfNtlsPort) || 0}

                    onTlsPort={(p) => setF({ ...f, cfTlsPort: p })}
                    onNtlsPort={(p) => setF({ ...f, cfNtlsPort: p })}
                  />
                )}
                {data.protocol !== "ssh" && data.protocol !== "zivpn" && data.protocol !== "mtproto" && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-4">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Show individual configs</div>
                      <div className="text-xs text-muted-foreground">
                        Let this customer copy individual configs in Telegram and on their subscription page.
                      </div>
                    </div>
                    <label className="relative inline-flex cursor-pointer items-center shrink-0">
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={!!f.showRaw}
                        onChange={(e) => setF({ ...f, showRaw: e.target.checked })}
                      />
                      <div className="h-6 w-11 rounded-full bg-muted transition peer-checked:bg-primary" />
                      <div className="absolute left-1 h-4 w-4 rounded-full bg-background transition peer-checked:translate-x-5" />
                    </label>
                  </div>
                )}
              </div>

              <div className="col-span-full rounded-lg border border-border bg-muted/10 p-4">
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-2 stat-label">
                    <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" /> Traffic reset
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (
                        !confirm("Reset used traffic to 0 now? (Historical usage stats are kept.)")
                      )
                        return;
                      resetTraffic.mutate();
                    }}
                    disabled={resetTraffic.isPending}
                  >
                    {resetTraffic.isPending ? "Resetting…" : "Reset now"}
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-md border bg-background/60 p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">Auto-reset traffic counter</div>
                    <div className="text-xs text-muted-foreground">
                      Runs on schedule. Historical stats/graphs are kept — only the current-cycle
                      counter goes to 0.
                      {data.lastResetAt
                        ? ` Last reset: ${new Date(data.lastResetAt).toLocaleString()}.`
                        : ""}
                    </div>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      type="checkbox"
                      className="peer sr-only"
                      checked={f.resetEnabled ?? false}
                      onChange={(e) =>
                        setF({
                          ...f,
                          resetEnabled: e.target.checked,
                          resetIntervalDays: f.resetIntervalDays || 30,
                        })
                      }
                    />
                    <div className="h-6 w-11 rounded-full bg-muted transition peer-checked:bg-primary" />
                    <div className="absolute left-1 h-4 w-4 rounded-full bg-background transition peer-checked:translate-x-5" />
                  </label>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {[
                    { d: 1, l: "Daily" },
                    { d: 3, l: "3 days" },
                    { d: 7, l: "Weekly" },
                    { d: 30, l: "Monthly" },
                  ].map((o) => (
                    <button
                      key={o.d}
                      type="button"
                      onClick={() => setF({ ...f, resetIntervalDays: o.d })}
                      className={`rounded-md border px-2 py-1.5 text-xs transition ${
                        (f.resetIntervalDays ?? 0) === o.d
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border bg-background/60 hover:bg-muted"
                      }`}
                    >
                      {o.l}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Save changes to apply. Manual reset does not delete history — it only zeroes the
                  current counter.
                </p>
              </div>
            </div>

            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
              <Button variant="destructive" onClick={() => confirm("Delete?") && remove.mutate()}>
                <Trash2 className="mr-1 h-4 w-4" /> Delete
              </Button>
              <Button
                onClick={() => save.mutate()}
                disabled={save.isPending}
                className={
                  justSaved
                    ? "bg-success hover:bg-success text-success-foreground transition-all"
                    : "transition-all"
                }
              >
                {justSaved ? (
                  <>
                    <Check className="mr-1 h-4 w-4" /> Saved!
                  </>
                ) : save.isPending ? (
                  <>
                    <Save className="mr-1 h-4 w-4 animate-pulse" /> Saving…
                  </>
                ) : (
                  <>
                    <Save className="mr-1 h-4 w-4" /> Save changes
                  </>
                )}
              </Button>
            </div>
          </SectionCard>
        </PageSection>
      )}

      {sec === "configs" && (
        <PageSection title="Connections & configs">
          {(data.protocol === "ssh" || data.protocol === "zivpn") && (
            <SectionCard
              icon={Terminal}
              title="Account summary"
              meta={
                <CopyButton
                  variant="outline"
                  size="sm"
                  text={() => document.getElementById("account-summary-pre")?.innerText ?? ""}
                  label="Copy"
                  copiedLabel="Copied!"
                />
              }
            >
              <pre
                id="account-summary-pre"
                className="whitespace-pre overflow-x-auto rounded-xl border border-border bg-background/60 p-4 font-mono text-xs leading-relaxed"
              >
                {buildAccountSummary(data, detail, limitBytes, remainingBytes, profiles)}
              </pre>
            </SectionCard>
          )}

          {isWgProtocol(data.protocol) && <WireguardConfigs accountId={data.id} />}
          {data.protocol === "mtproto" && <MtprotoLinks accountId={data.id} />}

          {data.protocol !== "ssh" && data.protocol !== "zivpn" && !isNodeOnlyProtocol(data.protocol) && (
            <SectionCard
              icon={Waypoints}
              title="Connection profiles"
              subtitle={
                <CardHeaderHint>
                  {directProfiles.length} direct {directProfiles.length === 1 ? "profile" : "profiles"}
                </CardHeaderHint>
              }
              meta={
                <CopyButton
                  variant="outline"
                  size="sm"
                  text={() => detail?.subscriptionUrl ?? ""}
                  label="User status link"
                  copiedLabel="Link copied!"
                />
              }
            >
              {directProfiles.length > 0 ? (
                <ConnectionList profiles={directProfiles} username={data.username} />
              ) : (
                <EmptyState
                  inset
                  icon={Waypoints}
                  title={scopesHydrated() ? "No connection profiles yet" : "Loading assigned profiles"}
                  description={scopesHydrated() ? "Check the assigned nodes, enabled transports, and saved custom profiles." : undefined}
                />
              )}
              {scopesHydrated() && <NodeGaps account={data} />}
            </SectionCard>
          )}

          {data.protocol !== "ssh" &&
            data.protocol !== "zivpn" &&
            !isNodeOnlyProtocol(data.protocol) &&
            (cdnProfiles.length > 0 || (detail?.cdns ?? []).length > 0) && (
              <SectionCard
                icon={Globe2}
                title="CDN connections"
                subtitle={
                  <CardHeaderHint>
                    {(detail?.cdns ?? []).map((c: { name?: string; url?: string }) => `${c.name || "CDN"} · ${c.url || ""}`).join("  ·  ")}
                  </CardHeaderHint>
                }
              >
                {cdnProfiles.length ? (
                  <ConnectionList profiles={cdnProfiles} variant="cdn" username={data.username} />
                ) : (
                  <EmptyState
                    inset
                    icon={Globe2}
                    title="No CDN connections for this account"
                    description="The assigned CDN does not cover this account's nodes or transports. CDNs carry WebSocket and xHTTP only."
                  />
                )}
              </SectionCard>
            )}

          <SubscriptionCard
            accountId={data.id}
            isSsh={data.protocol === "ssh" || data.protocol === "zivpn"}
            online={nodeOnline}
            devices={onlineCount}
            nodes={nodeSpread}
          />
        </PageSection>
      )}
    </PageBody>
  );
}

function NodeGaps({ account }: { account: any }) {
  const gaps = explainNodeGaps(account);
  if (!gaps.length) return null;
  return (
    <div className="mt-3 rounded-lg border border-warning/30 bg-warning/5 p-3">
      <div className="text-caption font-medium text-warning">
        Nodes with no configs
      </div>
      <ul className="mt-1.5 space-y-1">
        {gaps.map((g: { nodeId: string; reason: string }) => (
          <li key={g.nodeId} className="text-xs text-muted-foreground">
            <span className="mono text-foreground">{g.nodeId}</span> — {g.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  value2,
  sub,
  tone,
}: {
  icon: any;
  label: string;
  value: string;
  value2?: string;
  sub: string;
  tone?: "good" | "warn" | "bad";
}) {
  // Flat band cell (matches StatCard): the GRID_* wrapper draws the hairline
  // frame + separators, so this owns no border or box. Tone survives only as a
  // restrained value colour for genuinely semantic states (quota low, expiring,
  // over device cap) — never as a coloured chip or rail.
  const valueCls =
    tone === "good"
      ? "text-success"
      : tone === "warn"
        ? "text-warning"
        : tone === "bad"
          ? "text-destructive"
          : "text-foreground";
  return (
    <div className="flex min-w-0 flex-col gap-2.5 px-4 py-3.5">
      <div className="flex items-center gap-2">
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <StatLabel className="truncate">{label}</StatLabel>
      </div>
      <div className="min-w-0">
        <div
          className={`mono truncate text-[1.3rem] font-semibold leading-none tracking-tight tabular-nums ${valueCls}`}
          title={value}
        >
          {value}
        </div>
        {value2 && (
          <div
            className={`mono mt-1 truncate text-[1.3rem] font-semibold leading-none tracking-tight tabular-nums ${valueCls}`}
            title={value2}
          >
            {value2}
          </div>
        )}
        <div className="mt-1.5 truncate text-caption font-medium leading-snug text-muted-foreground" title={sub}>
          {sub}
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  mono,
  secondary,
}: {
  label: string;
  value: string;
  mono?: boolean;
  /** Technical detail (UUIDs, ids): kept available but visually quieter. */
  secondary?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="stat-label truncate">{label}</dt>
      <dd
        title={value}
        className={cn(
          "mt-0.5 truncate leading-tight",
          mono && "mono tabular-nums",
          secondary ? "text-caption text-muted-foreground" : "text-body-sm text-foreground",
        )}
      >
        {value}
      </dd>
    </div>
  );
}


function speed(kbps: number) {
  return kbps ? `${(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)}` : "∞";
}

function formatBps(bps: number) {
  if (!bps || bps < 1) return "0 bps";
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 2 : v < 100 && i > 0 ? 1 : 0)} ${units[i]}`;
}

const USER_SPEED_RANGES: { value: SpeedRange; label: string }[] = [
  { value: "live", label: "Live" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "all", label: "All time" },
];

function SpeedSparkline({
  id,
  liveDownBps = 0,
  liveUpBps = 0,
}: {
  id: string;
  liveDownBps?: number;
  liveUpBps?: number;
}) {
  const { data } = useQuery({
    queryKey: ["account-rate", id],
    queryFn: () => api.accounts.rateHistory(id, 1440),
    refetchInterval: 15000,
  });
  const [range, setRange] = useState<SpeedRange>("live");
  // Per-user throughput is kept in per-minute buckets that survive reloads, so
  // daily / weekly / monthly / all-time keep stacking instead of resetting to
  // the server's 24h rolling window.
  const histKey = `acct:${id}`;
  const [hist, setHist] = useState<SpeedBucket[]>([]);
  // Rolling in-browser samples of the live meter. The server's rateHistory is
  // empty for accounts served by a remote node, which is why the badge could
  // read 10 Mbps while the chart said "no traffic recorded".
  const [liveSamples, setLiveSamples] = useState<{ t: number; down: number; up: number }[]>([]);
  useEffect(() => {
    setHist(readSpeedHistory(histKey));
  }, [histKey]);
  // Sample on a steady 1 s tick. Reading the rates from a ref keeps the
  // interval alive across prop changes, and a steady (even zero) rate still
  // produces samples, so the chart draws a real line instead of one point.
  const liveRateRef = useRef({ down: liveDownBps, up: liveUpBps });
  liveRateRef.current = { down: liveDownBps, up: liveUpBps };
  useEffect(() => {
    const sample = () => {
      const { down, up } = liveRateRef.current;
      setHist(recordSpeed(histKey, down, up));
      setLiveSamples((prev) => [...prev, { t: Date.now(), down, up }].slice(-180));
    };
    sample();
    const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [histKey]);

  const livePoints = useMemo(() => {
    const merged = new Map<number, { t: number; label: string; down: number; up: number }>();
    const put = (t: number, down: number, up: number) => {
      const cur = merged.get(t);
      if (cur) {
        cur.down = Math.max(cur.down, down);
        cur.up = Math.max(cur.up, up);
        return;
      }
      merged.set(t, {
        t,
        label: new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        down,
        up,
      });
    };
    for (const p of data ?? []) put(new Date(p.ts).getTime(), p.downBps, p.upBps);
    for (const s of liveSamples) put(s.t, s.down, s.up);
    return [...merged.values()].sort((a, b) => a.t - b.t);
  }, [data, liveSamples]);
  const histPoints = useMemo(
    () =>
      speedInRange(hist, range).map((p) => ({
        t: p.ts,
        label: formatSpeedTick(p.ts, range),
        down: p.down,
        up: p.up,
      })),
    [hist, range],
  );
  const rawPoints = range === "live" ? livePoints : histPoints;
  const summary = useMemo(() => speedSummary(hist, range), [hist, range]);
  // A quiet link is real data: draw a flat zero baseline across the selected
  // window instead of an empty "awaiting data" panel.
  const points = useMemo(() => {
    if (rawPoints.length >= 2 || range === "live") return rawPoints;
    const span =
      range === "daily"
        ? 24 * 3600_000
        : range === "weekly"
          ? 7 * 24 * 3600_000
          : range === "monthly"
            ? 30 * 24 * 3600_000
            : 24 * 3600_000;
    const end = Date.now();
    const steps = 24;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const t = end - span + (span / steps) * i;
      return { t, label: formatSpeedTick(t, range), down: 0, up: 0 };
    });
  }, [rawPoints, range]);
  const hasData = points.length >= 2;

  const peakDown =
    range === "live" ? points.reduce((m, p) => Math.max(m, p.down), 0) : summary.peakDown;
  const peakUp = range === "live" ? points.reduce((m, p) => Math.max(m, p.up), 0) : summary.peakUp;
  const rangeLabel =
    range === "live"
      ? "last 24h"
      : (USER_SPEED_RANGES.find((r) => r.value === range)?.label ?? "").toLowerCase();
  // Fixed window per tab: the whole selected period is always on screen, so
  // the line no longer scrolls away as new samples arrive.
  const now = Date.now();
  const spanMs =
    range === "daily"
      ? 24 * 3600_000
      : range === "weekly"
        ? 7 * 24 * 3600_000
        : range === "monthly"
          ? 30 * 24 * 3600_000
          : 0;
  const xDomain: [number | string, number | string] = spanMs
    ? [now - spanMs, now]
    : ["dataMin", "dataMax"];
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight">Speed history · {rangeLabel}</h3>
          <p className="mt-0.5 text-micro font-medium text-muted-foreground/70">
            Peak ↓ {formatBps(peakDown)} · ↑ {formatBps(peakUp)}
            {range !== "live"
              ? ` · avg ↓ ${formatBps(summary.avgDown)} · ↑ ${formatBps(summary.avgUp)}`
              : ""}
            {" · "}
            {points.length} samples
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Tabs value={range} onValueChange={(v) => setRange(v as SpeedRange)} className="min-w-0">
            <TabsList className="h-9 w-full justify-start overflow-x-auto rounded-lg bg-muted/20 p-1 lg:w-auto">
              {USER_SPEED_RANGES.map((r) => (
                <TabsTrigger
                  key={r.value}
                  value={r.value}
                  className="shrink-0 px-3 text-micro font-medium"
                >
                  {r.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Badge variant="outline" className="mono shrink-0 text-micro tabular-nums">
            ↓{formatBps(liveDownBps)} / ↑{formatBps(liveUpBps)}
          </Badge>
        </div>
      </div>
      <div className="h-56 rounded-xl border border-border/40 bg-muted/5 p-3">
        {!hasData ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-micro font-medium text-muted-foreground/50">Awaiting data</p>
            <p className="mt-1 max-w-[260px] text-xs text-muted-foreground/50">
              {range === "live"
                ? "No traffic recorded yet — data appears as the user connects."
                : "No history for this range yet — it builds up while the panel is open."}
            </p>
          </div>
        ) : (

          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <defs>
                <linearGradient id={`dn-${id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-3)" stopOpacity={0.7} />
                  <stop offset="100%" stopColor="var(--chart-3)" stopOpacity={0.05} />
                </linearGradient>
                <linearGradient id={`up-${id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-5)" stopOpacity={0.6} />
                  <stop offset="100%" stopColor="var(--chart-5)" stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="var(--muted-foreground)"
                strokeOpacity={0.35}
              />
              <XAxis
                dataKey="t"
                type="number"
                domain={xDomain as any}
                allowDataOverflow
                scale="time"
                minTickGap={28}
                tickFormatter={(v) =>
                  range === "live"
                    ? new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                    : formatSpeedTick(v, range)
                }
                tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                stroke="var(--border)"
              />
              <YAxis
                domain={[0, (max: number) => (max > 0 ? max * 1.15 : 1000)]}
                tickFormatter={(v) => formatBps(v)}
                tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                stroke="var(--border)"
                width={70}
              />
              <Tooltip
                contentStyle={{
                  background: "var(--popover)",
                  color: "var(--popover-foreground)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
                labelStyle={{ color: "var(--popover-foreground)" }}
                itemStyle={{ color: "var(--popover-foreground)" }}
                labelFormatter={(v) => new Date(v as number).toLocaleString()}
                formatter={(v: number, k) => [formatBps(v), k === "down" ? "Download" : "Upload"]}
              />
              <Area
                type="monotone"
                dataKey="down"
                stroke="var(--chart-3)"
                fill={`url(#dn-${id})`}
                strokeWidth={2.5}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="up"
                stroke="var(--chart-5)"
                fill={`url(#up-${id})`}
                strokeWidth={2.5}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}

/** UUID credentials only exist for Xray protocols (SSH / ZiVPN log in by password). */
const isXrayProto = (p: string) => p === "vless" || p === "vmess" || p === "trojan";

function OutboundPicker({ accountId, protocol, nodeIds }: { accountId: string; protocol: string; nodeIds?: string[] }) {
  const qc = useQueryClient();
  const { data: outbounds = [], isSuccess: loaded } = useQuery({
    queryKey: ["outbounds"], queryFn: () => api.outbounds.list(), staleTime: 30_000,
  });
  const assignments = useQuery({ queryKey: ["account-outbounds"], queryFn: loadOutboundScopes });
  const byNode = assignments.data?.[accountId]?.byNode ?? {};
  const nodes = listNodes().filter((node) =>
    node.status !== "disabled" && (!nodeIds || nodeIds.some((id) =>
      [node.id, node.uuid].some((ref) => ref?.toLowerCase() === id.toLowerCase()),
    )),
  );
  const save = useMutation({
    mutationFn: ({ nodeId, outboundId }: { nodeId: string; outboundId: string }) =>
      saveNodeOutbound(accountId, nodeId, outboundId, nodes.find((node) => node.id === nodeId)?.uuid),
    onSuccess: (scopes, { nodeId }) => {
      qc.setQueryData(["account-outbounds"], scopes);
      toast.success("Outbound preference saved", { important: true });
      const node = nodes.find((entry) => entry.id === nodeId);
      if (!node) return;
      void import("@/lib/nodes-store").then(async ({ pushNodeUsers }) => {
        const delivery = await pushNodeUsers(node, { freshOutbounds: true });
        if (!delivery.applied || !delivery.ok) toast.warning(delivery.detail);
      }).catch(() => toast.warning("Node delivery could not be confirmed"));
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/10 p-4">
      <div>
        <h3 className="text-sm font-semibold">Outbound routing</h3>
        <p className="text-xs text-muted-foreground">Choose a route for this account on each node.</p>
      </div>
      {nodes.length === 0 && <p className="text-xs text-muted-foreground">Save a node assignment before choosing an outbound.</p>}
      {assignments.isError && <button type="button" className="text-xs text-destructive underline" onClick={() => void assignments.refetch()}>Retry loading assignments</button>}
      {nodes.map((node) => {
        const usable = outbounds.filter((outbound) => {
          const installed = outbound.config?.nodeId;
          const supported = protocol !== "ssh" || ["warp", "warp_cf"].includes(outbound.kind);
          return supported && outbound.status === "active" &&
            (!installed || [node.id, node.uuid].includes(installed));
        });
        const selected = byNode[node.id] ?? byNode[node.uuid] ?? "";
        const custom = usable.filter((outbound) => outbound.kind !== "direct");
        const direct = usable.filter((outbound) => outbound.kind === "direct");
        return (
          <label key={node.id} className="grid gap-1.5 rounded-md border px-3 py-2 sm:grid-cols-2 sm:items-center">
            <span className="truncate text-xs font-medium"><CountryFlag code={node.country} /> {node.tag || node.id}</span>
            <select
              className="h-9 w-full rounded-md border bg-background px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring"
              aria-label={`Outbound for ${node.tag || node.id}`}
              disabled={save.isPending || assignments.isPending || assignments.isError || !loaded}
              value={selected}
              onChange={(event) => save.mutate({ nodeId: node.id, outboundId: event.target.value })}
            >
              <option value="">Node default</option>
              {selected && !usable.some(({ id }) => id === selected) && (
                <option value={selected} disabled>Saved outbound unavailable</option>
              )}
              {direct.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              {custom.length > 0 && (
                <optgroup label="Custom outbounds">
                  {custom.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </optgroup>
              )}
            </select>
          </label>
        );
      })}
      {save.isPending && <p role="status" className="text-xs text-muted-foreground">Saving route…</p>}
    </div>
  );
}

/** Bytes each node measured for this user — the report-back side of the loop. */
function NodeMeasuredUsageCard({
  accountId,
  username,
  loginUsername,
  totals,
}: {
  accountId: string;
  username: string;
  loginUsername?: string;
  totals: ReturnType<typeof useNodeUserTotals>;
}) {
  const rows = usageByNodeForNames(totals, accountId, username, loginUsername);
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  const nodes = listNodes();
  const nameFor = (nodeId: string) => {
    if (isRetiredLedgerKey(nodeId)) {
      const base = String(nodeId).slice(0, -RETIRED_LEDGER_SUFFIX.length);
      const old = nodes.find((x) => String(x.id) === base);
      return `${old?.tag || base} (deleted node)`;
    }
    const n = nodes.find((x) => String(x.id) === String(nodeId));
    return n ? `${flagFor(n.country) ?? ""} ${n.tag || n.id}`.trim() : nodeId;
  };
  return (
    <SectionCard
      icon={Network}
      title="Traffic reported by nodes"
      meta={
        <span className="mono text-sm font-semibold text-foreground">{formatBytes(total)}</span>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          inset
          icon={Network}
          title="No measured traffic yet"
          description={
            <>
              No node has measured traffic for{" "}
              <span className="mono text-foreground">{username}</span> yet. Once the user connects,
              each node reports real counters here every 15 s.
            </>
          }
        />
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => (
            <div
              key={r.nodeId}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/15 px-3 py-2"
            >
              <span className="truncate text-sm font-medium">{nameFor(r.nodeId)}</span>
              <span className="mono text-sm text-muted-foreground">{formatBytes(r.bytes)}</span>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function ActiveIpsCard({
  ips,
  accountId,
  accountUuid,
  uuid,
  ipNodes,
  ipConns,
}: {
  ips: {
    ip: string;
    country?: string;
    lastSeen: string;
    device?: string;
    software?: string;
    host?: string;
    port?: string;
  }[];
  accountId: string;
  accountUuid?: string;
  uuid?: string;
  ipNodes?: Record<string, string[]>;
  ipConns?: Record<string, number>;
}) {
  const [open, setOpen] = useState(true);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const allNodes = listNodes();
  // Only nodes this account is actually scoped to can serve its traffic.
  const nodes = useMemo(
    () => allNodes.filter((n) => scopeAllowsNode({ id: accountId, accountUuid, uuid }, n.id, n)),
    [allNodes, accountId, accountUuid, uuid],
  );
  const nodesOf = (r: { ip: string; host?: string }) => {
    // The node itself told us which IP it serves — that beats any guess.
    const reported = ipNodes?.[r.ip] ?? [];
    if (reported.length) {
      const byReport = reported
        .map((id) => allNodes.find((n) => n.id === id))
        .filter((node): node is (typeof allNodes)[number] => Boolean(node));
      if (byReport.length) return byReport;
    }
    const h = (r.host || "").toLowerCase();
    if (h) {
      const byHost = nodes.find(
        (n) =>
          h === (n.ip || "").toLowerCase() ||
          h === (n.panelDomain || "").toLowerCase() ||
          h === (n.vpnDomain || "").toLowerCase() ||
          (n.panelDomain && h.endsWith("." + n.panelDomain.toLowerCase())) ||
          (n.vpnDomain && h.endsWith("." + n.vpnDomain.toLowerCase())),
      );
      if (byHost) return [byHost];
    }
    if (nodes.length === 0) return [];
    let hh = 5381;
    const key = r.ip || "";
    for (let i = 0; i < key.length; i++) hh = ((hh << 5) + hh + key.charCodeAt(i)) >>> 0;
    return [nodes[hh % nodes.length]];
  };
  // Show real client IPs plus synthetic proxied sessions ("via CDN/Nginx")
  // so SSH-over-WS users still appear as online even when the real IP is
  // masked by the loopback proxy.
  const realIps = ips.filter((r) => !/^via\s/i.test(r.ip));
  const proxiedIps = ips.filter((r) => /^via\s/i.test(r.ip));
  const displayIps = [...realIps, ...proxiedIps];
  const connsOf = (ip: string) => Math.max(1, ipConns?.[ip] ?? 1);
  // Devices, not addresses: one NAT IP can carry many live tunnels.
  const count = displayIps.reduce((n, r) => n + connsOf(r.ip), 0);
  const online = count > 0;

  return (
    <Card
      className={`overflow-hidden ${online ? "rail-success border-success/30" : "border-border"}`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 p-4 text-left transition hover:bg-muted/30"
      >
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${online ? "bg-success/12 text-success" : "bg-muted/50 text-muted-foreground"}`}
        >
          <MonitorSmartphone className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-body font-semibold tracking-tight">Connected IPs</h3>
            {online && (
              <StatusChip
                status="online"
                size="sm"
                label={`${count} ${count === 1 ? "device" : "devices"}`}
              />
            )}
          </div>
          <div className="mt-0.5 text-caption text-muted-foreground">
            {online
              ? "Live IPs currently talking to this account · refreshes every minute"
              : "No active devices — the user is not connected right now."}
          </div>
        </div>
        {online &&
          (open ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ))}
      </button>
      {open && online && (
        <div className="border-t border-border/70 bg-background/40 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {displayIps.map((r) => {
              const proxied = /^via\s/i.test(r.ip);

              const seen = new Date(r.lastSeen).getTime();
              const age = Math.max(0, Math.round((now - seen) / 1000));
              const fresh = age < 120;
              return (
                <div
                  key={r.ip}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-card/60 px-3 py-2 transition-colors duration-200 hover:border-border"
                >
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span className="relative mt-1.5 inline-flex h-2 w-2 shrink-0">
                      <span
                        className={`relative inline-flex h-2 w-2 rounded-full ${fresh ? "bg-success online-dot-glow" : "bg-warning"}`}
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="mono text-caption text-foreground truncate">
                          {r.ip}
                        </span>
                        {connsOf(r.ip) > 1 && (
                          <Badge variant="outline" size="xs" className="mono">
                            ×{connsOf(r.ip)} devices
                          </Badge>
                        )}
                        {nodesOf(r).map((n) => (
                          <Link
                            key={n.id}
                            to="/nodes/$id"
                            params={{ id: n.id }}
                            className="mono inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-[1px] text-xs text-primary hover:bg-primary/15"
                            title={`Connected via ${n.id}`}
                          >
                            <span className="text-xs leading-none"><CountryFlag code={n.country} /></span>
                            <span>{n.id}</span>
                          </Link>
                        ))}
                        {proxied && (
                          <span className="text-xs text-muted-foreground">Proxied</span>
                        )}
                        {r.country && (
                          <span className="text-xs text-muted-foreground">
                            {r.country}
                          </span>
                        )}
                      </div>

                      {r.device && (
                        <div
                          className="mt-0.5 text-xs text-muted-foreground truncate"
                          title={r.software || undefined}
                        >
                          {r.device}
                        </div>
                      )}
                      {r.host && (
                        <div
                          className="text-xs text-muted-foreground/80 truncate mono"
                          title={r.host}
                        >
                          {r.host}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                      {age < 60 ? `${age}s` : `${Math.round(age / 60)}m`} ago
                    </span>
                    <CopyButton variant="ghost" size="icon" iconOnly title="Copy IP" text={r.ip} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}

function SubscriptionCard({
  accountId,
  isSsh,
  online,
  devices,
  nodes,
}: {
  accountId: string;
  isSsh?: boolean;
  /** Live connection state, so the subscription surface reports the same
   *  connected/active signal the account page and the public page do. */
  online?: boolean;
  devices?: number;
  nodes?: number;
}) {
  const qc = useQueryClient();
  const sub = useQuery({
    queryKey: ["sub", accountId],
    queryFn: () => api.accounts.subscriptionUrl(accountId),
    enabled: !!accountId,
    retry: 1,
  });
  const hits = useQuery({
    queryKey: ["sub-hits", accountId],
    queryFn: () => api.accounts.subscriptionHits(accountId, 50),
    enabled: !!accountId,
    retry: 1,
    refetchInterval: 15_000,
  });
  const rotate = useMutation({
    mutationFn: () => api.accounts.rotateSubscription(accountId),
    onSuccess: () => {
      toast.success("Subscription link rotated", { important: true });
      qc.invalidateQueries({ queryKey: ["sub", accountId] });
    },
    onError: (e: any) => toast.error(e?.message || "Failed to rotate"),
  });
  const url = sub.data?.url || "";
  // Keep the token in its original public path (including a custom
  // subscription path) and let the normal subscription route enter its
  // usage-only view. This avoids the brittle /sub/webview/<token> rewrite,
  // which produced a 404 on installations using a dedicated subscription
  // domain or path.
  const webviewUrl = url ? `${url}${url.includes("?") ? "&" : "?"}view=webview` : "";
  const [qrSrc, setQrSrc] = useState("");
  useEffect(() => {
    let active = true;
    setQrSrc("");
    if (url) void QRCode.toDataURL(url, { margin: 1, width: 180 }).then((src) => {
      if (active) setQrSrc(src);
    }).catch(() => {});
    return () => { active = false; };
  }, [url]);

  return (
    <SectionCard
      icon={Link2}
      title="Subscription link"
      subtitle={
        !isSsh ? (
          <CardHeaderHint>
            One URL — auto-adapts to v2rayNG, Clash Meta, sing-box &amp; Hiddify via User-Agent
          </CardHeaderHint>
        ) : undefined
      }
      meta={
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={online ? "gap-1.5 border-success/40 text-success" : "gap-1.5"}
          >
            {online ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-success online-dot-glow" />
                Connected
              </>
            ) : (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
                Idle
              </>
            )}
          </Badge>
          {online && devices ? (
            <span className="font-mono text-micro tabular-nums text-muted-foreground">
              {devices} device{devices === 1 ? "" : "s"}
              {nodes ? ` · ${nodes} node${nodes === 1 ? "" : "s"}` : ""}
            </span>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => rotate.mutate()}
            disabled={rotate.isPending}
          >
            <RotateCcw className="mr-1 h-3.5 w-3.5" />
            {rotate.isPending ? "Rotating…" : "Rotate token"}
          </Button>
        </div>
      }
    >
      {sub.isError ? (
        // A real error state — the link genuinely failed to load, instead of an
        // eternal "Loading…" that never resolves.
        <EmptyState
          inset
          icon={Link2}
          title="Couldn't load the subscription link"
          description={
            (sub.error as Error)?.message ||
            "The panel could not fetch this account's subscription URL. Retry, or rotate the token to mint a fresh one."
          }
          actionLabel="Retry"
          onAction={() => void sub.refetch()}
        />
      ) : sub.isPending ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-11 animate-pulse rounded-md bg-muted/40" />
          <div className="h-4 w-40 animate-pulse rounded bg-muted/30" />
        </div>
      ) : !url ? (
        <EmptyState
          inset
          icon={Link2}
          title="No subscription link yet"
          description="Rotate the token to generate a fresh subscription URL for this account."
          actionLabel="Generate link"
          onAction={() => rotate.mutate()}
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => window.open(`${url}?type=html`, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink className="mr-1 h-3.5 w-3.5" /> Open in browser
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!webviewUrl}
              onClick={() => window.open(webviewUrl, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink className="mr-1 h-3.5 w-3.5" /> Usage view
            </Button>
            <CopyButton
              variant="outline"
              size="sm"
              text={url}
              label="Copy link"
              copiedLabel="Copied!"
            />
            <CopyButton
              variant="ghost"
              size="sm"
              text={webviewUrl}
              label="Copy usage view"
              copiedLabel="Copied!"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0 space-y-2">
              <div className="mono break-all rounded-md border border-border bg-muted/20 p-3 text-xs">
                {url}
              </div>
              {!isSsh && (
                <div className="flex flex-wrap gap-1.5">
                  {["v2ray", "clash", "singbox"].map((fmt) => (
                    <CopyButton
                      key={fmt}
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      text={url ? `${url}?type=${fmt}` : ""}
                      label={fmt}
                      copiedLabel="copied"
                    />
                  ))}
                </div>
              )}
            </div>
            {qrSrc && (
              <div className="flex items-center justify-center">
                <img
                  src={qrSrc}
                  alt="Subscription QR"
                  className="h-32 w-32 rounded-md border border-border bg-white p-1"
                />
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs">
            <span className="text-muted-foreground">Live status</span>
            <span className={"inline-flex items-center gap-1.5 font-medium " + (online ? "text-success" : "text-muted-foreground")}>
              <span className={"h-1.5 w-1.5 rounded-full " + (online ? "bg-success online-dot-glow" : "bg-muted-foreground/50")} />
              {online
                ? `Connected${devices ? ` · ${devices} device${devices === 1 ? "" : "s"}` : ""}${nodes ? ` · ${nodes} node${nodes === 1 ? "" : "s"}` : ""}`
                : "No device connected right now"}
            </span>
            {hits.data?.[0]?.ts ? (
              <span className="text-muted-foreground">
                Last fetch {new Date(hits.data[0].ts).toLocaleString()}
              </span>
            ) : null}
          </div>

          <SubscriptionAccessSummary hits={hits.data ?? []} />
        </>
      )}
    </SectionCard>
  );
}

type SubHit = { ts: string; client: string; format: string; ip: string; country: string };

function SubscriptionAccessSummary({ hits }: { hits: SubHit[] }) {
  if (!hits.length) {
    return (
      <div className="mt-4">
        <div className="mb-2 text-caption font-medium text-muted-foreground">
          Access
        </div>
        <div className="text-sm text-muted-foreground">No client has fetched this link yet.</div>
      </div>
    );
  }
  const uniqueClients = new Set(hits.map((h) => h.client).filter(Boolean));
  const uniqueIps = new Set(hits.map((h) => h.ip).filter(Boolean));
  const uniqueCountries = new Set(hits.map((h) => h.country).filter(Boolean));
  const lastTs = hits[0]?.ts;
  const clientCounts = new Map<string, number>();
  for (const h of hits) {
    const k = h.client || "Unknown";
    clientCounts.set(k, (clientCounts.get(k) ?? 0) + 1);
  }
  const topClients = [...clientCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  return (
    <div className="mt-4 space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-primary/25 bg-primary/[0.06] p-3 transition-colors hover:border-primary/40">
          <div className="stat-label">Total fetches</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums text-primary">{hits.length}</div>
        </div>
        <div className="rounded-lg border border-info/25 bg-info/[0.06] p-3 transition-colors hover:border-info/40">
          <div className="stat-label">Unique agents</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums text-info">{uniqueClients.size}</div>
        </div>
        <div className="rounded-lg border border-warning/25 bg-warning/[0.06] p-3 transition-colors hover:border-warning/40">
          <div className="stat-label">Unique IPs</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums text-warning">{uniqueIps.size}</div>
        </div>
        <div className="rounded-lg border border-success/25 bg-success/[0.06] p-3 transition-colors hover:border-success/40">
          <div className="stat-label">Countries</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums text-success">{uniqueCountries.size || "—"}</div>
        </div>
      </div>
      <div>
        <div className="mb-2 text-caption font-medium text-muted-foreground">
          Agents
        </div>
        <div className="flex flex-wrap gap-1.5">
          {topClients.map(([name, count]) => (
            <span
              key={name}
              className="inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-2.5 py-1 text-xs"
            >
              <span className="font-medium">{name}</span>
              <span className="text-muted-foreground">×{count}</span>
            </span>
          ))}
        </div>
      </div>
      {lastTs ? (
        <div className="text-xs text-muted-foreground">
          Last fetch: {new Date(lastTs).toLocaleString()}
        </div>
      ) : null}
    </div>
  );
}

// ============================================================
// Per-account node + protocol scope. Empty = every node,
// every protocol the node exposes.
// ============================================================

export const ALL_XRAY_TRANSPORTS: import("@/lib/nodes-store").XrayTransport[] = [
  "vless-tcp",
  "vless-ws",
  "vless-xhttp",
  "vless-httpupgrade",
  "vless-grpc",
  "vmess-tcp",
  "vmess-ws",
  "vmess-xhttp",
  "vmess-httpupgrade",
  "vmess-grpc",
  "trojan-tcp",
  "trojan-ws",
  "trojan-xhttp",
  "trojan-httpupgrade",
  "trojan-grpc",
];
