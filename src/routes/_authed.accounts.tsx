import { Toaster } from "@/components/ui/sonner";
import { useNodes } from "@/lib/nodes-store";
import { cdnDelivery } from "@/lib/cdn-delivery";
import QRCode from "qrcode";
import { Ellipsis, Columns3, Link2, QrCode, Rows3, Rows4 } from "lucide-react";
import { SavedViewsMenu } from "@/components/saved-views";
import { ExportMenu } from "@/components/export-menu";
import { setDensity, useUiPrefs } from "@/lib/ui-prefs";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import * as TP from "@/lib/transport-picker";
import { resetAccountUsageEverywhere } from "@/lib/account-usage-reset";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getV2Users } from "@/lib/v2-users.functions";
import { useEffect, useMemo, useRef, useState } from "react";
import { CountryFlag } from "@/components/ui/country-flag";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { optimisticRemove, optimisticPatch, pauseQueries } from "@/lib/optimistic-cache";

import {
  Plus,
  Check,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Pencil,
  Search,
  Send,
  Zap,
  Clock,
  Wrench,
  RotateCcw,
  Lock,
  Unlock,
  ExternalLink,
  Users2,
  KeyRound,
  CircleCheck,
  Ban,
  CalendarX,
  Gauge,
  Server,
  Shield,
  Network,
  UserRound,
  ShieldHalf,
} from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader, SectionRule } from "@/components/patterns/page";
import { MetricCard } from "@/components/patterns/stat-card";
import { CardHeaderRow, CardHeaderHint } from "@/components/patterns/card-header";
import { cn } from "@/lib/utils";
import {
  useNodeUserTotals,
  accountScopedUsedBytes,
  masterNodeId,
  protoGroupOf,
} from "@/lib/node-user-usage-store";
import {
  usePresence,
  presenceOf,
  onlineSessionsForUser,
  fmtAgo,
  accountIdsOf,
} from "@/lib/user-presence-store";
import { useFleetIps, fleetDevices } from "@/lib/fleet-ips-store";
import {
  activationTag,
  CdnAccessPicker,
  CfPortPicker,
  CF_TLS_PORT_CHOICES,
  CF_NTLS_PORT_CHOICES,
  type ActivationTag,
} from "@/components/accounts/account-pickers";
import { useUserSeries, liveRateFromSeries } from "@/lib/user-series-store";
import { sshLoginName, sshLoginNames, sshUsername } from "@/lib/ssh-login";
import { absorb, activityOf } from "@/lib/user-activity-store";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Badge, StatusLabel } from "@/components/ui/badge";
import { ProtocolBadge, PROTOCOL_TAGS } from "@/components/ui/protocol-badge";
import { IpStrikeBadge } from "@/components/ip-strike-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  purgeAccountEverywhere,
  purgeAccountsEverywhere,
  resetUsernameState,
} from "@/lib/account-purge";
import {
  api,
  formatBytes,
  formatDate,
  formatRemaining,
  PROTOCOL_LABELS,
  XRAY_TRANSPORTS,
  XRAY_TRANSPORT_LABELS,
  XRAY_FLOWS,
  XRAY_FLOW_LABELS,
  XHTTP_MODES,
  XHTTP_MODE_LABELS,
  type Account,
  type Plan,
  type Protocol,
  type WgClientOptions,
  type XrayTransport,
  type XhttpMode,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { FieldError, errorRing } from "@/components/form-errors";
import { AccountsSkeleton } from "@/components/skeletons";
import { listNodes, flagFor, cityLabel, NODES_CHANGED } from "@/lib/nodes-store";
import { getSvc } from "@/lib/node-services-store";
import { onScopesChanged, saveScope } from "@/lib/account-node-scope-store";
import { MultiNodePicker } from "@/components/accounts/multi-node-picker";
import { matchesConfigTransport } from "@/lib/node-configs";
import { listNodeConfigs } from "@/lib/node-configs-store";
import { DIRECT_NODE_OUTBOUND, saveAccountRouting } from "@/lib/account-outbound-store";
import { NodeConfigPicker } from "@/components/accounts/node-config-picker";
import { BulkCreateDialog } from "@/components/accounts/bulk-create-dialog";
import { WgClientOptionsFields } from "@/components/accounts/wg-client-options";
import { compactWgOptions, wgOptionsError } from "@/lib/wg-options";

/** Humanised realtime throughput (bits per second). */
function fmtBps(bps: number): string {
  if (!bps || bps <= 0) return "0";
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} G`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e7 ? 0 : 1)} M`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} k`;
  return `${Math.round(bps)}`;
}

const FUNDING_FILTERS = ["any", "manual", "paid", "topup-paid", "topup-gifted", "points", "prepaid", "prepaid-gifted", "giveaway"] as const;
const ACCOUNTS_PAGE_SIZE = 50;

type AccountsSearch = {
  create?: CreateKind;
  proto?: Protocol;
  view?: "trials";
  q?: string;
  funding?: string;
};

type BulkAction = "extend" | "delete" | "lock" | "unlock";
type BulkVars = { action: BulkAction; days?: number; ids: string[] };

export const Route = createFileRoute("/_authed/accounts")({
  // ?proto=mtproto filters the list; ?create=mtproto opens the new-account
  // form on that type (used by the Telegram Proxy page).
  validateSearch: (s: Record<string, unknown>): AccountsSearch => ({
    ...(s.view === "trials" ? { view: "trials" } : {}),
    ...(s.create === "ssh" || s.create === "mtproto" ? { create: s.create } : {}),
    ...(typeof s.proto === "string" && (PROTOCOLS as string[]).includes(s.proto) && s.proto !== "all"
      ? { proto: s.proto as Protocol }
      : {}),
    ...(typeof s.q === "string" && s.q.trim() ? { q: s.q.trim().slice(0, 120) } : {}),
    ...(typeof s.funding === "string" && (FUNDING_FILTERS as readonly string[]).includes(s.funding) && s.funding !== "any"
      ? { funding: s.funding }
      : {}),
  }),
  loaderDeps: ({ search }) => ({ proto: search.proto ?? "all" }),
  loader: ({ context, deps: { proto } }) => {
    // Prefetch accounts list for the current proto filter.
    // defaultPreload="intent" on the router will trigger this on hover.
    void context.queryClient.ensureQueryData({
      queryKey: proto === "all" ? ["accounts"] : ["accounts", proto],
      queryFn: () => api.accounts.list(proto === "all" ? undefined : (proto as any)),
    }).catch(() => undefined);
  },
  head: () => ({
    meta: [
      { title: "Accounts — ReignovaX VPN" },
      {
        name: "description",
        content: "Manage VPN accounts, limits, usage, devices, and assigned nodes.",
      },
      { property: "og:title", content: "Accounts — ReignovaX VPN" },
      {
        property: "og:description",
        content: "Manage VPN accounts, limits, usage, devices, and assigned nodes.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AccountsPage,
});

const PROTOCOLS: (Protocol | "all")[] = ["all", "ssh", "vmess", "vless", "trojan", "zivpn", "wireguard", "amneziawg", "mtproto"];

const ACCOUNT_CREATION_SNACKBAR = "account-creation";

function AccountsPage() {
  const search = Route.useSearch();
  const [proto, setProto] = useState<Protocol | "all">(search.proto ?? "all");
  const [q, setQ] = useState(search.q ?? "");
  const [funding, setFunding] = useState(search.funding ?? "any");
  const trialsOnly = search.view === "trials";
  const [pageIndex, setPageIndex] = useState(0);
  const mobile = useIsMobile();
  const [allColumns, setAllColumns] = useState(false);
  const [open, setOpen] = useState(!!search.create);
  const [createPlanId, setCreatePlanId] = useState("");
  const [trialOpen, setTrialOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [bulkOpen, setBulkOpen] = useState(false);
  const [qrAccount, setQrAccount] = useState<Account | null>(null);
  const prefs = useUiPrefs();
  const qc = useQueryClient();
  const navigate = useNavigate();

  // Deep-link filters: keep q/funding reflected in the URL so views can be
  // bookmarked, shared and restored on reload without losing the protocol.
  useEffect(() => {
    const nextQ = q.trim() || undefined;
    const nextFunding = funding && funding !== "any" ? funding : undefined;
    if ((search.q ?? undefined) === nextQ && (search.funding ?? undefined) === nextFunding) return;
    void navigate({
      to: "/accounts",
      search: { ...search, q: nextQ, funding: nextFunding },
      replace: true,
    });
  }, [q, funding, search, navigate]);
  const { data, isPending: accountListPending, isError: accountListError, refetch: refetchAccounts } = useQuery({
    queryKey: proto === "all" ? ["accounts"] : ["accounts", proto],
    queryFn: () => api.accounts.list(proto === "all" ? undefined : proto),
    staleTime: 30_000,
    gcTime: 300000,
  });
  const { data: live } = useQuery({
    queryKey: ["connections"],
    queryFn: () => api.connections.list(),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  // Per-user totals every node measured — a user on two nodes sums across both.
  const nodeTotals = useNodeUserTotals();
  const presence = usePresence();
  // Live per-user byte samples -> realtime up/down speed on every card.
  const userSeries = useUserSeries();
  const fleetIpsAll = useFleetIps();
  const nodeNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of listNodes()) m.set(n.id, n.tag || n.id);
    return m;
  }, [presence]);
  const nodeLabel = (nodeId?: string) => (nodeId ? (nodeNameById.get(nodeId) ?? nodeId) : "");
  // Rolling ledger deltas — used as the "actually moving traffic" signal.
  const activityMap = useMemo(() => absorb(nodeTotals), [nodeTotals]);

  // Keep the agent's fleet mirror fresh (nodes + per-account node scope) so the
  // public subscription page lists every node an account is assigned to — and
  // NOTHING else. The protocol rides along so the mirror can drop nodes that
  // don't serve this account's protocol, matching the account detail page.
  useEffect(() => {
    if (!data?.length) return;
    const sync = () => void syncFleetToAgent(data, { merge: true });
    sync();
    const offScopes = onScopesChanged(sync);
    window.addEventListener(NODES_CHANGED, sync);
    return () => {
      offScopes();
      window.removeEventListener(NODES_CHANGED, sync);
    };
  }, [data]);

  const liveMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of live ?? []) {
      // The account UUID is the identity — usernames are unique but are only a
      // login/admin label. Ignore connection rows without the stable account id
      // instead of turning both rows green.
      const key = String(c.accountId ?? "").trim();
      if (!key) continue;
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  }, [live]);

  // Group Xray sibling accounts (same uuid + telegram/username) to show all enabled protocols on one row.
  const siblingProtoMap = useMemo(() => {
    const m = new Map<string, Set<Protocol>>();
    for (const a of data ?? []) {
      if (!["vless", "vmess", "trojan"].includes(a.protocol)) continue;
      const key = `${a.telegramId ?? ""}|${a.username.toLowerCase()}`;
      if (!m.has(key)) m.set(key, new Set());
      m.get(key)!.add(a.protocol);
    }
    return m;
  }, [data]);

  const remove = useMutation({
    // DB delete + simultaneous purge from every node's live service config.
    // The row leaves the table the instant it's clicked; the DB call and the
    // node cleanup run behind it, and a failure restores the row.
    onMutate: async (id: string) => {
      await pauseQueries(qc, ["accounts"]);
      return { rollback: optimisticRemove(qc, ["accounts"], id) };
    },
    mutationFn: async (id: string) => {
      const acct = (data ?? []).find((a) => a.id === id);
      const result = await api.accounts.remove(id);
      return { id, acct, ...result };
    },
    onSuccess: ({ id, acct, retainedPurchase }) => {
      toast.success("Account deleted · node cleanup running", { important: true });
      qc.invalidateQueries({ queryKey: ["purchased-accounts"] });
      if (retainedPurchase) {
        void import("@/lib/nodes-store").then(({ syncAccountToNodes }) => syncAccountToNodes(id, { instant: true }));
        return;
      }
      void purgeAccountEverywhere(id, acct?.username, {
        loginUsername: (acct as { loginUsername?: string } | undefined)?.loginUsername,
        protocol: acct?.protocol,
      }).then((report) => {
        const failed = report.nodes.filter((n) => !n.ok);
        if (failed.length)
          toast.warning(
            `${failed.length} node(s) still need cleanup: ${failed.map((f) => f.id).join(", ")}`,
          );
        // Final sync
        qc.invalidateQueries({ queryKey: ["accounts"] });
      });
    },
    onError: (e: Error, _v, ctx) => {
      ctx?.rollback?.();
      toast.error(e.message);
    },
  });
  const bulk = useMutation({
    onMutate: async ({ action, ids }: BulkVars) => {
      if (!ids.length) return undefined;
      await pauseQueries(qc, ["accounts"]);
      if (action === "delete") return { rollback: optimisticRemove(qc, ["accounts"], ids) };
      if (action === "lock")
        return { rollback: optimisticPatch(qc, ["accounts"], ids, { status: "locked" }) };
      if (action === "unlock")
        return { rollback: optimisticPatch(qc, ["accounts"], ids, { status: "active" }) };
      return undefined;
    },
    onError: (e: Error, _v, ctx) => {
      ctx?.rollback?.();
      toast.error(e?.message || "Action failed");
    },
    mutationFn: async ({ action, days, ids }: BulkVars) => {
      // Snapshot the rows BEFORE the delete so we still know their usernames.
      const idSet = new Set(ids);
      const rows = (data ?? []).filter((a) => idSet.has(a.id));
      const res = await api.accounts.bulk(action, ids, days);
      if (action !== "delete")
        return { res, report: null as null | Awaited<ReturnType<typeof purgeAccountsEverywhere>> };
      // DB delete alone leaves the credentials live on every node — re-push so
      // the running services actually drop them. For 1000-row deletes this can
      // take a while, so it runs behind the UI: the rows are already gone from
      // the table and the toast lands when the fleet finishes draining.
      qc.invalidateQueries({ queryKey: ["purchased-accounts"] });
      const retained = new Set<string>(res.retainedPurchaseIds ?? []);
      void purgeAccountsEverywhere(
        rows.filter((a) => !retained.has(a.id)).map((a) => ({
          id: a.id,
          username: a.username,
          loginUsername: (a as { loginUsername?: string }).loginUsername,
          protocol: a.protocol,
        })),
      )
        .then((report) => {
          const failed = report.nodes.filter((n) => !n.ok);
          if (failed.length)
            toast.warning(
              `${failed.length} node(s) not purged: ${failed.map((f) => f.id).join(", ")}`,
            );
          else toast.success(`Purged from ${report.nodes.length} node(s)`, { important: true });
        })
        .catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Node purge failed"));
      return { res, report: null as null | Awaited<ReturnType<typeof purgeAccountsEverywhere>> };
    },
    onSuccess: ({ report }, vars) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      setSelected((current) => {
        const next = { ...current };
        for (const id of vars.ids) delete next[id];
        return next;
      });
      const count = vars.ids.length;
      if (!report) {
        if (vars.action === "delete") {
          toast.success("Deleted — cleaning up nodes in the background", { important: true });
          return;
        }
        if (vars.action === "extend") {
          toast.success(`Extended ${count} account${count === 1 ? "" : "s"} by ${vars.days ?? 30} days`, { important: true });
          return;
        }
        const inverse: BulkAction = vars.action === "lock" ? "unlock" : "lock";
        toast.success(`${vars.action === "lock" ? "Disabled" : "Enabled"} ${count} account${count === 1 ? "" : "s"}`, {
          action: { label: "Undo", onClick: () => bulk.mutate({ action: inverse, ids: vars.ids }) },
        });
        return;
      }
      const failed = report.nodes.filter((n) => !n.ok);
      if (failed.length)
        toast.warning(
          `Deleted — ${failed.length} node(s) not purged: ${failed.map((f) => f.id).join(", ")}`,
        );
      else toast.success(`Accounts deleted · ${report.nodes.length} node(s) purged`, { important: true });
    },
  });

  const repair = useMutation({
    mutationFn: (id: string) => api.accounts.repair(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("SSH account repaired", { important: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const resetTraffic = useMutation({
    mutationFn: async (id: string) => {
      const acct = (data ?? []).find((a) => a.id === id);
      const r = await api.accounts.resetTraffic(id);
      // Zero the measured node ledgers and push the reset watermark to every
      // node, otherwise the fleet keeps enforcing (and showing) the old total.
      await resetAccountUsageEverywhere(acct?.username, undefined, acct?.protocol, acct?.id);
      return r;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("Traffic reset everywhere — user re-enabled on all nodes", { important: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleLock = useMutation({
    // Flip the badge immediately, confirm with the server afterwards.
    onMutate: async ({ id, lock }: { id: string; lock: boolean }) => {
      await pauseQueries(qc, ["accounts"]);
      return {
        rollback: optimisticPatch(qc, ["accounts"], id, { status: lock ? "locked" : "active" }),
      };
    },
    mutationFn: ({ id, lock }: { id: string; lock: boolean }) =>
      api.accounts.bulk(lock ? "lock" : "unlock", [id]),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success(v.lock ? "Account disabled" : "Account enabled", {
        action: { label: "Undo", onClick: () => toggleLock.mutate({ id: v.id, lock: !v.lock }) },
      });
    },
    onError: (e: Error, _v, ctx) => {
      ctx?.rollback?.();
      toast.error(e.message);
    },
  });

  const setThrottle = useMutation({
    onMutate: async ({ id, downKbps, upKbps }: { id: string; downKbps: number; upKbps: number }) => {
      await pauseQueries(qc, ["accounts"]);
      return { rollback: optimisticPatch(qc, ["accounts"], id, { speedDnKbps: downKbps, speedUpKbps: upKbps }) };
    },
    mutationFn: ({ id, downKbps, upKbps }: { id: string; downKbps: number; upKbps: number }) =>
      api.accounts.update(id, { speedDnKbps: downKbps, speedUpKbps: upKbps }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      void import("@/lib/nodes-store").then(({ syncAccountToNodes }) => syncAccountToNodes(v.id, { instant: true }));
      toast.success(v.downKbps === 0
          ? "Speed limit removed on all nodes"
          : `Throttled to ${(v.downKbps / 1000).toLocaleString()} Mbps down / ${(v.upKbps / 1000).toLocaleString()} Mbps up`, { important: true });
    },
    onError: (e: Error, _v, ctx) => {
      ctx?.rollback?.();
      toast.error(e.message || "Could not update speed limit");
    },
  });

  const extendAccounts = (ids: string[], days: number) => bulk.mutate({ action: "extend", days, ids });

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = (data ?? []).filter(
      (a) => (proto === "all" || a.protocol === proto) &&
        (!trialsOnly || a.trial || a.status === "trial") &&
        (funding === "any" || a.acquisitionSource === funding || a.fundingTypes?.includes(funding) ||
          (funding === "prepaid" && (a.acquisitionSource === "prepaid-gifted" ||
            (a.acquisitionSource === "giveaway" && a.fundingTypes?.includes("prepaid-gifted")))) ||
          (funding === "manual" && !a.acquisitionSource && !a.paymentOrderId && !a.trial && a.status !== "trial")) &&
        (a.username.toLowerCase().includes(needle) || String(a.telegramId ?? "").includes(needle)),
    );
    if (proto !== "all") return rows;
    const order = ["vless", "vmess", "trojan"];
    const slots = new Map<string, number>();
    const out: typeof rows = [];
    for (const a of rows) {
      if (!order.includes(a.protocol)) {
        out.push(a);
        continue;
      }
      const key = [a.telegramId ?? "", a.username.toLowerCase()].join("|");
      const slot = slots.get(key);
      if (slot === undefined) {
        slots.set(key, out.length);
        out.push(a);
      } else if (order.indexOf(a.protocol) < order.indexOf(out[slot].protocol)) {
        out[slot] = a;
      }
    }
    return out;
  }, [data, q, proto, trialsOnly, funding]);

  const pageSize = 50;
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const page = Math.min(pageIndex, lastPage);
  const pageRows = useMemo(() => filtered.slice(page * pageSize, (page + 1) * pageSize), [filtered, page]);
  const goToPage = (index: number) => {
    setSelected({});
    setPageIndex(index);
    document.getElementById("directory-start")?.scrollIntoView({ block: "start" });
  };

  // Real online count for the directory header — derived from the SAME presence
  // predicate the rows use (onlineSessionsForUser > 0), so the header can never
  // disagree with the green dots. No fabricated "live · 12s" clock.
  const onlineCount = useMemo(() => {
    let n = 0;
    for (const a of filtered) {
      const loginUsername =
        a.loginUsername ?? (a.protocol === "ssh" ? sshLoginName(a.username, a.id) : undefined);
      if (
        onlineSessionsForUser(
          presence,
          a.username,
          loginUsername,
          protoGroupOf(a.protocol),
          accountIdsOf(a),
        ).length > 0
      )
        n++;
    }
    return n;
  }, [filtered, presence]);

  const usedByAccount = useMemo(() => {
    const master = masterNodeId();
    const m = new Map<string, number>();
    for (const a of pageRows) {
      m.set(
        String(a.id),
        accountScopedUsedBytes(
          a.usedBytes,
          nodeTotals,
          a.protocol,
          a.username,
          (a as { loginUsername?: string }).loginUsername,
          a.id,
          master,
        ),
      );
    }
    return m;
  }, [pageRows, nodeTotals]);

  // Selection is strictly per row: ticking one account never drags in the
  // user's other protocol rows (that grouping made single selection impossible).

  const setRowSelected = (row: Account, checked: boolean) => {
    setSelected((current) => ({ ...current, [row.id]: checked }));
  };

  const selectedRowCount = Object.values(selected).filter(Boolean).length;

  async function copySub(id: string) {
    const { url } = await api.accounts.subscriptionUrl(id);
    await navigator.clipboard.writeText(url);
    toast.success("Subscription URL copied", { important: true });
  }

  // Relational (paginated) source for the account domain. Used for the
  // headline counters; the table below still renders the agent's row shape.
  const { data: v2Accounts } = useQuery({
    queryKey: ["v2", "users"],
    queryFn: () => getV2Users({ data: { limit: 50 } }),
    staleTime: 30_000,
  });

  const stats = useMemo(() => {
    const rows = data ?? [];
    const now = Date.now();
    const isExpired = (a: Account) => {
      if (a.status === "expired") return true;
      const t = a.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
      return Number.isFinite(t) && t <= now;
    };
    const isGrace = (a: Account) =>
      a.status === "suspended" && String(a.note || "").startsWith("grace_until:");
    const isLimited = (a: Account) =>
      a.status === "suspended" && String(a.note || "").startsWith("daily_quota_locked:");
    let total = rows.length,
      active = 0,
      disabled = 0,
      expired = 0,
      grace = 0,
      limited = 0;
    for (const a of rows) {
      if (isExpired(a)) expired++;
      else if (isGrace(a)) grace++;
      else if (isLimited(a)) limited++;
      else if (a.status === "suspended" || a.status === "locked") disabled++;
      else if (a.status === "active" || a.status === "trial") active++;
    }
    // Phase 2 cutover: total / active / expired come from a SQL aggregate over
    // rel_users so they cover every account, not just the page this browser
    // loaded. Grace and limited are note-encoded states the relational rows do
    // not model yet, so they stay locally derived.
    // The SQL copy is filled by the web server's own ingest; on installs where
    // the FastAPI agent owns the data it can be empty or behind, and then it
    // painted 0 accounts over a full list. Use it only when it covers what we hold.
    const sql = v2Accounts?.ok ? v2Accounts.summary : null;
    const s = proto === "all" && sql && sql.total === total ? sql : null;
    return {
      total: s ? s.total : total,
      active: s ? s.active : active,
      disabled,
      expired: s ? s.expired : expired,
      grace,
      limited,
    };
  }, [data, v2Accounts, proto]);

  if (!data && accountListPending) {
    return <AccountsSkeleton />;
  }

  return (
    <PageBody>
      <PageHeader
        icon={KeyRound}
        eyebrow="Access management"
        title={trialsOnly ? "Trial accounts" : "Accounts"}
        description="Every protocol account across the fleet — status, quota and expiry in one list."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setTrialOpen(true)}>
              <Clock className="mr-1.5 h-3.5 w-3.5" /> Trial user
            </Button>
            <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)}>
              <Users2 className="mr-1.5 h-3.5 w-3.5" /> Bulk create
            </Button>
            <Button size="sm" onClick={() => { setCreatePlanId("__pick"); setOpen(true); }}>
              <Zap className="mr-1.5 h-4 w-4" /> Create with plan
            </Button>
            <Button variant="outline" size="sm" onClick={() => { setCreatePlanId(""); setOpen(true); }}>
              <Plus className="mr-1.5 h-4 w-4" /> New account
            </Button>
          </>
        }
      />

      <div className="compact-stats grid grid-cols-3 gap-2 sm:gap-3 xl:grid-cols-6">
        {[
          { label: "Total", value: stats.total, icon: KeyRound, hint: "across every node", accent: true, tone: undefined, accentVar: undefined },
          { label: "Active", value: stats.active, icon: CircleCheck, hint: "serving traffic", accent: false, tone: "success" as const, accentVar: undefined },
          // Disabled carries no status severity, so it takes the violet chart accent
          // (the panel-wide "disabled / suspended" hue) to stay distinct from the red
          // Expired and amber Grace/Limited cells in this six-up strip.
          { label: "Disabled", value: stats.disabled, icon: Ban, hint: "locked · suspended", accent: false, tone: undefined, accentVar: "var(--color-chart-5)" },
          { label: "Expired", value: stats.expired, icon: CalendarX, hint: "past expiry date", accent: false, tone: "destructive" as const, accentVar: undefined },
          { label: "Grace (7d)", value: stats.grace, icon: Clock, hint: "in grace window", accent: false, tone: "warning" as const, accentVar: undefined },
          { label: "Limited", value: stats.limited, icon: Gauge, hint: "daily quota locked", accent: false, tone: "warning" as const, accentVar: undefined },
        ].map((s) => (
          <MetricCard
            key={s.label}
            size="compact"
            accent={s.accent}
            tone={s.tone}
            accentVar={s.accentVar}
            label={s.label}
            value={s.value}
            icon={s.icon}
            hint={s.hint}
          />
        ))}
      </div>

      <nav aria-label="Account views" className="inline-flex w-fit items-center gap-0.5 rounded-lg border border-border bg-muted/30 p-1">
        <Button asChild size="sm" variant={trialsOnly ? "ghost" : "secondary"}>
          <Link
            to="/accounts"
            search={{ proto: search.proto }}
            onClick={() => { setProto("all"); setQ(""); setPageIndex(0); setSelected({}); setFunding("any"); }}
            className={cn("rounded-md", !trialsOnly && "bg-background text-foreground")}
          >All accounts</Link>
        </Button>
        <Button asChild size="sm" variant={trialsOnly ? "secondary" : "ghost"}>
          <Link
            to="/accounts"
            search={{ view: "trials" }}
            onClick={() => { setProto("all"); setQ(""); setPageIndex(0); setSelected({}); setFunding("any"); }}
            className={cn("rounded-md", trialsOnly && "bg-background text-foreground")}
          >Trial accounts</Link>
        </Button>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={proto} onValueChange={(v) => { setProto(v as Protocol | "all"); setPageIndex(0); setSelected({}); }}>
          <TabsList className="max-sm:flex-wrap">
            {PROTOCOLS.map((p) => (
              <TabsTrigger key={p} value={p} className="text-caption">
                {p === "all" ? "All" : PROTOCOL_TAGS[p]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Select value={funding} onValueChange={value => { setFunding(value); setPageIndex(0); setSelected({}); }}>
          <SelectTrigger aria-label="Filter by funding source" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            {[
              ["any", "All funding"], ["manual", "Manual accounts"], ["paid", "Direct payment"],
              ["topup-paid", "Paid top-up"], ["topup-gifted", "Gifted top-up"], ["points", "Points"],
              ["prepaid", "Prepaid"], ["prepaid-gifted", "Gifted prepaid"], ["giveaway", "Giveaway"],
            ].map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search user or Telegram ID…"
            className="w-full pl-8"
            value={q}
            onChange={(e) => { setQ(e.target.value); setPageIndex(0); setSelected({}); }}
          />
        </div>
      </div>

      {selectedRowCount > 0 && (
        <Card className="flex flex-wrap items-center gap-3 border-border bg-card px-4 py-2.5 animate-in fade-in-0 slide-in-from-top-1 duration-150">
          <span className="inline-flex items-center gap-2">
            <Check className="h-3.5 w-3.5 text-primary" />
            <span className="text-xs font-medium text-foreground">
              {selectedRowCount} selected
            </span>
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={bulk.isPending}
              onClick={() => extendAccounts(Object.keys(selected).filter((k) => selected[k]), 30)}
            >
              Extend 30d
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={bulk.isPending}
              onClick={() => extendAccounts(Object.keys(selected).filter((k) => selected[k]), 7)}
            >
              Extend 7d
            </Button>
            <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: "lock", ids: Object.keys(selected).filter((k) => selected[k]) })}>
              <Lock className="mr-1.5 h-3.5 w-3.5" /> Lock
            </Button>
            <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: "unlock", ids: Object.keys(selected).filter((k) => selected[k]) })}>
              <Unlock className="mr-1.5 h-3.5 w-3.5" /> Unlock
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={bulk.isPending}
              onClick={() => {
                const ids = Object.keys(selected).filter((k) => selected[k]);
                if (confirm(`Delete ${ids.length} selected account${ids.length === 1 ? "" : "s"}?\n\nThis removes their login, subscription link and quota, and purges credentials from every assigned node. Purchased-account history is retained. This cannot be undone.`))
                  bulk.mutate({ action: "delete", ids });
              }}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Delete
            </Button>
          </div>
        </Card>
      )}

      {/* Both layouts derive per-row liveness/quota state inline from the same
          shared memos (usedByAccount / liveMap / presence), so the desktop
          table and the mobile card list can never disagree about who is online. */}
      <Card id="directory-start" className="scroll-mt-20 overflow-hidden">
        <CardHeaderRow
          icon={KeyRound}
          title={trialsOnly ? "Trial directory" : "Account directory"}
          subtitle={
            <CardHeaderHint>
              {filtered.length ? page * pageSize + 1 : 0}–{page * pageSize + pageRows.length} of {filtered.length} · {proto === "all" ? "all protocols" : proto}
            </CardHeaderHint>
          }
          meta={
            <div className="flex flex-wrap items-center gap-2">
            <StatusLabel
              status={onlineCount > 0 ? "online" : "offline"}
              glow={onlineCount > 0}
              label={onlineCount > 0 ? `${onlineCount} online` : "None online"}
            />
            <ExportMenu
              filename={`accounts-${proto === "all" ? "all" : proto}-${new Date().toISOString().slice(0, 10)}`}
              sheetName="Accounts"
              rows={filtered.map((a) => ({
                username: a.username,
                protocol: a.protocol,
                status: a.status,
                plan: a.planId ?? "",
                telegramId: a.telegramId ?? "",
                usedBytes: a.usedBytes,
                quotaGb: a.quotaGb,
                ipLimit: a.ipLimit,
                speedDnKbps: a.speedDnKbps,
                speedUpKbps: a.speedUpKbps,
                expiresAt: a.expiresAt,
                createdAt: a.createdAt,
                nodes: ((a as { nodes?: { name?: string; id: string }[] }).nodes ?? []).map((n) => n.name || n.id).join("; "),
              }))}
              columns={[
                { key: "username", label: "Username" },
                { key: "protocol", label: "Protocol" },
                { key: "status", label: "Status" },
                { key: "plan", label: "Plan" },
                { key: "telegramId", label: "Telegram ID" },
                { key: "usedBytes", label: "Used bytes" },
                { key: "quotaGb", label: "Quota GB" },
                { key: "ipLimit", label: "IP limit" },
                { key: "speedDnKbps", label: "Download Kbps" },
                { key: "speedUpKbps", label: "Upload Kbps" },
                { key: "expiresAt", label: "Expires at" },
                { key: "createdAt", label: "Created at" },
                { key: "nodes", label: "Nodes" },
              ]}
            />
            <SavedViewsMenu
              scope="accounts"
              current={{ proto, funding, q }}
              onApply={(v) => {
                setProto(v.proto);
                setFunding(v.funding);
                setQ(v.q);
                setPageIndex(0);
                setSelected({});
              }}
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5"
              aria-pressed={prefs.density === "compact"}
              title={prefs.density === "compact" ? "Comfortable density" : "Compact density"}
              onClick={() => setDensity(prefs.density === "compact" ? "comfortable" : "compact")}
            >
              {prefs.density === "compact" ? <Rows4 className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{prefs.density === "compact" ? "Comfortable" : "Compact"}</span>
            </Button>
            {!mobile && <Button size="sm" variant="outline" className="h-8" aria-pressed={allColumns} onClick={() => setAllColumns(v => !v)}><Columns3 />{allColumns ? "Compact view" : "All columns"}</Button>}
            </div>
          }
        />

        {mobile ? <div>
          {filtered.length === 0 ? (
            <EmptyState
              icon={Users2}
              title={accountListError ? "Accounts unavailable" : accountListPending ? "Loading accounts" : "No accounts"}
              description={accountListError ? "The panel could not refresh the account list." : accountListPending ? undefined : "No accounts match the current filters."}
              actionLabel={accountListError ? "Retry" : undefined}
              onAction={() => void refetchAccounts()}
              inset
            />
          ) : (
            <ul className="divide-y divide-border/40">
              {pageRows.map((a) => {
                const loginUsername =
                  a.loginUsername ??
                  (a.protocol === "ssh" ? sshLoginName(a.username, a.id) : undefined);
                const usedBytes = usedByAccount.get(String(a.id)) ?? 0;
                const hasEverConnected = usedBytes > 0;
                // The connections table collapses an account to ONE row per node,
                // so it can never express "13 devices online". The fleet device
                // registry is the same source the IP limiter enforces against, so
                // take the larger of the two and the cell stops sitting on 1.
                const liveIps = Math.max(
                  liveMap.get(String(a.id)) ?? 0,
                  fleetDevices(fleetIpsAll, String(a.id), a.username, loginUsername).count,
                );
                const liveSessions = onlineSessionsForUser(
                  presence,
                  a.username,
                  loginUsername,
                  protoGroupOf(a.protocol),
                  accountIdsOf(a),
                );
                const pres =
                  liveSessions[0] ??
                  presenceOf(
                    presence,
                    a.username,
                    loginUsername,
                    protoGroupOf(a.protocol),
                    accountIdsOf(a),
                  );
                const nodeOnline = liveSessions.length > 0;
                // Username-only byte activity can belong to a sibling protocol row
                // (same username on Xray + SSH), so it must not set liveness.
                // Presence is the ONE source of truth (same as the detail page):
                // the panel's own connection table lags by a poll and used to keep
                // this card red while the detail header was already green.
                const online = nodeOnline;
                const neverConnected = !online && !hasEverConnected && !pres?.lastSeenAt;
                const quotaBytes = (a.quotaGb ?? 0) * 1024 ** 3;
                const overQuota = quotaBytes > 0 && usedBytes >= quotaBytes;
                const quotaPct =
                  quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
                const isDisabled = a.status === "locked" || a.status === "suspended";
                const isZivpn = a.protocol === "zivpn";
                const dot = isZivpn
                  ? "bg-primary"
                  : online
                    ? "bg-success"
                    : neverConnected
                      ? "bg-warning"
                      : "bg-destructive";
                return (
                  <li
                    key={a.id}
                    className={cn(
                      "rail flex cursor-pointer items-start gap-2.5 px-3 py-3 transition-colors",
                      selected[a.id]
                        ? "rail-primary bg-primary/[0.06]"
                        : "hover:bg-muted/30",
                      isDisabled && "opacity-70",
                    )}
                    onClick={() =>
                      navigate({
                        to: "/accounts/$id",
                        params: { id: a.accountUuid || a.uuid || a.id },
                      })
                    }
                  >
                    <div
                      className="shrink-0 -m-2 mt-0 p-2 cursor-pointer"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setRowSelected(a, !selected[a.id]);
                      }}
                    >
                      <Checkbox
                        className="h-5 w-5 pointer-events-none"
                        checked={!!selected[a.id]}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${dot} ${online && !isZivpn ? "online-dot-glow" : ""}`}
                        />
                        <span
                          className={`truncate text-sm font-medium ${isDisabled ? "line-through text-muted-foreground" : "text-foreground"}`}
                        >
                          {a.username}
                        </span>
                        {(() => {
                          const tag = activationTag(a);
                          return tag ? (
                            <Badge variant="outline" size="xs" className={tag.cls} title={tag.title}>
                              {tag.label}
                            </Badge>
                          ) : null;
                        })()}
                        {isDisabled && <Lock className="h-3 w-3 shrink-0 text-warning" />}
                        {overQuota && (
                          <Badge
                            variant="outline"
                            className="border-destructive/40 bg-destructive/10 text-destructive text-micro px-1 py-0"
                          >
                            Quota
                          </Badge>
                        )}
                        <IpStrikeBadge names={[String(a.id), a.username, loginUsername]} />
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground min-w-0">
                        <ProtocolBadge protocol={a.protocol} size="xs" />
                        <span className="text-muted-foreground/50">·</span>
                        <span className="mono tabular-nums truncate">
                          {formatRemaining(a.expiresAt)}
                        </span>
                        {quotaBytes > 0 && (
                          <>
                            <span className="text-muted-foreground/50">·</span>
                            <span
                              className={`mono tabular-nums ${overQuota ? "text-destructive" : quotaPct > 80 ? "text-warning" : ""}`}
                            >
                              {quotaPct}%
                            </span>
                          </>
                        )}
                        {(() => {
                          const rate = liveRateFromSeries(
                            userSeries,
                            a.id,
                            a.username,
                            loginUsername,
                            sshLoginName(a.username, a.id),
                          );
                          if (!online || rate.downBps + rate.upBps <= 0) return null;
                          return (
                            <>
                              <span className="text-muted-foreground/50">·</span>
                              <span className="mono tabular-nums whitespace-nowrap">
                                <span className="text-success">↓{fmtBps(rate.downBps)}</span>{" "}
                                <span className="text-primary">↑{fmtBps(rate.upBps)}</span>
                              </span>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="mono max-w-[44%] shrink-0 text-right text-caption leading-snug">
                      {isZivpn ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-muted-foreground">
                          <span className="inline-block h-1 w-1 rounded-full bg-muted-foreground" /> UDP
                        </span>
                      ) : online ? (
                        <div>
                          <div className="text-success font-semibold whitespace-nowrap">
                            Online · {liveIps || 1}
                            {a.ipLimit ? `/${a.ipLimit}` : ""}
                          </div>
                          {liveSessions.length > 0 && (
                            <div className="flex max-w-[180px] flex-wrap justify-end gap-1 text-muted-foreground/70">
                              {liveSessions.map((session) => (
                                <span key={session.nodeId} className="truncate">
                                  {nodeLabel(session.onlineNodeId ?? session.nodeId)}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : pres?.lastSeenAt ? (
                        <div>
                          <div className="text-warning font-semibold whitespace-nowrap">
                            {fmtAgo(Date.now() - pres.lastSeenAt)}
                          </div>
                          <div className="truncate text-muted-foreground/70">
                            {nodeLabel(pres.nodeId)}
                          </div>
                        </div>
                      ) : neverConnected ? (
                        <div className="text-muted-foreground/50">Never connected</div>
                      ) : (
                        <div className="text-destructive font-semibold whitespace-nowrap">
                          Offline
                        </div>
                      )}
                      <div className="mt-1.5 flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground hover:text-foreground"
                          aria-label={`Copy subscription link for ${a.username}`}
                          title="Copy subscription link"
                          onClick={(e) => {
                            e.stopPropagation();
                            void copySub(a.id).catch(() => toast.error("Couldn't copy the subscription link"));
                          }}
                        >
                          <Link2 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground hover:text-foreground"
                          aria-label={`Show subscription QR for ${a.username}`}
                          title="Subscription QR"
                          onClick={(e) => {
                            e.stopPropagation();
                            setQrAccount(a);
                          }}
                        >
                          <QrCode className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div> : <div className="directory-table min-w-0">
          <Table containerClassName="operator-table-scroll" className={cn("operator-table table-fixed w-full", allColumns ? "min-w-[1700px]" : "compact-directory")}>
            <TableHeader>
              <TableRow className="hover:bg-transparent border-border/60 [&>th]:h-11 [&>th]:px-4 [&>th]:align-middle [&>th]:text-micro [&>th]:font-semibold [&>th]:uppercase [&>th]:tracking-[0.08em] [&>th]:text-muted-foreground/70 [&>th:first-child]:pl-6 [&>th:last-child]:pr-6">
                <TableHead className="w-[52px]">
                  <Checkbox aria-label="Select this page"
                    disabled={!pageRows.length}
                    checked={pageRows.length > 0 && pageRows.every(a => selected[a.id]) ? true : pageRows.some(a => selected[a.id]) ? "indeterminate" : false}
                    onCheckedChange={value => setSelected(value ? Object.fromEntries(pageRows.map(a => [a.id, true])) : {})} />
                </TableHead>

                <TableHead className="w-[220px] text-left">User</TableHead>
                <TableHead className="w-[140px] text-left">Protocol</TableHead>
                <TableHead className="w-[170px] text-left">Telegram</TableHead>
                <TableHead className="w-[140px] text-left">Expires</TableHead>
                <TableHead className="w-[120px] text-left">IP limit</TableHead>
                <TableHead className="w-[110px] text-left">Speed</TableHead>
                <TableHead className="w-[300px] text-left">Bandwidth</TableHead>
                <TableHead className="w-[140px] text-center">Online</TableHead>
                <TableHead className="w-[130px] text-center">Status</TableHead>
                <TableHead className="w-[136px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((a) => {
                const loginUsername =
                  a.loginUsername ??
                  (a.protocol === "ssh" ? sshLoginName(a.username, a.id) : undefined);
                const usedBytes = usedByAccount.get(String(a.id)) ?? 0;
                const hasEverConnected = usedBytes > 0;
                // Strict per-account lookup — never fall back to `${protocol}:${username}` because
                // it can cross-attribute liveness between SSH and Xray rows that share a username.
                // The connections table collapses an account to ONE row per node,
                // so it can never express "13 devices online". The fleet device
                // registry is the same source the IP limiter enforces against, so
                // take the larger of the two and the cell stops sitting on 1.
                const liveIps = Math.max(
                  liveMap.get(String(a.id)) ?? 0,
                  fleetDevices(fleetIpsAll, String(a.id), a.username, loginUsername).count,
                );
                // Liveness is push-driven and protocol-scoped: when Xray and SSH
                // share a username, only that protocol's session row turns green.
                const liveSessions = onlineSessionsForUser(
                  presence,
                  a.username,
                  loginUsername,
                  protoGroupOf(a.protocol),
                  accountIdsOf(a),
                );
                const pres0 =
                  liveSessions[0] ??
                  presenceOf(
                    presence,
                    a.username,
                    loginUsername,
                    protoGroupOf(a.protocol),
                    accountIdsOf(a),
                  );
                const nodeOnline = liveSessions.length > 0;
                // Same single source of truth as the mobile card and the account
                // detail page: presence only, so all three flip on one tick.
                const online = nodeOnline;

                const neverConnected = !online && !hasEverConnected && !pres0?.lastSeenAt;
                const quotaBytes = (a.quotaGb ?? 0) * 1024 ** 3;
                const overQuota = quotaBytes > 0 && usedBytes >= quotaBytes;
                const quotaPct =
                  quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
                const isDisabled = a.status === "locked" || a.status === "suspended";
                // The IP-LIMIT cell must never read 0 while the row is green: the
                // IP tracker only learns an address once the node reports one, so
                // a live tunnel showed "0 / 2" and looked frozen. Fall back to the
                // number of live sessions (min 1), exactly like the Online badge.
                const ipsLive = liveIps || (online ? Math.max(1, liveSessions.length) : 0);

                const pres = pres0;
                const fmtSpeed = (kbps?: number) =>
                  !kbps
                    ? "∞"
                    : kbps >= 1000
                      ? `${(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} M`
                      : `${kbps} k`;
                return (
                  <TableRow
                    key={a.id}
                    className={cn(
                      "group/row cursor-pointer border-border/40 transition-colors [&>td]:h-[3.5rem] [&>td]:px-3.5 [&>td]:py-2.5 [&>td]:align-middle [&>td:first-child]:pl-5 [&>td:last-child]:pr-5",
                      selected[a.id]
                        ? "bg-primary/8"
                        : "hover:bg-muted/25",
                      isDisabled && "opacity-70",
                    )}
                    onClick={() =>
                      navigate({
                        to: "/accounts/$id",
                        params: { id: a.accountUuid || a.uuid || a.id },
                      })
                    }
                  >
                    <TableCell
                      className="cursor-pointer"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setRowSelected(a, !selected[a.id]);
                      }}
                    >
                      <Checkbox
                        className="h-[18px] w-[18px] pointer-events-none"
                        checked={!!selected[a.id]}
                      />
                    </TableCell>

                    <TableCell>
                      <div className="flex items-center gap-2">
                        {(() => {
                          const isZivpn = a.protocol === "zivpn";
                          if (isZivpn) {
                            return (
                              <span
                                title="UDP tunnel · liveness not tracked"
                                className="relative inline-flex h-2 w-2 shrink-0"
                              >
                                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                              </span>
                            );
                          }
                          // green = online, orange = never connected yet, red = offline (was online before)
                          const color = online
                            ? "bg-success"
                            : neverConnected
                              ? "bg-warning"
                              : "bg-destructive";
                          const label = online
                            ? "Online"
                            : neverConnected
                              ? "Not connected yet"
                              : "Offline";
                          return (
                            <span title={label} className="relative inline-flex h-2 w-2 shrink-0">
                              <span
                                className={`relative inline-flex h-2 w-2 rounded-full ${color} ${online ? "online-dot-glow" : ""}`}
                              />
                            </span>
                          );
                        })()}

                        <Link
                          to="/accounts/$id"
                          params={{ id: a.accountUuid || a.uuid || a.id }}
                          className={`font-semibold tracking-tight transition-colors hover:text-primary hover:underline ${isDisabled ? "line-through text-muted-foreground" : "text-foreground"}`}
                        >
                          {a.username}
                        </Link>
                      </div>
                      {(() => {
                        const tag = activationTag(a);
                        if (!tag) return null;
                        return (
                          <div className="mt-1 flex flex-wrap gap-1">
                            <span
                              title={tag.title}
                              className={`inline-flex items-center rounded border px-1.5 py-[1px] text-micro font-medium ${tag.cls}`}
                            >
                              {tag.label}
                            </span>
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="min-w-0">
                      {(() => {
                        const sibs =
                          ["vless", "vmess", "trojan"].includes(a.protocol)
                            ? Array.from(
                                siblingProtoMap.get(
                                  `${a.telegramId ?? ""}|${a.username.toLowerCase()}`,
                                ) ?? [a.protocol],
                              )
                            : [a.protocol];
                        const order: Protocol[] = ["vless", "vmess", "trojan", "ssh", "zivpn", "wireguard", "amneziawg", "mtproto"];
                        sibs.sort((x, y) => order.indexOf(x) - order.indexOf(y));
                        return (
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            {sibs.map((p) => (
                              <ProtocolBadge
                                key={p}
                                protocol={p}
                                size="sm"
                                dot={false}
                                className={cn(
                                  "rounded-md",
                                  p !== a.protocol && "opacity-50 saturate-50",
                                )}
                              />
                            ))}
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell>
                      {a.telegramId ? (
                        <Link
                          to="/users"
                          search={{ tg: a.telegramId }}
                          onClick={(e) => e.stopPropagation()}
                          title="Open this Telegram user in the panel"
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 mono text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground whitespace-nowrap"
                        >
                          <svg viewBox="0 0 24 24" className="h-3 w-3 shrink-0" fill="currentColor">
                            <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.894 8.221l-1.97 9.28c-.145.658-.537.818-1.084.508l-3-2.21-1.446 1.394c-.14.18-.357.295-.6.295-.002 0-.003 0-.005 0l.213-3.054 5.56-5.022c.24-.213-.054-.334-.373-.121l-6.869 4.326-2.96-.924c-.64-.203-.654-.64.135-.954l11.566-4.458c.538-.196 1.006.128.832.94z" />
                          </svg>
                          TG · {a.telegramId}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground/40 text-xs">—</span>
                      )}
                    </TableCell>
                    <TableCell className="mono text-xs whitespace-nowrap">
                      <div className="flex flex-col leading-tight">
                        <span className="text-foreground">{formatDate(a.expiresAt)}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatRemaining(a.expiresAt)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {a.ipLimit ? (
                        <div className="flex items-baseline gap-1">
                          <span className="mono tabular-nums text-sm font-medium text-foreground">
                            {ipsLive}
                          </span>
                          <span className="text-muted-foreground/60 text-xs">/ {a.ipLimit}</span>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">Unlimited</span>
                      )}
                    </TableCell>
                    <TableCell className="mono text-xs whitespace-nowrap">
                      {(() => {
                        // Realtime throughput (last 2 min of per-user samples). Falls
                        // back to the configured limit when the user is idle.
                        const rate = liveRateFromSeries(
                          userSeries,
                          a.id,
                          a.username,
                          loginUsername,
                          sshLoginName(a.username, a.id),
                        );
                        const flowing = online && rate.downBps + rate.upBps > 0;
                        return (
                          <div className="flex flex-col gap-0.5">
                            <span className="text-muted-foreground/80">
                              <span className="text-muted-foreground/50">↓</span>{" "}
                              <span
                                className={`tabular-nums ${flowing ? "text-success" : "text-foreground"}`}
                              >
                                {flowing ? fmtBps(rate.downBps) : fmtSpeed(a.speedDnKbps)}
                              </span>
                            </span>
                            <span className="text-muted-foreground/80">
                              <span className="text-muted-foreground/50">↑</span>{" "}
                              <span
                                className={`tabular-nums ${flowing ? "text-primary" : "text-foreground"}`}
                              >
                                {flowing ? fmtBps(rate.upBps) : fmtSpeed(a.speedUpKbps)}
                              </span>
                            </span>
                          </div>
                        );
                      })()}
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      {quotaBytes > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="mono tabular-nums">
                              <span
                                className={
                                  overQuota
                                    ? "text-destructive font-semibold"
                                    : "text-foreground font-medium"
                                }
                              >
                                {formatBytes(usedBytes)}
                              </span>
                              <span className="text-muted-foreground"> / {a.quotaGb} GB</span>
                            </span>
                            <span
                              className={`mono tabular-nums text-xs font-semibold ${overQuota ? "text-destructive" : quotaPct > 80 ? "text-warning" : "text-muted-foreground"}`}
                            >
                              {quotaPct}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted dark:bg-muted/60 border border-border/40">
                            {quotaPct > 0 && (
                              <div
                                className={`h-full rounded-full transition-all duration-500 ${overQuota ? "bg-destructive" : quotaPct > 80 ? "bg-warning" : "bg-success"}`}
                                style={{ width: `${Math.max(3, quotaPct)}%` }}
                              />
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="mono tabular-nums text-xs text-foreground font-medium">
                            {formatBytes(usedBytes)}
                          </span>
                          <span className="text-micro text-muted-foreground/60">
                            · Unlimited
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {a.protocol === "zivpn" ? (
                        <span
                          className="mono inline-flex h-[22px] items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 text-caption font-medium text-muted-foreground whitespace-nowrap"
                          title="UDP tunnel — per-session tracking not available"
                        >
                          <span className="inline-block h-1.5 w-1.5 rounded-full bg-muted-foreground/70 shrink-0" />
                          UDP
                        </span>
                      ) : online ? (
                        // Show the *currently claiming* node when we have one, so the row
                        // answers "where is this active session landing?" at a glance.
                        // pres.onlineNodeId is the live claimer; fall back to pres.nodeId
                        // for the brief window where liveIps say online but the
                        // presence poll hasn't landed the onlineNodeId yet.
                        <span className="mono inline-flex flex-col items-center leading-tight text-caption">
                          <span
                            className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border border-success/25 bg-success/10 px-2 text-caption font-semibold text-success"
                            title={pres?.onlineNodeId ? `On ${pres.onlineNodeId}` : "Online"}
                          >
                            <span className="inline-block h-1.5 w-1.5 rounded-full bg-success online-dot-glow shrink-0" />
                            Online · {ipsLive || 1}
                            {a.ipLimit ? `/${a.ipLimit}` : ""}
                          </span>
                          {liveSessions.length > 0 && (
                            <span className="mt-0.5 flex max-w-[140px] flex-wrap justify-center gap-x-1 text-muted-foreground/70 font-normal normal-case">
                              {liveSessions.map((session) => (
                                <span key={session.nodeId} className="truncate">
                                  {nodeLabel(session.onlineNodeId ?? session.nodeId)}
                                </span>
                              ))}
                            </span>
                          )}
                          {(() => {
                            // Client IP of the live session — same value the node
                            // detail page shows, so both screens agree.
                            const devs = fleetDevices(
                              fleetIpsAll,
                              String(a.id),
                              a.username,
                              (a as { loginUsername?: string }).loginUsername,
                            );
                            // Every live address: fleet registry first, then the
                            // IPs each live session row carries.
                            const allIps = [
                              ...new Set([
                                ...devs.ips,
                                ...liveSessions.flatMap((s) => [...(s.ips ?? []), ...(s.ip ? [s.ip] : [])]),
                              ]),
                            ];
                            const ip = pres?.ip && allIps.includes(pres.ip) ? pres.ip : allIps[0];
                            if (!ip) return null;
                            if (allIps.length === 1) {
                              return (
                                <span className="mt-1 inline-flex max-w-[140px] items-center gap-1 truncate rounded-md border border-border/60 bg-background/60 px-1.5 py-[1px] text-caption font-normal normal-case tracking-tight text-muted-foreground">
                                  {ip}
                                </span>
                              );
                            }
                            return (
                              <Popover>
                                <PopoverTrigger asChild>
                                  <button
                                    type="button"
                                    data-no-row-open
                                    onClick={(e) => e.stopPropagation()}
                                    className="mt-1 inline-flex max-w-[140px] items-center gap-1 truncate rounded-md border border-border/60 bg-background/60 px-1.5 py-[1px] text-caption font-medium normal-case tracking-tight text-muted-foreground transition-colors duration-200 hover:border-primary/40 hover:text-foreground"
                                    aria-label={`Show all ${allIps.length} connected IPs`}
                                  >
                                    <span className="truncate">{ip}</span>
                                    <span className="shrink-0 rounded-sm bg-primary/12 px-1 text-micro font-semibold text-primary tabular-nums">
                                      +{allIps.length - 1}
                                    </span>
                                  </button>
                                </PopoverTrigger>
                                <PopoverContent
                                  align="center"
                                  className="w-64 p-3"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="mb-2 flex items-center justify-between gap-2">
                                    <span className="text-caption font-semibold text-foreground">
                                      Connected IPs
                                    </span>
                                    <span className="rounded-full bg-primary/12 px-1.5 py-0.5 text-micro font-semibold text-primary tabular-nums">
                                      {allIps.length}
                                    </span>
                                  </div>
                                  <ul className="max-h-72 space-y-1 overflow-y-auto pr-1">
                                    {allIps.map((addr) => (
                                      <li
                                        key={addr}
                                        className="mono flex items-center gap-2 rounded-md border border-border/60 bg-background/50 px-2 py-1 text-caption text-muted-foreground"
                                      >
                                        <span className="h-1 w-1 shrink-0 rounded-full bg-success" />
                                        <span className="truncate">{addr}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </PopoverContent>
                              </Popover>
                            );
                          })()}
                        </span>
                      ) : pres && pres.lastSeenAt ? (
                        <span
                          className="mono inline-flex flex-col items-center leading-tight text-xs text-muted-foreground"
                          title={`Last seen ${new Date(pres.lastSeenAt).toLocaleString()}`}
                        >
                          <span className="text-warning">
                            {fmtAgo(Date.now() - pres.lastSeenAt)}
                          </span>
                          <span className="truncate max-w-[120px]">{nodeLabel(pres.nodeId)}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground/50">—</span>
                      )}
                    </TableCell>

                    <TableCell className="text-center">
                      {(() => {
                        const isQuotaLock = a.status === "suspended" && overQuota;
                        // Keep the row badge in sync with the dashboard "Expired" stat:
                        // both must treat a passed expiresAt as expired even when the
                        // server hasn't flipped a.status yet.
                        const expTs = a.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
                        const isExpired =
                          a.status === "expired" || (Number.isFinite(expTs) && expTs <= Date.now());
                        const label = isQuotaLock
                          ? "Quota lock"
                          : isExpired
                            ? "Expired"
                            : a.status.charAt(0).toUpperCase() + a.status.slice(1);
                        const title = isQuotaLock
                          ? `Bandwidth quota exhausted (${formatBytes(usedBytes)} / ${a.quotaGb}G). Reset traffic to re-enable.`
                          : isExpired
                            ? `Expired${a.expiresAt ? ` on ${new Date(a.expiresAt).toLocaleString()}` : ""}${a.status !== "expired" ? ` (server status still "${a.status}")` : ""}`
                            : a.status === "pending"
                              ? a.note || a.warning
                                ? `Pending — SSH provisioning error: ${a.note || a.warning}`
                                : "Pending — SSH Linux user was not created yet. Click Repair SSH."
                              : a.status;
                        return (
                          <div className="flex flex-col items-center gap-1" title={title}>
                            <StatusLabel
                              status={
                                isQuotaLock || isExpired || a.status === "suspended"
                                  ? "expired"
                                  : a.status === "active"
                                    ? "active"
                                    : a.status === "trial"
                                      ? "info"
                                      : a.status === "pending" || a.status === "locked"
                                        ? "pending"
                                        : "unknown"
                              }
                              label={
                                isQuotaLock ? (
                                  <span className="inline-flex items-center gap-1">
                                    <Lock className="h-2.5 w-2.5 shrink-0" /> {label}
                                  </span>
                                ) : (
                                  label
                                )
                              }
                              glow={online && !isQuotaLock && !isExpired && a.status === "active"}
                              className="whitespace-nowrap"
                            />
                            {a.trial && a.status !== "trial" && (
                              <span className="text-micro font-medium text-muted-foreground">Trial</span>
                            )}
                            <IpStrikeBadge names={[String(a.id), a.username, loginUsername]} />
                          </div>
                        );
                      })()}
                    </TableCell>

                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="row-actions flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground hover:text-foreground"
                          aria-label={`Copy subscription link for ${a.username}`}
                          title="Copy subscription link"
                          onClick={() => void copySub(a.id).catch(() => toast.error("Couldn't copy the subscription link"))}
                        >
                          <Link2 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground hover:text-foreground"
                          aria-label={`Show subscription QR for ${a.username}`}
                          title="Subscription QR"
                          onClick={() => setQrAccount(a)}
                        >
                          <QrCode className="h-3.5 w-3.5" />
                        </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" className="h-7 w-7 text-muted-foreground hover:text-foreground" aria-label={"Actions for " + a.username}><Ellipsis /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <DropdownMenuItem asChild>
                            <Link to="/accounts/$id" params={{ id: a.accountUuid || a.uuid || a.id }}><Pencil /> Edit account</Link>
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void copySub(a.id).catch(() => toast.error("Couldn't copy the subscription link"))}>
                            <ExternalLink /> Copy subscription link
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void api.accounts.subscriptionUrl(a.id).then(({ url }) => {
                            if (!url) throw new Error();
                            window.open(url + "?type=html", "_blank", "noopener,noreferrer");
                          }).catch(() => toast.error("Couldn't open the subscription"))}>
                            <ExternalLink /> Open subscription
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void api.accounts.sendTelegram(a.id).then(() => toast.success("Sent via Telegram", { important: true })).catch(() => toast.error("Telegram delivery failed"))}>
                            <Send /> Send via Telegram
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={bulk.isPending} onSelect={() => extendAccounts([a.id], 7)}>
                            <Clock /> Extend by 7 days
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={bulk.isPending} onSelect={() => extendAccounts([a.id], 30)}>
                            <Clock /> Extend by 30 days
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem disabled={setThrottle.isPending || (a.speedDnKbps === 10000 && a.speedUpKbps === 10000)}
                            onSelect={() => setThrottle.mutate({ id: a.id, downKbps: 10000, upKbps: 10000 })}>
                            <Gauge /> Throttle to 10 Mbps
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={setThrottle.isPending || (a.speedDnKbps === 50000 && a.speedUpKbps === 50000)}
                            onSelect={() => setThrottle.mutate({ id: a.id, downKbps: 50000, upKbps: 50000 })}>
                            <Gauge /> Throttle to 50 Mbps
                          </DropdownMenuItem>
                          {(a.speedDnKbps > 0 || a.speedUpKbps > 0) && (
                            <DropdownMenuItem disabled={setThrottle.isPending} onSelect={() => setThrottle.mutate({ id: a.id, downKbps: 0, upKbps: 0 })}>
                              <Gauge /> Remove speed limit
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem disabled={resetTraffic.isPending} onSelect={() => {
                            if (confirm(`Reset traffic for ${a.username}? Used data (${formatBytes(usedByAccount.get(a.id) ?? a.usedBytes)}) will be zeroed on every node and a quota lock is lifted.`)) resetTraffic.mutate(a.id);
                          }}><RotateCcw /> Reset traffic</DropdownMenuItem>
                          <DropdownMenuItem disabled={toggleLock.isPending} onSelect={() => toggleLock.mutate({ id: a.id, lock: !isDisabled })}>
                            {isDisabled ? <Unlock /> : <Lock />} {isDisabled ? "Enable account" : "Disable account"}
                          </DropdownMenuItem>
                          {a.protocol === "ssh" && a.status === "pending" && <DropdownMenuItem disabled={repair.isPending} onSelect={() => repair.mutate(a.id)}><Wrench /> Repair SSH login</DropdownMenuItem>}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={remove.isPending} onSelect={() => {
                            if (confirm(`Delete ${a.username}?\n\nTheir login, subscription link and quota are removed and credentials are purged from every node. Purchased-account history is retained.`)) remove.mutate(a.id);
                          }}><Trash2 /> Delete account</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={11} className="py-0">
                    <EmptyState
                      icon={Users2}
                      title={accountListError ? "Accounts unavailable" : accountListPending ? "Loading accounts" : "No accounts"}
                      description={accountListError ? "The panel could not refresh the account list." : accountListPending ? undefined : "No accounts match the current filters."}
                      actionLabel={accountListError ? "Retry" : undefined}
                      onAction={() => void refetchAccounts()}
                      inset
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>}
        {lastPage > 0 && <nav aria-label="Account pages" className="flex flex-wrap items-center justify-between gap-2 border-t p-4">
          <Button size="sm" variant="outline" disabled={!page} onClick={() => goToPage(page - 1)}>Previous</Button>
          <span className="text-xs tabular-nums text-muted-foreground">Page {page + 1} of {lastPage + 1}</span>
          <Button size="sm" variant="outline" disabled={page === lastPage} onClick={() => goToPage(page + 1)}>Next</Button>
        </nav>}
      </Card>

      <Toaster id={ACCOUNT_CREATION_SNACKBAR} position="bottom-center" visibleToasts={1} />
      {open && (
        <CreateDialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setCreatePlanId("");
          }}
          initialKind={search.create}
          initialPlanId={createPlanId}
        />
      )}
      <TrialDialog open={trialOpen} onOpenChange={setTrialOpen} />
      <BulkCreateDialog open={bulkOpen} onOpenChange={setBulkOpen} />
      <EditDialog id={editId} onOpenChange={(b) => !b && setEditId(null)} />
      <AccountQrDialog account={qrAccount} onOpenChange={(open) => { if (!open) setQrAccount(null); }} />
    </PageBody>
  );
}

// ============ Shared helpers ============

function AccountQrDialog({
  account,
  onOpenChange,
}: {
  account: Account | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [src, setSrc] = useState("");
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!account) {
      setSrc("");
      setUrl("");
      return;
    }
    let alive = true;
    setSrc("");
    setUrl("");
    api.accounts
      .subscriptionUrl(account.id)
      .then(({ url: nextUrl }) => {
        if (!alive) return;
        setUrl(nextUrl);
        return QRCode.toDataURL(nextUrl, { margin: 1, width: 280, errorCorrectionLevel: "M" });
      })
      .then((data) => {
        if (alive && data) setSrc(data);
      })
      .catch(() => {
        if (alive) toast.error("Couldn't load the subscription QR");
      });
    return () => {
      alive = false;
    };
  }, [account]);

  return (
    <Dialog open={!!account} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-muted-foreground" /> Subscription QR
          </DialogTitle>
          <DialogDescription>{account ? account.username : ""}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3 py-1">
          {src ? (
            <img
              src={src}
              alt={`Subscription QR for ${account?.username ?? "account"}`}
              className="h-56 w-56 rounded-lg border border-border bg-white p-2"
            />
          ) : (
            <div className="flex h-56 w-56 items-center justify-center rounded-lg border border-border bg-muted/30">
              <Skeleton className="h-44 w-44" />
            </div>
          )}
          <div className="flex w-full items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/40 px-2 py-1.5 text-caption text-muted-foreground">
              {url || "Loading…"}
            </code>
            <CopyButton text={() => url} iconOnly label="Copy link" copiedLabel="Copied" toastMessage="Subscription link copied" className="h-8 w-8 shrink-0" />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const HOUR_PRESETS = [1, 2, 3, 6, 12, 24];
const DAY_PRESETS = [7, 30, 90, 365];

function isoIn(ms: number) {
  return new Date(Date.now() + ms).toISOString();
}

function ExpirySelector({
  value,
  onChange,
  compact = false,
}: {
  value: string; // ISO
  onChange: (iso: string) => void;
  compact?: boolean;
}) {
  // datetime-local expects "YYYY-MM-DDTHH:mm" in local time
  const local = useMemo(() => {
    try {
      const d = new Date(value);
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return "";
    }
  }, [value]);
  return (
    <div className="space-y-2">
      <Input
        aria-label="Expiry date"
        type="datetime-local"
        value={local}
        onChange={(e) => {
          const d = new Date(e.target.value);
          if (!isNaN(d.getTime())) onChange(d.toISOString());
        }}
      />
      {!compact && <div className="flex flex-wrap gap-1.5">
        <span className="text-micro font-medium text-muted-foreground self-center pr-1">
          Hours
        </span>
        {HOUR_PRESETS.map((h) => (
          <Button
            key={h}
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => onChange(isoIn(h * 3600_000))}
          >
            +{h}h
          </Button>
        ))}
      </div>}
      <div className="flex flex-wrap gap-1.5">
        <span className="text-micro font-medium text-muted-foreground self-center pr-1">
          Days
        </span>
        {(compact ? [1, 7, 30] : DAY_PRESETS).map((d) => (
          <Button
            key={d}
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => onChange(isoIn(d * 86400_000))}
          >
            +{d === 365 ? "1y" : `${d}d`}
          </Button>
        ))}
      </div>
    </div>
  );
}

const XRAY_PROTOS: { id: "vless" | "vmess" | "trojan"; label: string; desc: string }[] = [
  { id: "vless", label: "VLESS", desc: "Modern, lightweight" },
  { id: "vmess", label: "VMess", desc: "Classic, encrypted" },
  { id: "trojan", label: "Trojan", desc: "TLS-mimicking" },
];

function XrayProtocolPicker({
  value,
  onChange,
  allowed,
  maxPick,
  locked,
}: {
  value: ("vless" | "vmess" | "trojan")[];
  onChange: (p: ("vless" | "vmess" | "trojan")[]) => void;
  allowed?: ("vless" | "vmess" | "trojan")[];
  maxPick?: number;
  locked?: boolean;
}) {
  const isAllowed = (p: "vless" | "vmess" | "trojan") =>
    !allowed || !allowed.length || allowed.includes(p);
  const toggle = (p: "vless" | "vmess" | "trojan") => {
    if (locked) return;
    if (!isAllowed(p)) return;
    if (value.includes(p)) onChange(value.filter((x) => x !== p));
    else {
      if (maxPick && maxPick > 0 && value.length >= maxPick) {
        onChange([...value.slice(0, maxPick - 1), p]);
      } else onChange([...value, p]);
    }
  };
  return (
    <div className="space-y-3">
      <div>
        <Label className="text-sm">
          Xray protocols{" "}
          {locked ? (
            <span className="ml-2 text-micro font-medium text-warning">
              Locked by plan
            </span>
          ) : null}
        </Label>
        {!locked && (allowed?.length || maxPick) ? <p className="mt-1 text-xs text-muted-foreground">
          {allowed?.length ? (
            <span className="ml-1 text-warning">Plan restricts to: {allowed.join(", ")}.</span>
          ) : null}
          {!locked && maxPick && maxPick > 0 ? (
            <span className="ml-1 text-warning">Max {maxPick}.</span>
          ) : null}
        </p> : null}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {XRAY_PROTOS.map((p) => {
          const active = value.includes(p.id);
          const disabled = locked || !isAllowed(p.id);
          return (
            <Button
              key={p.id}
              type="button"
              variant="outline"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => toggle(p.id)}
              className={
                "h-auto justify-start gap-3 rounded-lg px-3.5 py-3 text-left " +
                (disabled && !active
                  ? "opacity-40 cursor-not-allowed border-border/40 bg-background "
                  : active
                    ? locked
                      ? "border-warning/60 bg-warning/10 cursor-not-allowed ring-1 ring-warning/25"
                      : "border-primary bg-primary/10 ring-1 ring-primary/25"
                    : "border-border/60 bg-background hover:border-border hover:bg-muted/40")
              }
            >
              <div
                className={
                  "grid h-5 w-5 shrink-0 place-items-center rounded-md border-2 " +
                  (active
                    ? locked
                      ? "border-warning bg-warning text-warning-foreground"
                      : "border-primary bg-primary text-primary-foreground"
                    : "border-border")
                }
              >
                {active ? <span className="text-xs font-bold leading-none">✓</span> : null}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold tracking-tight">{p.label}</div>
                <div className="text-xs text-muted-foreground">{p.desc}</div>
              </div>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function TransportPicker({
  transports,
  xhttpModes,
  onTransports,
  onModes,
  allowed,
  allowedModes,
  locked,
  protocol = "vless",
}: {
  transports: XrayTransport[];
  xhttpModes: string[];
  onTransports: (t: XrayTransport[]) => void;
  onModes: (m: string[]) => void;
  allowed?: string[];
  allowedModes?: string[];
  locked?: boolean;
  protocol?: string;
}) {
  const isVless = protocol === "vless";
  const isAllowed = (t: string) => !allowed || !allowed.length || allowed.includes(t);
  const isModeAllowed = (m: string) =>
    !allowedModes || !allowedModes.length || allowedModes.includes(m);
  const state: TP.PickerState = { transports, modes: xhttpModes };
  const apply = (next: TP.PickerState) => {
    if (locked) return;
    onTransports(next.transports as XrayTransport[]);
    onModes(next.modes);
  };
  const xhttpOn = transports.includes("xhttp") || transports.includes("reality-xhttp");
  const tcpOn = TP.tcpOn(state);
  const soOn = TP.streamOneOn(state);

  const cellClass = (active: boolean, disabled: boolean, tone: "emerald" | "sky") =>
    "flex h-auto min-w-0 items-center justify-center rounded-lg border px-3 py-3 text-center text-caption font-semibold transition-all " +
    (disabled && !active
      ? "cursor-not-allowed border-border/40 bg-background opacity-40"
      : active
        ? locked
          ? "border-warning/70 bg-warning/[0.06] text-warning"
          : tone === "sky"
            ? "border-primary/70 bg-primary/[0.06] text-primary"
            : "border-success/70 bg-success/[0.06] text-success"
        : "border-border/60 bg-background/60 hover:border-border hover:bg-muted/40");

  const SecRow = ({
    title,
    tls,
    reality,
    onTls,
    onReality,
    tlsKey,
    realityKey,
  }: {
    title: string;
    tls: boolean;
    reality: boolean;
    onTls: () => void;
    onReality: () => void;
    tlsKey: string;
    realityKey: string;
  }) => (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-sm">{title}</Label>
        <span className="text-micro font-medium text-muted-foreground">REALITY on port 443</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Button type="button" variant="outline" aria-pressed={tls} disabled={!!locked || !isAllowed(tlsKey)} onClick={onTls}
          className={cellClass(tls, !!locked || !isAllowed(tlsKey), "emerald")}>TLS</Button>
        <Button type="button" variant="outline" aria-pressed={reality} disabled={!!locked || !isAllowed(realityKey)} onClick={onReality}
          className={cellClass(reality, !!locked || !isAllowed(realityKey), "sky")}>REALITY</Button>
      </div>
    </div>
  );

  const cards = XRAY_TRANSPORTS.filter((t) => !String(t).startsWith("reality-"));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-sm">Transports</Label>
        {locked ? (
          <span className="text-micro font-medium text-warning">Locked by plan</span>
        ) : (
          <span className="text-micro font-medium text-muted-foreground">
            {transports.length} selected
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {cards.map((t) => {
          const active = t === "tcp" ? tcpOn : t === "xhttp" ? xhttpOn : transports.includes(t);
          const disabled = !!locked || (!isAllowed(t) && !(t === "tcp" && isAllowed("reality-tcp")));
          const click = () => {
            if (disabled) return;
            if (t === "tcp") apply(TP.toggleTcpCard(state, protocol));
            else if (t === "xhttp") apply(TP.toggleXhttpCard(state, protocol));
            else apply(TP.normalize({ ...state, transports: active ? transports.filter((x) => x !== t) : [...transports, t] }, protocol));
          };
          return (
            <Button key={t} type="button" variant="outline" aria-pressed={active} disabled={disabled} onClick={click}
              className={cellClass(active, disabled, t === "xhttp" ? "sky" : "emerald")}>
              {XRAY_TRANSPORT_LABELS[t]}
            </Button>
          );
        })}
      </div>

      {isVless && tcpOn ? (
        <SecRow title="TCP security" tls={transports.includes("tcp")} reality={transports.includes("reality-tcp")}
          tlsKey="tcp" realityKey="reality-tcp"
          onTls={() => apply(TP.toggleTcpSecurity(state, "tls", protocol))}
          onReality={() => apply(TP.toggleTcpSecurity(state, "reality", protocol))} />
      ) : null}

      {xhttpOn ? (
        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-sm">xHTTP modes</Label>
            <span className="text-micro font-medium text-muted-foreground">
              {xhttpModes.length ? xhttpModes.join(" · ") : "pick one or more"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {XHTTP_MODES.map((m) => {
              const so = m === "stream-one";
              const on = so ? soOn : xhttpModes.includes(m);
              return (
                <Button key={m} type="button" variant="outline" aria-pressed={on} disabled={!!locked || !isModeAllowed(m)}
                  onClick={() => isModeAllowed(m) && apply(so && isVless ? TP.toggleStreamOneCard(state, protocol) : TP.toggleMode(state, m, protocol))}
                  className={cellClass(on, !!locked || !isModeAllowed(m), "sky")}>
                  {XHTTP_MODE_LABELS[m]}
                </Button>
              );
            })}
          </div>
          {isVless && soOn ? (
            <SecRow title="Stream One security" tls={xhttpModes.includes("stream-one")}
              reality={transports.includes("reality-xhttp")} tlsKey="xhttp" realityKey="reality-xhttp"
              onTls={() => apply(TP.toggleStreamOneSecurity(state, "tls", protocol))}
              onReality={() => apply(TP.toggleStreamOneSecurity(state, "reality", protocol))} />
          ) : null}
        </div>
      ) : null}


      {!locked && allowed && allowed.length ? (
        <p className="text-caption text-warning">Plan allows: {allowed.join(", ")}.</p>
      ) : null}
    </div>
  );
}


/** VLESS flow control. Vision needs a raw TCP + TLS/REALITY inbound, so it is
 *  offered for VLESS only and defaults to none. */
function FlowPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-4">
      <div>
        <Label className="text-sm">VLESS flow</Label>
        <p className="text-xs text-muted-foreground">
          Applies to this account’s VLESS TCP TLS and custom TCP REALITY profiles. Built-in TCP REALITY uses Vision automatically. Other transports ignore this setting.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {XRAY_FLOWS.map((fl) => {
          const active = (value || "") === fl;
          return (
            <button
              key={fl || "none"}
              type="button"
              onClick={() => onChange(fl)}
              className={
                "flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-all " +
                (active
                  ? "border-success/70 bg-success/[0.08] text-success"
                  : "border-border/60 bg-background/60 hover:border-border hover:bg-muted/40")
              }
            >
              <div
                className={
                  "grid h-4 w-4 shrink-0 place-items-center rounded-full border-2 " +
                  (active ? "border-success bg-success" : "border-border")
                }
              />
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{XRAY_FLOW_LABELS[fl]}</span>
                <span className="mono block truncate text-micro text-muted-foreground">
                  {fl || "no flow"}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ============ Create dialog ============

type CreateKind = "ssh" | "xray" | "zivpn" | "wireguard" | "amneziawg" | "mtproto";

function isWgKind(kind: CreateKind): kind is "wireguard" | "amneziawg" {
  return kind === "wireguard" || kind === "amneziawg";
}

/** Types served only by node agents; they share one server selection. */
function usesTunnelNodes(kind: CreateKind): kind is "wireguard" | "amneziawg" | "mtproto" {
  return isWgKind(kind) || kind === "mtproto";
}

/** WireGuard / AmneziaWG / MTProto share the Xray username namespace (same as the backend). */
function planeOfKind(kind: CreateKind): "ssh" | "zivpn" | "xray" {
  return usesTunnelNodes(kind) ? "xray" : kind;
}

/** Keep usernames inside what the panel API accepts: no spaces, no exotic chars. */
function sanitizeUsername(raw: string) {
  return raw
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._-]/g, "")
    .slice(0, 32);
}

/**
 * Usernames are reserved PER PLANE, exactly like the backend
 * (`account_plane` / `username_owner` in backend/agent/main.py, backed by
 * `UNIQUE(protocol, username)`):
 *   * `xray`  — vless / vmess / trojan (one Xray user set)
 *   * `ssh`   — a Linux login (`grvpn-<id>`)
 *   * `zivpn` — a password entry in the ZIVPN daemon
 * An SSH `ibrahim` and an Xray `ibrahim` may therefore coexist — different
 * backends, no collision. What is rejected is a SECOND account inside the
 * SAME plane (two SSH `ibrahim`, or two Xray `ibrahim`). Sibling Xray rows
 * (vless+vmess+trojan issued together) share one Account UUID and are one
 * logical user, so `allowUuid` exempts them.
 * Returns the conflicting account, or undefined when the name is free.
 */
function accountPlane(protocol: string): "ssh" | "zivpn" | "xray" {
  const p = (protocol || "").trim().toLowerCase();
  return p === "ssh" ? "ssh" : p === "zivpn" ? "zivpn" : "xray";
}

/** ZIVPN logins are always namespaced `zv-<name>` (idempotent, mirrors the
 *  backend's `zivpn_username()` so lookups never diverge). */
export function zivpnUsername(username: string): string {
  let u = (username || "").trim();
  while (u.toLowerCase().startsWith("zv-")) u = u.slice(3);
  u = u.replace(/^-+/, "").slice(0, 29);
  return u ? `zv-${u}` : u;
}

/** The spelling an account is SAVED under for a given plane. SSH logins are
 *  namespaced `reignovax-<name>` and ZIVPN `zv-<name>`, both idempotent, so the
 *  stored username is exactly the credential the client types — nothing has to
 *  re-derive it at login or lookup time. */
export function storedUsername(kind: "ssh" | "zivpn" | "xray", username: string): string {
  const u = (username || "").trim();
  if (kind === "ssh") return sshUsername(u);
  if (kind === "zivpn") return zivpnUsername(u);
  return u;
}

function usernameTakenBy(
  accounts: Account[] | undefined,
  username: string,
  plane: "ssh" | "zivpn" | "xray",
  allowUuid?: string,
): Account | undefined {
  const u = username.trim().toLowerCase();
  if (!u) return undefined;
  const allow = (allowUuid ?? "").trim().toLowerCase();
  return (accounts ?? []).find(
    (a) =>
      a.username.trim().toLowerCase() === u &&
      accountPlane(String(a.protocol)) === plane &&
      !(allow && (a.uuid ?? "").trim().toLowerCase() === allow),
  );
}

function protoLabel(p: string) {
  return p === "ssh" ? "SSH" : p === "zivpn" ? "ZIVPN" : p === "wireguard" ? "WireGuard"
    : p === "amneziawg" ? "AmneziaWG" : p === "mtproto" ? "Telegram Proxy" : "Xray";
}

function CreateDialog({
  open,
  onOpenChange,
  initialKind,
  initialPlanId,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
  initialKind?: CreateKind;
  initialPlanId?: string;
}) {
  const { data: plans } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list(), enabled: open });
  // Plan-driven mode: the admin picks a plan up front and the plan owns limits,
  // expiry, protocols and CDN delivery. "New account" keeps every override open.
  const [planMode] = useState(!!initialPlanId);
  const initialPlanChoice = initialPlanId && initialPlanId !== "__pick" ? initialPlanId : "";
  const [overridePlan, setOverridePlan] = useState(false);
  const [kind, setKind] = useState<CreateKind>("ssh");
  const [xrayProtos, setXrayProtos] = useState<("vless" | "vmess" | "trojan")[]>(["vless"]);
  const [activeXrayTab, setActiveXrayTab] = useState<string>("vless");
  const [f, setF] = useState<Partial<Account>>({
    protocol: "ssh",
    username: "",
    password: "",
    planId: initialPlanChoice || undefined,
    ipLimit: 2,
    speedUpKbps: 0,
    speedDnKbps: 0,
    quotaGb: 0,
    expiresAt: isoIn(30 * 86400_000),
    trial: false,
  });
  const selectedPlan = plans?.find((x) => x.id === f.planId);
  const planDriven = planMode && !!selectedPlan;
  // In plan mode the plan owns limits + expiry unless the admin explicitly
  // overrides them for this account. Manual creation always shows both.
  const askExpiry = !planDriven || overridePlan;
  const planLocked = planDriven && !overridePlan;
  // Only what the admin actually picks is provisioned. The old defaults quietly
  // enabled httpupgrade/xhttp, which is why a "WebSocket only" account still
  // showed HTTP Upgrade connection cards.
  const [protoTransports, setProtoTransports] = useState<Record<string, XrayTransport[]>>({
    vless: ["ws"] as any[],
    vmess: ["ws"] as any[],
    trojan: ["ws"] as any[],
  });

  const [protoXhttpModes, setProtoXhttpModes] = useState<Record<string, string[]>>({
    vless: ["stream-up"],
    vmess: ["stream-up"],
    trojan: ["stream-up"],
  });
  // VLESS flow control ("" = none).
  const [vlessFlow, setVlessFlow] = useState<string>("");
  // Multi-node scope for SSH, Xray & ZIVPN. The admin must pick explicitly —
  // no node is ever assigned automatically.
  const [sshNodeIds, setSshNodeIds] = useState<string[]>([]);
  const [xrayNodeIds, setXrayNodeIds] = useState<string[]>([]);
  const [xrayConfigIds, setXrayConfigIds] = useState<string[]>([]);
  const [routeChoices, setRouteChoices] = useState<Record<string, { outbound?: string; bypassSites?: boolean }>>({});
  const { data: routingOutbounds = [] } = useQuery({
    queryKey: ["outbounds"], queryFn: () => api.outbounds.list(), enabled: open && (kind === "ssh" || kind === "xray"),
  });
  const [zivpnNodeIds, setZivpnNodeIds] = useState<string[]>([]);
  const [wgNodeIds, setWgNodeIds] = useState<string[]>([]);
  const [wgOpts, setWgOpts] = useState<WgClientOptions>({});
  const { data: wgDefaults } = useQuery({
    queryKey: ["routing", "wireguard"],
    queryFn: () => api.nodes.getWireguard(),
    enabled: open && isWgKind(kind),
    staleTime: 60_000,
  });
  const [manualUuid, setManualUuid] = useState("");
  const qc = useQueryClient();


  const switchKind = (k: CreateKind) => {
    setKind(k);
    setF((prev) => ({
      ...prev,
      cdnOnly: k === "xray" && prev.cdnOnly === true,
      protocol: k === "ssh" ? "ssh" : k === "zivpn" ? "zivpn" : usesTunnelNodes(k) ? k : "vless",
      // The Telegram proxy has no per-user speed shaping.
      ...(k === "mtproto" ? { speedUpKbps: 0, speedDnKbps: 0 } : {}),
      // ZIVPN never carries an IP / data / speed limit — clear anything a
      // previously selected kind (or plan) left behind.
      ...(k === "zivpn"
        ? {
            ipLimit: 0,
            quotaGb: 0,
            dailyQuotaGb: 0,
            dailyQuotaEnabled: false,
            speedUpKbps: 0,
            speedDnKbps: 0,
          }
        : {}),
    }));
  };

  const { data: allAccounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    enabled: open,
    staleTime: 30_000,
  });

  const usernameError = (() => {
    const u = (f.username ?? "").trim();
    if (!u) return "";
    if (u.length > 32) return "Max 32 characters.";
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(u))
      return "Only letters, numbers, dot, dash and underscore — must start with a letter, number or underscore.";
    // `kind` is already the plane the new account will be provisioned into.
    // ZIVPN names are stored with the `zv-` prefix, so the clash check must
    // compare the prefixed spelling.
    const taken = usernameTakenBy(allAccounts, storedUsername(planeOfKind(kind), u), planeOfKind(kind));

    if (taken)
      return `Already used by another ${protoLabel(taken.protocol)} account — pick a name that is free within ${protoLabel(taken.protocol)}.`;
    return "";
  })();

  // Inline validation — creating an account must never fail silently.
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    setErrors({});
  }, [open, kind]);
  const cdnOnly = kind === "xray" && !!f.cdnOnly;
  const fleetNodes = useNodes();
  const { data: cdns = [] } = useQuery({ queryKey: ["cdns"], queryFn: () => api.cdns.list(), enabled: open && kind === "xray" });
  const cdnScope = cdnDelivery(cdns, f.cdnIds ?? [], fleetNodes, xrayNodeIds);
  const pickedNodeIds =
    cdnOnly ? cdnScope.selected.map(n => n.id) : kind === "ssh" ? sshNodeIds : kind === "xray" ? xrayNodeIds : usesTunnelNodes(kind) ? wgNodeIds : zivpnNodeIds;
  const configsOnSelectedNodes = kind === "xray" && !f.cdnOnly && xrayConfigIds.length
    ? listNodes().filter((node) => pickedNodeIds.includes(node.id) || pickedNodeIds.includes(node.uuid))
        .flatMap((node) => listNodeConfigs(node.id, node.uuid))
    : [];
  const unavailableConfigIds = kind === "xray" && !f.cdnOnly ? xrayConfigIds.filter((id) => !configsOnSelectedNodes.some((profile) =>
    profile.id === id && profile.enabled && xrayProtos.includes(profile.protocol) &&
    matchesConfigTransport(profile, protoTransports[profile.protocol]))) : [];
  // Errors disappear the moment the admin fixes the field.
  useEffect(() => {
    setErrors((e) => {
      const next = { ...e };
      if (next.username && (f.username ?? "").trim() && !usernameError) next.username = "";
      if (next.nodes && pickedNodeIds.length > 0) next.nodes = "";
      if (next.protocols && xrayProtos.length > 0) next.protocols = "";
      if (next.expiresAt && f.expiresAt) next.expiresAt = "";
      return next;
    });
  }, [f.username, usernameError, pickedNodeIds.length, xrayProtos.length, f.expiresAt]);

  const validate = () => {
    const next: Record<string, string> = {};
    const username = (f.username ?? "").trim();
    if (!username) next.username = "Username is required.";
    else if (usernameError) next.username = usernameError;
    if (kind === "xray" && !cdnOnly && (!xrayProtos.length || xrayProtos.some(proto => !protoTransports[proto]?.length)))
      next.protocols = "Choose a transport for each selected Xray protocol.";
    if (pickedNodeIds.length === 0)
      next.nodes = "Select at least one node for this user.";
    else if (unavailableConfigIds.length) next.configs = "Some custom profiles are unavailable on the selected nodes.";
    if (kind === "xray" && f.cdnOnly) {
      if (!f.cdnIds?.length) next.cdnIds = "Choose at least one CDN for a CDN-only account.";
      else if (pickedNodeIds.length && !cdnScope.protocol) next.cdnIds = "Choose endpoints with a shared Xray protocol and a selected node for every endpoint.";
    }
    if (askExpiry && !f.expiresAt) next.expiresAt = "Expiry date is required.";
    setErrors(next);
    const missing = Object.values(next).filter(Boolean);
    if (missing.length) {
      toast.error(
        missing.length === 1 ? missing[0] : `${missing.length} fields need attention`,
        { toasterId: ACCOUNT_CREATION_SNACKBAR, description: missing.length > 1 ? missing.join(" · ") : undefined },
      );
      return false;
    }
    return true;
  };

  const create = useMutation({
    mutationFn: async () => {
      const username = (f.username ?? "").trim();
      if (usernameError) throw new Error(usernameError);
      if (!username) throw new Error("Username is required");
      if (plans?.find(p => p.id === f.planId)?.cdnOnly && !cdnOnly) throw new Error("This plan requires CDN-only delivery.");
      // Nodes are never assigned automatically — the admin must pick at least
      // one. There is no unassigned-account state: create the local/first
      // node before creating accounts.
      const pickedNodes = pickedNodeIds;
      if (pickedNodes.length === 0)
        throw new Error("Select at least one node for this user");
      // Plan-driven accounts keep the plan's duration unless expiry is visible
      // for an override; never send an epoch-0 date for a blank field.
      const expiresIso = f.expiresAt
        ? new Date(f.expiresAt).toISOString()
        : new Date(Date.now() + ((selectedPlan?.durationDays || 30) * 86400_000)).toISOString();
      // A reused username must never inherit the previous holder's usage,
      // presence or device history.
      // Local username-keyed state is cleared synchronously by this helper;
      // wait for the server purge too so the new account cannot race and
      // display the deleted holder's last node/IP or old traffic. The helper
      // swallows offline cleanup failures after clearing local state.
      // Finish the server-side purge before creating the replacement account.
      // Fire-and-forget left a race where a heartbeat could reattach the old
      // holder's cumulative usage to the new account with the same username.
      // ...but names still owned by a LIVE account (the SSH login name
      // `grvpn-<user>` of an existing SSH user, say) must survive: purging
      // them wiped a working user's counters on every new account creation.
      await resetUsernameState(storedUsername(planeOfKind(kind), username), {
        preserve: (allAccounts ?? []).flatMap((a) => {
          const other = (a.username ?? "").trim();
          if (!other) return [];
          return a.protocol === "ssh" ? [other, ...sshLoginNames(other, a.id)] : [other];
        }),
        protocol: planeOfKind(kind),
      });

      if (kind === "mtproto") {
        // The 32-hex client secret is generated by the panel; expiry, data,
        // daily data and device limits apply like Xray.
        const payload: Partial<Account> = {
          ...f,
          username,
          protocol: "mtproto",
          expiresAt: expiresIso,
          password: undefined,
          speedUpKbps: 0,
          speedDnKbps: 0,
          cdnIds: [],
          cdnOnly: false,
        };
        return [await api.accounts.create({ ...payload, assignedNodeIds: pickedNodes })];
      }

      if (isWgKind(kind)) {
        // Keys and the tunnel address are generated by the panel; every Xray
        // limit (IP, speed, quota, daily quota, expiry) applies as-is.
        const optsError = wgOptionsError(wgOpts);
        if (optsError) throw new Error(optsError);
        const payload: Partial<Account> = {
          ...f,
          username,
          protocol: kind,
          wgSettings: compactWgOptions(wgOpts),
          expiresAt: expiresIso,
          password: undefined,
          cdnIds: [],
          cdnOnly: false,
        };
        return [await api.accounts.create({ ...payload, assignedNodeIds: pickedNodes })];
      }

      if (kind === "ssh" || kind === "zivpn") {
        const payload: Partial<Account> = {
          ...f,
          username: storedUsername(kind, username),
          protocol: kind,
          expiresAt: expiresIso,
          cdnOnly: false,
          // ZIVPN authenticates by password only: no IP limit, no data /
          // daily quota, no shaping, and no Xray/CDN profiles. Only assigned
          // nodes + expiry apply.
          ...(kind === "zivpn"
            ? {
                cdnIds: [],
                ipLimit: 0,
                quotaGb: 0,
                dailyQuotaGb: 0,
                dailyQuotaEnabled: false,
                speedUpKbps: 0,
                speedDnKbps: 0,
              }
            : {}),
        };
        return [await api.accounts.create({ ...payload, assignedNodeIds: pickedNodes })];
      }
      if (cdnOnly && !cdnScope.protocol) throw new Error("The selected CDN endpoints and nodes are incompatible.");
      const protos = cdnOnly && cdnScope.protocol ? [cdnScope.protocol] : xrayProtos.length ? xrayProtos : (["vless"] as const);
      // Share a single UUID across sibling protocol accounts so the UI can
      // collapse them into one row (and traffic dedup treats them as one user).
      const sharedUuid =
        manualUuid && /^[0-9a-f-]{8,}$/i.test(manualUuid)
          ? manualUuid.trim()
          : ((globalThis.crypto?.randomUUID?.() as string | undefined) ??
            `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 14)}`);
      const results = [];
      for (const proto of protos) {
        const payload: Partial<Account> & {
          transports?: string[];
          xhttpMode?: string;
          uuid?: string;
          flow?: string;
        } = {
          ...f,
          username,
          protocol: proto as Protocol,
          expiresAt: expiresIso,
          transports: cdnOnly ? cdnScope.transports : protoTransports[proto] ?? ["ws"],
          xhttpMode: cdnOnly ? "auto" : (protoTransports[proto] ?? []).includes("xhttp")
            ? TP.serializeModes([...new Set([...(protoXhttpModes[proto] ?? []), ...(f.cdnIds?.length ? ["auto" as const] : [])])]) || "auto"
            : undefined,
          flow: cdnOnly ? "" : TP.flowToSend(
            { transports: protoTransports[proto] ?? [], modes: protoXhttpModes[proto] ?? [] },
            proto,
            vlessFlow,
          ),

          password: undefined,
          uuid: sharedUuid,
          cdnOnly,
          cdnIds: f.cdnIds ?? [],
        };
        results.push(await api.accounts.create({ ...payload, assignedNodeIds: pickedNodes }));
      }
      return results;
    },
    onSuccess: (accs) => {
      // Persist per-account node scope. The admin ALWAYS picks the nodes
      // explicitly (validated before submit), and the scope is written as
      // `restricted` so adding a node later never widens this account.
      const scopeIds = pickedNodeIds;
      const scopesPersisted: Promise<unknown>[] = [];
      if (scopeIds.length > 0) {
        const protoByNode: Record<string, ("ssh" | "xray" | "zivpn")[]> = {};
        for (const nid of scopeIds) protoByNode[nid] = [planeOfKind(kind)];
        for (const a of accs ?? []) {
          if (!a?.id) continue;
          scopesPersisted.push(
            saveScope({
              accountId: a.id,
              nodes: scopeIds.slice(),
              restricted: true,
              protocols: [planeOfKind(kind)],
              protoByNode,
            }, a),
          );
        }
        // NOTE: assigning a user to a node no longer flips the node to
        // "provisioned". Marking it provisioned made every unscoped
        // (existing) account start serving from the new node — an automatic
        // assignment the admin never asked for.
      }

      // Plug-and-play: push new users to every scoped node instantly — but
      // only once the panel has confirmed the scope. Creation and update now
      // share the exact same persist-then-push ordering.
      void (async () => {
        let persisted = await Promise.all(scopesPersisted);
        for (let attempt = 0; attempt < 3 && persisted.some((ok) => !ok); attempt++) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          const protoByNode: Record<string, ("ssh" | "xray" | "zivpn")[]> = {};
          for (const nid of scopeIds) protoByNode[nid] = [planeOfKind(kind)];
          persisted = await Promise.all(
            (accs ?? []).filter((a) => a?.id).map((a) =>
              saveScope({
                accountId: a.id,
                nodes: scopeIds.slice(),
                restricted: true,
                protocols: [planeOfKind(kind)],
                protoByNode,
              }, a),
            ),
          );
        }
        if (persisted.some((ok) => !ok)) {
          qc.invalidateQueries({ queryKey: ["accounts"] });
          toast.warning("Account created, but its node assignment could not be saved yet", {
            toasterId: ACCOUNT_CREATION_SNACKBAR,
            description: "The account is kept. Open it and save its nodes again once the panel connection is back.",
          });
          return;
        }
        if (kind === "xray" || kind === "ssh") {
          const outbound = Object.fromEntries(scopeIds.flatMap((id) => routeChoices[id]?.outbound ? [[id, routeChoices[id].outbound!]] : []));
          const exempt = Object.fromEntries(scopeIds.flatMap((id) => kind === "xray" && routeChoices[id]?.bypassSites ? [[id, true]] : []));
          if (Object.keys(outbound).length || Object.keys(exempt).length) {
            const saved = await saveAccountRouting(accs.filter((account) => account?.id).map((account) => account.id), outbound, exempt);
            if (!saved) {
              toast.warning("Account created. Its routing could not be saved, so delivery stopped.", {
                toasterId: ACCOUNT_CREATION_SNACKBAR,
              });
              return;
            }
          }
        }
        if (kind === "xray" && !f.cdnOnly && xrayConfigIds.length) {
          const { setAccountConfigIds } = await import("@/lib/node-configs-store");
          const available = listNodes().filter((node) => scopeIds.includes(node.id) || scopeIds.includes(node.uuid))
            .flatMap((node) => listNodeConfigs(node.id, node.uuid));
          const okAll = await Promise.all(
            (accs ?? []).filter((a) => a?.id).map((a) =>
              setAccountConfigIds(
                a,
                xrayConfigIds.filter((id) => available.some((c) => c.id === id && c.enabled &&
                  c.protocol === a.protocol && matchesConfigTransport(c, protoTransports[c.protocol]))),
              ),
            ),
          );
          if (okAll.some((ok) => !ok)) toast.warning("Account created, but its config selection could not be saved yet", {
            toasterId: ACCOUNT_CREATION_SNACKBAR,
          });
        }
        {
          const { syncFleetToAgent } = await import("@/lib/fleet-sub-sync");
          void syncFleetToAgent(
            (accs ?? []).filter((a) => a?.id),
            { merge: true },
          );
        }
        const { syncAccountToNodes } = await import("@/lib/nodes-store");
        const { reportAccountPushOutcome } = await import("@/lib/account-push-report");
        for (const a of accs ?? []) {
          if (!a?.id) continue;
          // Prefer the canonical UUID; the legacy `vless-…` id 404s on panels
          // that migrated to account UUIDs.
          syncAccountToNodes(a.id, {
            instant: true,
            accountUuid: String(
              (a as { accountUuid?: string; uuid?: string }).accountUuid ||
                (a as { uuid?: string }).uuid ||
                "",
            ),
            // The panel already says exactly which selected node did not get
            // the account and why. Show it: creation used to report success
            // even when delivery reached only the local node.
            onDone: (results) => reportAccountPushOutcome(a.username ?? "", results),
          });
        }
      })();

      // Optimistic UI for creation.
      // Bug 2: this used to write ONLY ["accounts","all"], but the list query
      // is keyed ["accounts", proto] and the detail page reads ["accounts"].
      // A freshly created account was therefore absent from the cache the
      // detail page consults, so opening it right after creation showed an
      // endless "Loading account…". Seed every accounts cache entry instead.
      if (accs && accs.length) {
        const merge = (prev: Account[] | undefined) => {
          const fresh = accs.filter(Boolean) as Account[];
          const ids = new Set(fresh.map((a) => a.id));
          return [...fresh, ...(prev ?? []).filter((a) => !ids.has(a.id))];
        };
        qc.setQueriesData({ queryKey: ["accounts"] }, (prev: Account[] | undefined) =>
          Array.isArray(prev) || prev === undefined ? merge(prev) : prev,
        );
      }

      qc.invalidateQueries({ queryKey: ["accounts"] });
      onOpenChange(false);
      const warned = (accs ?? []).find((a: any) => a?.warning);
      if (warned) toast.warning("Account created with a warning.", { toasterId: ACCOUNT_CREATION_SNACKBAR, description: warned.warning });
      else toast.success("Your account has been created.", { toasterId: ACCOUNT_CREATION_SNACKBAR, description: accs[0]?.username });
    },
    onError: (e: Error) => toast.error(e.message, { toasterId: ACCOUNT_CREATION_SNACKBAR }),
  });

  const selectedPlanCdnOnly = !!selectedPlan?.cdnOnly;
  // Plan protocol/transport constraints apply unless the admin explicitly
  // overrides the plan inside plan-driven creation.
  const planRestricted = !!selectedPlan && (!planMode || !overridePlan);
  const declaredPlanKinds = (selectedPlan?.protocol ?? "")
    .split(",").map((s) => s.trim().toLowerCase())
    .filter((t): t is CreateKind => ["ssh", "xray", "zivpn", "wireguard", "amneziawg", "mtproto"].includes(t));
  const kindAllowedByPlan = (k: CreateKind) => {
    if (!planRestricted) return true;
    if (selectedPlanCdnOnly) return k === "xray";
    return declaredPlanKinds.length === 0 || declaredPlanKinds.includes(k);
  };
  // Parse plan constraints for xray creation
  const planCombos: Record<string, string[]> = {};
  const planAllowedProtos = new Set<string>();
  (selectedPlan?.allowedCombos ?? []).forEach((c) => {
    const [pr, tr] = c.split(":");
    if (!pr || !tr) return;
    planAllowedProtos.add(pr);
    (planCombos[pr] ??= []).push(tr);
  });
  const hasPinnedCombos = Object.keys(planCombos).length > 0;
  const planAllowedTransportsGlobal = selectedPlan?.allowedTransports ?? [];
  const planAllowedModes = selectedPlan?.allowedXhttpModes ?? [];
  const planMaxPick = selectedPlan?.maxProtocols ?? 0;

  const applyPlan = (planId: string) => {
    const p = plans?.find((x) => x.id === planId);
    if (!p) return setF((prev) => ({ ...prev, planId }));
    // Plans are seeded as defaults. In plan mode the plan owns limits, expiry,
    // protocols and CDN delivery unless the admin explicitly overrides them.
    const planTypes = (p.protocol ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const declaredKinds = planTypes.filter((t): t is CreateKind =>
      ["ssh", "xray", "zivpn", "wireguard", "amneziawg", "mtproto"].includes(t));
    // A plan may pin a single account type (or an xray/CDN-only plan). With
    // several declared types keep the current choice when it is allowed.
    let targetKind: CreateKind | undefined;
    if (p.cdnOnly) targetKind = "xray";
    else if (declaredKinds.length === 1) targetKind = declaredKinds[0];
    else if (declaredKinds.length > 1 && !declaredKinds.includes(kind)) targetKind = declaredKinds[0];
    else if (declaredKinds.length === 0 && f.planId && kind === "ssh") targetKind = "xray";
    const effectiveKind = targetKind ?? kind;
    // A ZIVPN account takes ONLY the expiry date from the plan: the daemon
    // enforces no IP / quota / speed limit, so copying those would be a lie.
    const zivpnOnly = effectiveKind === "zivpn";

    setF((prev) => ({
      ...prev,
      planId,
      cdnOnly: !zivpnOnly && !!p.cdnOnly,
      cdnIds: zivpnOnly ? [] : (p.cdnIds ?? []),
      ipLimit: zivpnOnly ? 0 : p.ipLimit,
      speedUpKbps: zivpnOnly ? 0 : p.speedUpKbps,
      speedDnKbps: zivpnOnly ? 0 : p.speedDnKbps,
      quotaGb: zivpnOnly ? 0 : p.quotaGb,
      expiresAt: isoIn((p.durationDays || 30) * 86400_000),
      showRaw: zivpnOnly ? false : !!p.showRaw,
    }));
    if (targetKind && targetKind !== kind) switchKind(targetKind);
    if (planMode) setOverridePlan(false);

    // Preselect the plan's delivery nodes (resolved to node ids).
    const planNodes = (p.nodeIds ?? [])
      .map((ref) => fleetNodes.find((n) => n.id === ref || n.uuid === ref)?.id)
      .filter((id): id is string => Boolean(id));
    if (planNodes.length) {
      if (effectiveKind === "xray") setXrayNodeIds(planNodes);
      else if (effectiveKind === "ssh") setSshNodeIds(planNodes);
      else if (usesTunnelNodes(effectiveKind)) setWgNodeIds(planNodes);
      else if (effectiveKind === "zivpn") setZivpnNodeIds(planNodes);
    }

    // Seed from pinned combos, else from allowedTransports
    const combos: Record<string, string[]> = {};
    const protos: ("vless" | "vmess" | "trojan")[] = [];
    (p.allowedCombos ?? []).forEach((c) => {
      const [pr, tr] = c.split(":");
      if (!pr || !tr) return;
      if (!combos[pr]) {
        combos[pr] = [];
        protos.push(pr as any);
      }
      combos[pr].push(tr);
    });
    if (protos.length) {
      const cap =
        p.maxProtocols && p.maxProtocols > 0
          ? Math.min(p.maxProtocols, protos.length)
          : protos.length;
      setXrayProtos(protos.slice(0, cap));
      const seed: Record<string, XrayTransport[]> = {};
      for (const [pr, ts] of Object.entries(combos)) seed[pr] = ts as XrayTransport[];
      setProtoTransports((prev) => ({ ...prev, ...seed }));
    } else if ((p.allowedTransports ?? []).length) {
      setProtoTransports((prev) => {
        const next = { ...prev };
        (["vless", "vmess", "trojan"] as const).forEach((pr) => {
          next[pr] = (p.allowedTransports as XrayTransport[]).slice();
        });
        return next;
      });
    }
    if ((p.allowedXhttpModes ?? []).length) {
      setProtoXhttpModes((prev) => {
        const next = { ...prev };
        (["vless", "vmess", "trojan"] as const).forEach((pr) => {
          next[pr] = (p.allowedXhttpModes as string[]).slice();
        });
        return next;
      });
    }
  };

  // Apply a preselected plan once the plan list arrives (Create with plan).
  const initialPlanApplied = useRef(false);
  useEffect(() => {
    if (!open || initialPlanApplied.current || !plans) return;
    if (!initialPlanChoice) {
      initialPlanApplied.current = true;
      return;
    }
    if (!plans.some((p) => p.id === initialPlanChoice)) return;
    initialPlanApplied.current = true;
    applyPlan(initialPlanChoice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, plans, initialPlanChoice]);

  const kindMeta: Record<CreateKind, { label: string; desc: string }> = {
    ssh: { label: "SSH", desc: "Secure tunnel" },
    xray: { label: "Xray", desc: "VLESS · VMess · Trojan" },
    zivpn: { label: "ZiVPN", desc: "UDP" },
    wireguard: { label: "WireGuard", desc: "WireGuard app" },
    amneziawg: { label: "AmneziaWG", desc: "Anti-block" },
    mtproto: { label: "Telegram Proxy", desc: "MTProto · Telegram app" },
  };
  // ---- Wizard ----------------------------------------------------------
  const stepKeys: StepKey[] = ["connection", "details", "delivery"];
  const stepTitles: Record<StepKey, string> = {
    connection: "Protocol",
    details: "Account",
    delivery: "Nodes",
  };
  const [stepIdx, setStepIdx] = useState(0);
  useEffect(() => {
    if (open) setStepIdx(0);
  }, [open]);
  // Opened from the Telegram Proxy page (or a link that names a type):
  // start on that type instead of SSH.
  useEffect(() => {
    if (open && initialKind && initialKind !== kind) switchKind(initialKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKind]);
  useEffect(() => {
    setStepIdx((i) => Math.min(i, stepKeys.length - 1));
  }, [kind]);
  const step = stepKeys[Math.min(stepIdx, stepKeys.length - 1)];
  const isLast = step === "delivery";

  const stepValid = (k: StepKey): Record<string, string> | null => {
    if (k === "details") {
      const u = (f.username ?? "").trim();
      if (!u) return { username: "Username is required." };
      if (usernameError) return { username: usernameError };
      if (askExpiry && !f.expiresAt) return { expiresAt: "Expiry date is required." };
    }
    if (k === "connection" && cdnOnly && !f.cdnIds?.length) return { cdnIds: "Choose at least one CDN endpoint." };
    if (k === "connection" && kind === "xray" && !cdnOnly && (!xrayProtos.length || xrayProtos.some((proto) => !protoTransports[proto]?.length)))
      return { protocols: "Pick at least one Xray protocol (VLESS, VMess or Trojan)." };
    if (k === "delivery" && pickedNodeIds.length === 0)
      return { nodes: "Select at least one node for this user." };
    if (k === "delivery" && cdnOnly && !cdnScope.protocol) return { cdnIds: "Every CDN needs a selected node and a shared protocol." };
    if (k === "connection" && isWgKind(kind) && wgOptionsError(wgOpts)) return { wg: wgOptionsError(wgOpts) };
    return null;
  };
  const goNext = () => {
    const bad = stepValid(step);
    if (bad) {
      setErrors((e) => ({ ...e, ...bad }));
      toast.error(Object.values(bad)[0] ?? "Check the highlighted fields", { toasterId: ACCOUNT_CREATION_SNACKBAR });
      return;
    }
    setStepIdx((i) => Math.min(i + 1, stepKeys.length - 1));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-xl flex-col gap-0 overflow-hidden rounded-xl bg-background p-0">
        <DialogHeader className="shrink-0 border-b border-border px-4 py-4 text-left sm:px-5">
          <div className="flex items-center gap-3 pr-5">
            <DialogTitle className="font-display text-base">
              {planMode ? "Create with plan" : "New account"}
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            {planMode ? "Create an account from a plan" : "New account setup"}
          </DialogDescription>
        </DialogHeader>

        {planMode && (
          <div className="shrink-0 space-y-2 border-b border-border bg-muted/15 px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <Label htmlFor="create-plan-select" className="text-xs">Plan</Label>
                <Select value={f.planId ?? ""} onValueChange={applyPlan}>
                  <SelectTrigger id="create-plan-select">
                    <SelectValue placeholder="Choose a plan" />
                  </SelectTrigger>
                  <SelectContent>
                    {plans?.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {selectedPlan && (
                <label className="flex shrink-0 cursor-pointer items-center gap-2 pb-1.5 text-xs text-muted-foreground">
                  <Switch
                    aria-label="Override plan limits"
                    checked={overridePlan}
                    onCheckedChange={(checked) => {
                      setOverridePlan(checked);
                      // Turning the override off snaps every value back to the
                      // plan so stale manual edits can never leak into the account.
                      if (!checked && f.planId) applyPlan(f.planId);
                    }}
                  />
                  Override plan
                </label>
              )}
            </div>
            {selectedPlan ? (
              <p className="text-xs text-muted-foreground">
                {selectedPlan.name} · {selectedPlan.durationDays || 30}d ·{" "}
                {selectedPlan.quotaGb ? `${selectedPlan.quotaGb} GB` : "unlimited"} ·{" "}
                {selectedPlan.ipLimit ? `${selectedPlan.ipLimit} IP` : "unlimited IPs"}
                {overridePlan
                  ? " — limits and expiry can be edited below."
                  : " — limits, expiry, protocols and delivery follow the plan."}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Pick the plan this account should follow.
              </p>
            )}
          </div>
        )}

        {/* Stepper */}
        <nav aria-label="Account setup steps" className="grid shrink-0 grid-flow-col auto-cols-fr border-b border-border bg-muted/15 px-2 sm:px-5">
          {stepKeys.map((k, i) => {
            const active = i === stepIdx;
            const done = i < stepIdx;
            return (
              <Button
                key={k}
                type="button"
                variant="ghost"
                aria-current={active ? "step" : undefined}
                aria-label={`${i + 1}. ${stepTitles[k]}`}
                disabled={i > stepIdx || create.isPending}
                onClick={() => setStepIdx(i)}
                className={
                  "h-9 min-w-0 flex-row gap-1.5 rounded-none border-b-2 px-1 text-xs " +
                  (active
                    ? "border-primary bg-primary/5 text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground")
                }
              >
                <span
                  className={
                    "grid size-4 shrink-0 place-items-center rounded text-micro mono " +
                    (active
                      ? "bg-primary text-primary-foreground"
                      : done
                        ? "bg-primary/10 text-primary"
                        : "bg-secondary text-muted-foreground")
                  }
                >
                  {done ? <Check className="size-3" /> : i + 1}
                </span>
                <span className="max-w-full truncate">{stepTitles[k]}</span>
              </Button>
            );
          })}
        </nav>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          {step === "connection" && (
            <div role="group" aria-label="Account type" className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {(["ssh", "xray", "zivpn", "wireguard", "amneziawg", "mtproto"] as CreateKind[]).map((k) => {
                const active = kind === k;
                return (
                  <Button
                    key={k}
                    type="button"
                    variant="outline"
                    aria-pressed={active}
                    disabled={!kindAllowedByPlan(k)}
                    onClick={() => switchKind(k)}
                    className={
                      "relative h-auto flex-row items-center justify-start gap-2 whitespace-normal rounded-md px-2 py-2 text-left " +
                      (active
                        ? "border-primary bg-primary/10 ring-1 ring-primary/25"
                        : "border-border/60 bg-background hover:border-border hover:bg-muted/40")
                    }
                  >
                    <span className="grid size-5 shrink-0 place-items-center text-primary">{k === "ssh" ? <Server className="size-4" /> : k === "xray" ? <Shield className="size-4" /> : k === "wireguard" ? <KeyRound className="size-4" /> : k === "amneziawg" ? <ShieldHalf className="size-4" /> : k === "mtproto" ? <Send className="size-4" /> : <Network className="size-4" />}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold leading-tight">{kindMeta[k].label}</div>
                    </div>
                    {active && <CircleCheck className="size-4 shrink-0 text-primary" />}
                  </Button>
                );
              })}
            </div>
          )}

          {step === "connection" && kind === "xray" && (
            <div className="my-4 grid gap-2 sm:grid-cols-2" role="group" aria-label="Connection delivery">
              <Button type="button" variant={f.cdnOnly ? "outline" : "secondary"} aria-pressed={!f.cdnOnly}
                disabled={selectedPlanCdnOnly}
                onClick={() => setF((previous) => ({ ...previous, cdnOnly: false }))}>Direct with optional CDN</Button>
              <Button type="button" variant={f.cdnOnly ? "secondary" : "outline"} aria-pressed={!!f.cdnOnly}
                onClick={() => setF((previous) => ({ ...previous, cdnOnly: true, showRaw: false }))}>CDN only</Button>
            </div>
          )}

          {step === "connection" && cdnOnly && <div className="space-y-2">
            <CdnAccessPicker group="xray" value={f.cdnIds ?? []} cdnOnly forNewAccount
              onChange={cdnIds => {
                const scope = cdnDelivery(cdns, cdnIds, fleetNodes, []);
                setXrayNodeIds(scope.candidates.map(node => node.id));
                setF(previous => ({ ...previous, cdnIds }));
              }} />
            <FieldError message={errors.cdnIds} />
          </div>}

          {step === "details" && (
            <div className="grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="create-account-username">Username</Label>
                <Input
                  id="create-account-username"
                  className={`mono ${errorRing(usernameError || errors.username)}`}
                  placeholder={
                    kind === "ssh"
                      ? "e.g. ali"
                      : kind === "zivpn"
                        ? "e.g. ali-udp"
                        : kind === "wireguard"
                          ? "e.g. ali-wg"
                          : kind === "amneziawg"
                            ? "e.g. ali-awg"
                          : kind === "mtproto"
                            ? "e.g. ali-tg"
                          : "e.g. ali-xray"
                  }
                  value={f.username}
                  onChange={(e) => setF({ ...f, username: sanitizeUsername(e.target.value) })}
                />
                {kind === "ssh" && (f.username ?? "").trim() && (
                  <p className="text-caption text-muted-foreground">
                    Saved as <span className="mono">{sshUsername((f.username ?? "").trim())}</span>
                  </p>
                )}
                {kind === "zivpn" && (f.username ?? "").trim() && (
                  <p className="text-xs text-muted-foreground">
                    Saved as <span className="mono">{zivpnUsername((f.username ?? "").trim())}</span>
                  </p>
                )}
                <FieldError message={usernameError || errors.username} />

              </div>

              {askExpiry && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>Expires</Label>
                  <ExpirySelector compact
                    value={f.expiresAt ?? isoIn(30 * 86400_000)}
                    onChange={(iso) => setF({ ...f, expiresAt: iso })}
                  />
                  <FieldError message={errors.expiresAt} />
                </div>
              )}

              {!planDriven && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>Plan (optional)</Label>
                  <Select value={f.planId ?? ""} onValueChange={applyPlan}>
                    <SelectTrigger>
                      <SelectValue placeholder="Custom" />
                    </SelectTrigger>
                    <SelectContent>
                      {plans?.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {kind === "xray" && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>UUID (V2Ray / Xray)</Label>
                  <div className="flex gap-2">
                    <Input
                      value={manualUuid}
                      className="mono"
                      placeholder="Leave blank to auto-generate"
                      onChange={(e) => setManualUuid(e.target.value.trim())}
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      type="button"
                      onClick={() => setManualUuid(crypto.randomUUID())}
                      title="Generate random UUID"
                    >
                      <RotateCcw className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}

              {(kind === "ssh" || kind === "zivpn") && (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>{kind === "ssh" ? "SSH password" : "ZiVPN UDP password"}</Label>
                  <div className="flex gap-2">
                    <Input
                      className="mono"
                      value={f.password ?? ""}
                      onChange={(e) => setF({ ...f, password: e.target.value })}
                      placeholder="Leave blank to auto-generate"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      type="button"
                      onClick={() => setF({ ...f, password: genPass() })}
                      title="Generate password"
                    >
                      <RotateCcw className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>Telegram ID</Label>
                <Input
                  placeholder="optional"
                  value={f.telegramId ?? ""}
                  onChange={(e) => setF({ ...f, telegramId: e.target.value })}
                />
              </div>

              {askExpiry && kind !== "zivpn" && (
                <div className="space-y-3 border-t border-border pt-4 sm:col-span-2">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>IP limit (0 = ∞)</Label>
                      <NumberField
                        min={0}
                        value={f.ipLimit}
                        onChange={(e) => setF({ ...f, ipLimit: Math.max(0, +e.target.value || 0) })}
                      />
                    </div>
                    {kind !== "mtproto" && (
                      <>
                        <div className="space-y-1.5">
                          <Label>Down (Mbps, 0 = ∞)</Label>
                          <NumberField
                            step="0.1"
                            min="0"
                            value={(f.speedDnKbps ?? 0) / 1000}
                            onChange={(e) => setF({ ...f, speedDnKbps: Math.round(+e.target.value * 1000) })}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Up (Mbps, 0 = ∞)</Label>
                          <NumberField
                            step="0.1"
                            min="0"
                            value={(f.speedUpKbps ?? 0) / 1000}
                            onChange={(e) => setF({ ...f, speedUpKbps: Math.round(+e.target.value * 1000) })}
                          />
                        </div>
                      </>
                    )}
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label>Quota GB (0 = ∞)</Label>
                      <NumberField
                        value={f.quotaGb}
                        onChange={(e) => setF({ ...f, quotaGb: +e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <Label>Daily data limit</Label>
                      <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs">
                        <Switch
                          aria-label="Daily data limit"
                          checked={!!f.dailyQuotaEnabled}
                          onCheckedChange={(checked) => setF({ ...f, dailyQuotaEnabled: checked })}
                        />
                        {f.dailyQuotaEnabled ? "Enabled" : "Disabled"}
                      </label>
                    </div>
                    <div className="flex items-center gap-2">
                      <NumberField
                        min={0}
                        placeholder="e.g. 5"
                        className="min-w-0 flex-1"
                        value={f.dailyQuotaGb ?? 0}
                        disabled={!f.dailyQuotaEnabled}
                        onChange={(e) => setF({ ...f, dailyQuotaGb: +e.target.value })}
                      />
                      <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                        GB&nbsp;/&nbsp;day
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {kind === "xray" && (
                <div className="flex items-center justify-between gap-2 border-t border-border pt-4 sm:col-span-2">
                  <Label>Show connection links</Label>
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs">
                    <Switch
                      aria-label="Show connection links"
                      checked={!!f.showRaw}
                      onCheckedChange={(checked) => setF({ ...f, showRaw: checked })}
                    />
                    {f.showRaw ? "Visible" : "Hidden"}
                  </label>
                </div>
              )}
            </div>
          )}

          {step === "connection" && kind === "xray" && !cdnOnly && (
            <div className="space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>Protocols</Label>
                  <span className="text-caption text-muted-foreground">
                    {xrayProtos.length
                      ? `${xrayProtos.length} selected`
                      : "Select at least one protocol"}
                  </span>
                </div>
                <XrayProtocolPicker
                  value={xrayProtos}
                  onChange={setXrayProtos}
                  allowed={
                    planRestricted && hasPinnedCombos
                      ? (Array.from(planAllowedProtos) as ("vless" | "vmess" | "trojan")[])
                      : undefined
                  }
                  maxPick={planRestricted ? planMaxPick || undefined : undefined}
                  locked={planRestricted && hasPinnedCombos && planMaxPick === 0}
                />
                <FieldError message={errors.protocols} />
              </div>

              {xrayProtos.length > 0 && (
                <div className="space-y-3 border-t border-border pt-5">
                  <Label>Transport per protocol</Label>
                  <Tabs
                    value={
                      xrayProtos.includes(activeXrayTab as any) ? activeXrayTab : xrayProtos[0]
                    }
                    onValueChange={setActiveXrayTab}
                    className="w-full"
                  >
                    <TabsList
                      className="grid w-full"
                      style={{
                        gridTemplateColumns: `repeat(${xrayProtos.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {xrayProtos.map((proto) => (
                        <TabsTrigger
                          key={proto}
                          value={proto}
                          className="mono text-caption"
                        >
                          {proto}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    {xrayProtos.map((proto) => (
                      <TabsContent key={proto} value={proto} className="mt-3">
                        <TransportPicker
                          transports={protoTransports[proto] ?? []}
                          xhttpModes={protoXhttpModes[proto] ?? []}
                          onTransports={(t) => setProtoTransports((p) => ({ ...p, [proto]: t }))}
                          onModes={(m) => setProtoXhttpModes((p) => ({ ...p, [proto]: m }))}
                          allowed={
                            !planRestricted
                              ? undefined
                              : hasPinnedCombos
                                ? planCombos[proto]
                                : planAllowedTransportsGlobal.length
                                  ? planAllowedTransportsGlobal
                                  : undefined
                          }
                          allowedModes={
                            planRestricted && planAllowedModes.length ? planAllowedModes : undefined
                          }
                          locked={planRestricted && hasPinnedCombos && planMaxPick === 0}
                          protocol={proto}
                        />
                      </TabsContent>
                    ))}
                  </Tabs>
                </div>
              )}
            </div>
          )}

          {step === "connection" && kind === "xray" && !f.cdnOnly && (
            <div className="mt-3 space-y-3">
              <SectionRule label="Custom profiles and flow" />
              <NodeConfigPicker
                nodeIds={listNodes().filter((node) => node.status !== "disabled" && node.protocols.includes("xray")).map((node) => node.id)}
                protocols={xrayProtos}
                transports={protoTransports}
                value={xrayConfigIds}
                onChange={setXrayConfigIds}
              />
              {xrayProtos.includes("vless") && TP.showFlow({ transports: protoTransports.vless ?? [], modes: [] }, "vless") && (
                <FlowPicker value={vlessFlow} onChange={setVlessFlow} />
              )}
            </div>
          )}
          {/* Step — WireGuard / AmneziaWG connection settings */}
          {step === "connection" && isWgKind(kind) && (
            <div className="mt-3 space-y-3">
              <SectionRule label="Client options" />
              <WgClientOptionsFields
                kind={kind === "amneziawg" ? "awg" : "wg"}
                idPrefix="create-wg"
                value={wgOpts}
                onChange={setWgOpts}
                defaults={wgDefaults}
              />
              <FieldError message={wgOptionsError(wgOpts) || errors.wg} />
              <p className="text-xs text-muted-foreground">
                Server port: UDP {kind === "amneziawg" ? (wgDefaults?.awgPort ?? 51821) : (wgDefaults?.wgPort ?? 51820)} —
                change it in Settings → WireGuard.
              </p>
            </div>
          )}

          {/* Step — delivery */}
          {step === "delivery" && (
            <div className="grid gap-3">
                {kind === "ssh" && (
                  <MultiNodePicker kind="ssh" value={sshNodeIds} onChange={setSshNodeIds} />
                )}
                {kind === "zivpn" && (
                  <MultiNodePicker kind="zivpn" value={zivpnNodeIds} onChange={setZivpnNodeIds} />
                )}
                {kind === "xray" && (
                  cdnOnly && cdnScope.candidates.length === 1
                    ? <p className="rounded-lg border bg-card px-3 py-2 text-sm">Assigned to <strong>{cdnScope.candidates[0].tag || cdnScope.candidates[0].id}</strong></p>
                    : <MultiNodePicker kind="xray" value={xrayNodeIds} onChange={setXrayNodeIds}
                        eligibleIds={cdnOnly ? cdnScope.candidates.map(n => n.id) : undefined} />
                )}
                {usesTunnelNodes(kind) && <MultiNodePicker kind="xray" value={wgNodeIds} onChange={setWgNodeIds} />}
                <FieldError message={errors.nodes || errors.cdnIds} />
                {pickedNodeIds.length > 0 && unavailableConfigIds.length > 0 && (
                  <div className="rounded-lg border border-destructive/40 p-3 text-sm" role="alert">
                    <p>{unavailableConfigIds.length} chosen {unavailableConfigIds.length === 1 ? "profile is" : "profiles are"} unavailable on these nodes.</p>
                    <Button type="button" size="sm" variant="link" className="px-0" onClick={() =>
                      setXrayConfigIds((ids) => ids.filter((id) => !unavailableConfigIds.includes(id)))}>
                      Remove unavailable profiles
                    </Button>
                  </div>
                )}
                {(kind === "xray" || kind === "ssh") && pickedNodeIds.length > 0 && (
                  <div className="space-y-3">
                    <SectionRule label="Routing overrides" hint="Optional" />
                    {pickedNodeIds.map((nodeId) => {
                      const chosen = routeChoices[nodeId] ?? {};
                      const available = routingOutbounds.filter((outbound) => {
                        const owner = String(outbound.config?.nodeId ?? "");
                        return outbound.status === "active" && (!owner || owner === nodeId) &&
                          (kind === "xray" || String(outbound.kind).toLowerCase() === "warp");
                      });
                      return <div key={nodeId} className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                        <Label className="space-y-2"><span>{listNodes().find((node) => node.id === nodeId)?.tag || nodeId}</span>
                          <Select value={chosen.outbound || "inherit"} onValueChange={(value) =>
                            setRouteChoices((current) => ({ ...current, [nodeId]: { ...chosen, outbound: value === "inherit" ? "" : value } }))}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="inherit">Follow node routing</SelectItem>
                              {kind === "xray" && <SelectItem value={DIRECT_NODE_OUTBOUND}>Direct connection</SelectItem>}
                              {available.map((outbound) => <SelectItem value={outbound.id} key={outbound.id}>{outbound.name}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </Label>
                        {kind === "xray" && <Label className="flex items-center justify-between gap-3">
                          <span>Skip the panel site blocklist</span>
                          <Switch checked={chosen.bypassSites === true} onCheckedChange={(bypassSites) =>
                            setRouteChoices((current) => ({ ...current, [nodeId]: { ...chosen, bypassSites } }))} />
                        </Label>}
                      </div>;
                    })}
                    {kind === "xray" && <p className="text-xs text-muted-foreground">GeoIP and GeoSite rule files still apply to every account.</p>}
                  </div>
                )}

                {!cdnOnly && kind !== "zivpn" && !usesTunnelNodes(kind) && (
                  <div className="space-y-3">
                    <SectionRule label="Optional CDN endpoints" hint={f.cdnIds?.length ? `${f.cdnIds.length} selected` : undefined} />
                    <CdnAccessPicker
                      group={kind === "ssh" ? "ssh" : "xray"}
                      xrayProtos={kind === "xray" ? xrayProtos : undefined}
                      value={f.cdnIds ?? []}
                      cdnOnly={false}
                      onChange={(ids) =>
                        setF((previous) => ({ ...previous, cdnIds: ids }))
                      }
                    />
                  </div>
                )}

            </div>
          )}

        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center gap-2 border-t border-border px-4 py-3 sm:px-5 sm:justify-between">
          {isLast && <span className="min-w-0 truncate text-xs text-muted-foreground">
            {f.username} · {pickedNodeIds.length} {pickedNodeIds.length === 1 ? "node" : "nodes"}
          </span>}
          <div className="ml-auto flex gap-2">
            {stepIdx > 0 && (
              <Button variant="outline" disabled={create.isPending} onClick={() => setStepIdx((i) => Math.max(0, i - 1))}>
                <ChevronLeft className="mr-1 h-4 w-4" /> Back
              </Button>
            )}
            {isLast ? (
              <Button
                onClick={() => {
                  if (validate() && !create.isPending) create.mutate();
                }}
                disabled={create.isPending}
              >
                {create.isPending ? "Creating…" : "Create account"}
              </Button>
            ) : (
              <Button onClick={goNext}>
                Next <ChevronRight className="ml-1 h-4 w-4" />
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type StepKey = "details" | "connection" | "delivery";

function genUser(prefix = "trial") {
  const s = crypto.randomUUID().slice(0, 8);
  return `${prefix}-${s}`;
}
function genPass(len = 10) {
  const alpha = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, value => alpha[value % alpha.length]).join("");
}

function TrialDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
}) {
  const [hours, setHours] = useState<number>(1);
  const [protocol, setProtocol] = useState<Protocol>("ssh");
  const [username, setUsername] = useState(() => genUser());
  const [password, setPassword] = useState(() => genPass());
  const [ipLimit, setIpLimit] = useState(1);
  // Trials are accounts too: no node assignment, no account. The admin picks
  // the nodes here exactly like the full creation dialog.
  const [nodeIds, setNodeIds] = useState<string[]>([]);
  const kind: "ssh" | "xray" | "zivpn" =
    protocol === "ssh" ? "ssh" : protocol === "zivpn" ? "zivpn" : "xray";
  useEffect(() => {
    setNodeIds([]);
  }, [protocol, open]);
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: async () => {
      if (nodeIds.length === 0) throw new Error("Select at least one node for this trial");
      // ZiVPN authenticates by password only, so the generated password must
      // travel with the trial (the panel auto-generates only when absent) and
      // the Xray-plane limits stay zeroed like the regular create flow.
      return api.accounts.create({
        protocol,
        username: storedUsername(kind, username),
        password: protocol === "ssh" || protocol === "zivpn" ? password : undefined,
        ipLimit: kind === "zivpn" ? 0 : ipLimit,
        speedUpKbps: 0,
        speedDnKbps: 0,
        quotaGb: 0,
        dailyQuotaGb: 0,
        dailyQuotaEnabled: kind === "zivpn" ? false : undefined,
        trial: true,
        assignedNodeIds: nodeIds,
        expiresAt: new Date(Date.now() + Math.max(1, hours) * 3600_000).toISOString(),
      });
    },
    onSuccess: (acc) => {
      const scopeIds = nodeIds.slice();
      void (async () => {
        if (!acc?.id) return;
        const protoByNode: Record<string, ("ssh" | "xray" | "zivpn")[]> = {};
        for (const nid of scopeIds) protoByNode[nid] = [kind];
        const ok = await saveScope({
          accountId: acc.id,
          nodes: scopeIds,
          restricted: true,
          protocols: [kind],
          protoByNode,
        }, acc);
        if (!ok) {
          qc.invalidateQueries({ queryKey: ["accounts"] });
          toast.warning("Trial created, but its node assignment could not be saved yet", {
            description: "The trial is kept. Open it and save its nodes again.",
          });
          return;
        }
        const { syncAccountToNodes } = await import("@/lib/nodes-store");
        const { reportAccountPushOutcome } = await import("@/lib/account-push-report");
        syncAccountToNodes(acc.id, {
          instant: true,
          accountUuid: String(
            (acc as { accountUuid?: string; uuid?: string }).accountUuid ||
              (acc as { uuid?: string }).uuid ||
              "",
          ),
          onDone: (results) => reportAccountPushOutcome(acc.username || username, results),
        });
      })();
      qc.invalidateQueries({ queryKey: ["accounts"] });
      const login = acc?.loginUsername || acc?.username || storedUsername(kind, username);
      const secret = acc?.password || acc?.uuid || (protocol === "ssh" || protocol === "zivpn" ? password : "");
      const creds = secret ? `${login} / ${secret}` : login;
      if (acc?.warning) toast.warning(`Trial saved as pending: ${acc.warning}`, { description: `Credentials: ${creds}` });
      else toast.success(`Trial created (${hours}h) — ${creds}`, { important: true });
      onOpenChange(false);
      setUsername(genUser());
      setPassword(genPass());
      setNodeIds([]);
    },
    onError: (e: Error) => toast.error(e.message),
  });


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-info" /> New trial user
          </DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>Protocol</Label>
            <Select value={protocol} onValueChange={(v) => setProtocol(v as Protocol)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["ssh", "vmess", "vless", "trojan", "zivpn"] as Protocol[]).map((p) => (
                  <SelectItem key={p} value={p}>
                    {PROTOCOL_LABELS[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Duration</Label>
            <div className="flex items-center gap-1">
              <NumberField
                min={1}
                value={hours}
                onChange={(e) => setHours(Math.max(1, +e.target.value || 1))}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => setHours(1)}>
                1h
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setHours(3)}>
                3h
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setHours(24)}>
                24h
              </Button>
            </div>
          </div>
          <div className="col-span-2 space-y-1.5">
            <Label>Username (auto)</Label>
            <div className="flex items-center gap-1">
              <Input
                value={storedUsername(kind, username)}
                readOnly
                className="font-mono"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setUsername(genUser())}
              >
                Regen
              </Button>
            </div>
          </div>
          {protocol === "ssh" && (
            <div className="col-span-2 space-y-1.5">
              <Label>Password (auto — shown to admin)</Label>
              <div className="flex items-center gap-1">
                <Input
                  value={password}
                  readOnly
                  className="font-mono"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPassword(genPass())}
                >
                  Regen
                </Button>
                <CopyButton
                  type="button"
                  size="sm"
                  variant="outline"
                  iconOnly
                  text={() => `${storedUsername(kind, username)} / ${password}`}
                />
              </div>
            </div>
          )}
          <div className="col-span-2 space-y-1.5">
            <Label>IP limit</Label>
            <NumberField
              min={1}
              value={ipLimit}
              onChange={(e) => setIpLimit(+e.target.value || 1)}
            />
          </div>
          <div className="col-span-2">
            <MultiNodePicker kind={kind} value={nodeIds} onChange={setNodeIds} />
            {nodeIds.length === 0 && (
              <p className="mt-1 text-caption text-destructive">
                Select at least one node.
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => create.mutate()}
            disabled={!username || nodeIds.length === 0 || create.isPending}
          >
            {create.isPending ? "Creating…" : `Create trial (${hours}h)`}
          </Button>
        </DialogFooter>

      </DialogContent>
    </Dialog>
  );
}

function EditDialog({
  id,
  onOpenChange,
}: {
  id: string | null;
  onOpenChange: (b: boolean) => void;
}) {
  const qc = useQueryClient();
  const { data: detail } = useQuery({
    queryKey: ["account-detail", id],
    queryFn: () => api.accounts.detail(id!),
    enabled: !!id,
  });
  const [f, setF] = useState<Partial<Account>>({});
  const acc = detail?.account;
  // sync when a new account is loaded
  useEffect(() => {
    if (acc) setF(acc);
  }, [acc?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [justSaved, setJustSaved] = useState(false);
  const { data: allAccounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    enabled: !!id,
    staleTime: 30_000,
  });
  // Renaming only changes the protocol login label — the Account UUID (and
  // therefore traffic, logs, invoices, subscriptions and node sync) is
  // untouched. The new name must still be free within the SAME plane.
  const renameError = (() => {
    const u = (f.username ?? "").trim();
    if (!acc || !u || u === acc.username) return "";
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/.test(u))
      return "1-32 chars: letters, numbers, dot, dash, underscore.";
    const plane = accountPlane(String(acc.protocol));
    const stored = storedUsername(plane, u);
    if (stored === acc.username) return "";
    const taken = usernameTakenBy(allAccounts, stored, plane, acc.uuid);
    if (taken)
      return `Already used by another ${protoLabel(taken.protocol)} account — pick a name that is free within ${protoLabel(taken.protocol)}.`;
    return "";
  })();
  const protoNow = String(acc?.protocol ?? "");
  const xrayNow = ["vless", "vmess", "trojan", "xray"].includes(protoNow);
  const cdnOnlyNow = xrayNow && !!(f.cdnOnly ?? acc?.cdnOnly);
  const save = useMutation({
    mutationFn: () => {
      if (renameError) throw new Error(renameError);
      const username = (f.username ?? "").trim();
      const next = username
        ? storedUsername(accountPlane(String(acc?.protocol ?? "")), username)
        : acc?.username;
      const proto = protoNow;
      const st = { transports: (f.transports ?? acc?.transports ?? []) as string[], modes: TP.parseModes((f as any).xhttpMode ?? (acc as any)?.xhttpMode) };
      return api.accounts.update(id!, {
        ...f,
        username: next,
        cdnOnly: cdnOnlyNow,
        ...(proto === "vless" ? { flow: TP.flowToSend(st, proto, String(f.flow ?? (acc as any)?.flow ?? "")) } : {}),
      });
    },

    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["account-detail", id] });
      if (id)
        void (async () => {
          const [{ syncAccountToNodes }, { reportAccountPushOutcome }] = await Promise.all([
            import("@/lib/nodes-store"),
            import("@/lib/account-push-report"),
          ]);
          syncAccountToNodes(id, {
            accountUuid: acc?.accountUuid,
            uuid: acc?.uuid,
            onDone: (results) => reportAccountPushOutcome(acc?.username ?? "", results),
          });
        })();
      setJustSaved(true);
      setTimeout(() => {
        setJustSaved(false);
        onOpenChange(false);
      }, 900);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={!!id} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="h-4 w-4 text-primary" /> Edit account{" "}
            {acc ? <ProtocolBadge protocol={acc.protocol} size="sm" /> : null}
          </DialogTitle>
        </DialogHeader>
        {!acc ? (
          <div className="py-8 text-center text-sm text-muted-foreground">Loading…</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Username</Label>
                <Input
                  value={f.username ?? ""}
                  className="mono"
                  onChange={(e) => setF({ ...f, username: sanitizeUsername(e.target.value) })}
                />
                {renameError ? (
                  <p className="text-xs text-destructive">{renameError}</p>
                ) : (
                  <p className="text-micro text-muted-foreground">
                    Login name only — UUID, traffic and history stay with the account.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select
                  value={f.status}
                  onValueChange={(v) => setF({ ...f, status: v as Account["status"] })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(
                      [
                        "active",
                        "locked",
                        "trial",
                        "expired",
                        "pending",
                        "suspended",
                      ] as Account["status"][]
                    ).map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {acc.protocol === "ssh" && (
                <div className="col-span-2 space-y-1.5">
                  <Label>Password</Label>
                  <Input
                    value={f.password ?? ""}
                    onChange={(e) => setF({ ...f, password: e.target.value })}
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label>Telegram ID</Label>
                <Input
                  value={f.telegramId ?? ""}
                  onChange={(e) => setF({ ...f, telegramId: e.target.value })}
                />
              </div>
              <div className="col-span-2 space-y-1.5">
                <Label>Expires</Label>
                <ExpirySelector
                  value={f.expiresAt ?? isoIn(30 * 86400_000)}
                  onChange={(iso) => setF({ ...f, expiresAt: iso })}
                />
              </div>
              {(acc.protocol === "vmess" ||
                acc.protocol === "vless" ||
                acc.protocol === "trojan") && (
                <div className="col-span-2 space-y-3">
                  <div className="space-y-1.5">
                    <Label>UUID (V2Ray / Xray)</Label>
                    <div className="flex gap-2">
                      <Input
                        value={f.uuid || ""}
                        className="mono"
                        placeholder="UUID"
                        onChange={(e) => setF({ ...f, uuid: e.target.value.trim() })}
                      />
                      <Button
                        variant="outline"
                        size="icon"
                        onClick={() => setF({ ...f, uuid: crypto.randomUUID() })}
                        title="Generate random UUID"
                      >
                        <RotateCcw className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <TransportPicker
                    transports={(f.transports ?? []) as XrayTransport[]}
                    xhttpModes={TP.parseModes(f.xhttpMode)}
                    protocol={acc.protocol}
                    onTransports={(t) => setF((cur: any) => ({ ...cur, transports: t }))}
                    onModes={(m) => setF((cur: any) => ({ ...cur, xhttpMode: TP.serializeModes(m) }))}
                  />
                  {TP.showFlow({ transports: f.transports ?? [], modes: [] }, acc.protocol) && (
                    <div className="mt-3">
                      <FlowPicker value={f.flow ?? ""} onChange={(v) => setF({ ...f, flow: v })} />
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-1.5">
                <Label>IP limit (0 = ∞)</Label>
                <NumberField
                  value={f.ipLimit ?? 0}
                  onChange={(e) => setF({ ...f, ipLimit: +e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Quota GB (0 = ∞)</Label>
                <NumberField
                  value={f.quotaGb ?? 0}
                  onChange={(e) => setF({ ...f, quotaGb: +e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Down (Mbps, 0 = ∞)</Label>
                <NumberField
                  step="0.1"
                  min="0"
                  value={(f.speedDnKbps ?? 0) / 1000}
                  onChange={(e) => setF({ ...f, speedDnKbps: Math.round(+e.target.value * 1000) })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Up (Mbps, 0 = ∞)</Label>
                <NumberField
                  step="0.1"
                  min="0"
                  value={(f.speedUpKbps ?? 0) / 1000}
                  onChange={(e) => setF({ ...f, speedUpKbps: Math.round(+e.target.value * 1000) })}
                />
              </div>
              <div className="col-span-2 rounded-md border p-3 space-y-2 bg-muted/30">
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
                    className="min-w-0 flex-1"
                    value={f.dailyQuotaGb ?? 0}
                    disabled={!f.dailyQuotaEnabled}
                    onChange={(e) => setF({ ...f, dailyQuotaGb: +e.target.value })}
                  />
                  <span className="text-xs text-muted-foreground shrink-0 whitespace-nowrap">
                    GB&nbsp;/&nbsp;day
                  </span>
                </div>
              </div>
              {(acc.protocol === "ssh" || xrayNow) && (
                <CdnAccessPicker
                  group={acc.protocol === "ssh" ? "ssh" : "xray"}
                  xrayProtos={acc.protocol === "ssh" ? undefined : ([acc.protocol] as any)}
                  value={f.cdnIds ?? []}
                  cdnOnly={cdnOnlyNow}
                  onChange={(ids) =>
                    setF((previous) => ({ ...previous, cdnIds: ids }))
                  }
                  onCdnOnly={xrayNow ? (v) => setF((previous) => ({ ...previous, cdnOnly: v })) : undefined}
                />
              )}
              {!cdnOnlyNow && ["vless", "vmess", "trojan", "xray"].includes(acc.protocol) && (
                <CfPortPicker
                  tlsPort={(f.cfTlsPort ?? 0) as number}
                  ntlsPort={(f.cfNtlsPort ?? 0) as number}

                  onTlsPort={(p) => setF({ ...f, cfTlsPort: p })}
                  onNtlsPort={(p) => setF({ ...f, cfNtlsPort: p })}
                />
              )}
              {acc.protocol !== "ssh" && acc.protocol !== "zivpn" && (
                <div className="flex items-center justify-between rounded-xl border border-border/60 p-4 bg-muted/20">
                  <div className="min-w-0">
                    <Label className="text-sm">Show raw connection strings</Label>
                    <p className="text-xs text-muted-foreground">
                      Let this user view & copy individual configs from their subscription URL in a
                      browser.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-xs shrink-0">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={!!f.showRaw}
                      onChange={(e) => setF({ ...f, showRaw: e.target.checked })}
                    />
                    {f.showRaw ? "Visible" : "Hidden"}
                  </label>
                </div>
              )}
            </div>
            <DialogFooter className="mt-2">
              <Button variant="outline" asChild>
                <Link to="/accounts/$id" params={{ id: acc.accountUuid || acc.uuid || acc.id }}>
                  Open full page
                </Link>
              </Button>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => save.mutate()}
                disabled={save.isPending || justSaved || !!renameError}
                className={
                  justSaved
                    ? "bg-success hover:bg-success text-success-foreground transition-all"
                    : "transition-all"
                }
              >
                {justSaved ? "✓ Saved!" : save.isPending ? "Saving…" : "Save changes"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
