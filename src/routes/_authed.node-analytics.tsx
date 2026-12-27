import { ErrorState } from "@/components/error-state";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Coins, TrendingUp, Users, HardDrive, Activity } from "lucide-react";
import { ExportMenu } from "@/components/export-menu";
import { NicUsageSection } from "@/components/nic-usage-section";
import { useNodeUserTotals, nodeTotalBytes } from "@/lib/node-user-usage-store";
import { api, type Invoice, type InvoiceFunding, type Account } from "@/lib/api";
import { useNodes, flagFor, countryName, type NodeRow } from "@/lib/nodes-store";
import { getScope, onScopesChanged } from "@/lib/account-node-scope-store";
import { earningsAssignment, EMPTY_INVOICE_FUNDING, invoiceFunding, invoiceNodeResolver, addInvoiceFunding } from "@/lib/node-earnings";
import { regionForNode, listRegions } from "@/lib/regions-store";
import { monthlyCostForNode, listProviders } from "@/lib/infra-providers-store";
import { cn } from "@/lib/utils";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";

export const Route = createFileRoute("/_authed/node-analytics")({
  head: () => ({
    meta: [
{ title: "Node earnings — ReignovaX VPN" },
{ name: "description", content: "Per-node revenue attribution, active users, and bandwidth statistics with monthly/yearly/all-time drilldowns." },
{ property: "og:title", content: "Node earnings — ReignovaX VPN" },
{ property: "og:description", content: "Per-node revenue attribution, active users, and bandwidth statistics with monthly/yearly/all-time drilldowns." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
],
  }),
  component: NodeAnalyticsPage,
});

type Period = "month" | "year" | "all";
type StatSpan = "day" | "week" | "month" | "year" | "all";
type SortBy = "earnings" | "bandwidth" | "plans";

function realEarnings(funding: InvoiceFunding): number {
  return funding.cashCents + funding.paidTopupCents;
}

function FundingBreakdown({ funding }: { funding: InvoiceFunding }) {
  const items = [
    ["Direct payment", funding.cashCents],
    ["Paid top-up", funding.paidTopupCents],
    ["Gifted top-up", funding.giftedTopupCents],
    ["Prepaid credits", funding.prepaidCents],
    ["Points", funding.pointsCents],
    ["Unclassified", funding.unclassifiedCents],
  ] as const;
  return <dl className="grid gap-2 sm:grid-cols-3">
    {items.map(([label, amount]) => <div key={label} className="flex items-center justify-between gap-2 rounded-md bg-muted/25 px-2.5 py-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mono shrink-0 text-xs">{fmtUsd(amount)}{label === "Points" && funding.pointsUsed > 0 ? ` · ${funding.pointsUsed.toLocaleString()} pts` : ""}</dd>
    </div>)}
  </dl>;
}

function monthKey(iso: string): string { return iso.slice(0, 7); }
function yearKey(iso: string): string { return iso.slice(0, 4); }

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${u[i]}`;
}

function spanCutoff(span: StatSpan): number {
  const now = Date.now();
  const d = 86400_000;
  switch (span) {
    case "day":   return now - d;
    case "week":  return now - 7 * d;
    case "month": return now - 30 * d;
    case "year":  return now - 365 * d;
    default:      return 0;
  }
}

function NodeAnalyticsPage() {
  const invoicesQ = useQuery({ queryKey: ["invoices"],  queryFn: () => api.invoices.list(), placeholderData: (prev) => prev });
  const invoices = useMemo(() => invoicesQ.data?.filter((invoice) => !invoice.walletCreditOnly) ?? [], [invoicesQ.data]);
  const accountsQ = useQuery({ queryKey: ["accounts"],  queryFn: () => api.accounts.list(), placeholderData: (prev) => prev });
  const nodes = useNodes();
  const [scopeRevision, setScopeRevision] = useState(0);
  useEffect(() => onScopesChanged(() => setScopeRevision((v) => v + 1)), []);
  const regions = useMemo(() => listRegions(), []);

  const errors = [invoicesQ, accountsQ].filter((query) => query.isError && query.data === undefined);
  if (errors.length) {
    return (
      <PageBody>
        <PageHeader title="Node earnings and usage" />
        <ErrorState
          title="Analytics unavailable"
          message="The panel could not load the account or billing data."
          onRetry={() => { for (const query of errors) void query.refetch(); }}
        />
      </PageBody>
    );
  }

  return (
    <PageBody>
      <PageHeader
        title="Node earnings and usage"
        description="Plan sales by delivery node, with paid and gifted funding shown separately."
      />


      {(invoicesQ.data?.length ?? 0) >= 500 && (
        <p className="text-sm text-muted-foreground">Totals use the latest 500 approved invoices.</p>
      )}
      <Tabs defaultValue="earnings" className="space-y-4">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="earnings"><Coins className="mr-1.5 h-3.5 w-3.5" /> Earnings</TabsTrigger>
          <TabsTrigger value="shared"><Users className="mr-1.5 h-3.5 w-3.5" /> Shared-node customers</TabsTrigger>
          <TabsTrigger value="stats"><TrendingUp className="mr-1.5 h-3.5 w-3.5" /> Statistics</TabsTrigger>
          <TabsTrigger value="nic"><Activity className="mr-1.5 h-3.5 w-3.5" /> NIC usage</TabsTrigger>
        </TabsList>

        <TabsContent value="earnings">
          <EarningsTab key={`earnings-${scopeRevision}`} invoices={invoices} accounts={accountsQ.data ?? []} nodes={nodes} loading={invoicesQ.isLoading} />
        </TabsContent>

        <TabsContent value="shared"><SharedCustomersTab key={`shared-${scopeRevision}`} accounts={accountsQ.data ?? []} invoices={invoices} nodes={nodes} /></TabsContent>

        <TabsContent value="stats">
          <StatsTab key={`stats-${scopeRevision}`}
            accounts={accountsQ.data ?? []}
            invoices={invoices}
            nodes={nodes}
            regionCount={regions.length}
            loading={accountsQ.isLoading}
          />
        </TabsContent>

        <TabsContent value="nic">
          <NicUsageSection nodes={nodes} />
        </TabsContent>
      </Tabs>
    </PageBody>
  );
}

// ---------- Earnings ---------------------------------------------------------

function SharedCustomersTab({ accounts, invoices, nodes }: { accounts: Account[]; invoices: Invoice[]; nodes: NodeRow[] }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const rows = useMemo(() => {
    const resolve = invoiceNodeResolver(accounts, nodes, getScope);
    const grouped = new Map<string, { username: string; nodeIds: Set<string>; funding: InvoiceFunding; orders: number }>();
    for (const invoice of invoices) {
      if (monthKey(invoice.issuedAt) !== month) continue;
      const assignment = resolve(invoice);
      if (assignment.kind !== "shared") continue;
      const key = invoice.telegramId || invoice.id;
      const row = grouped.get(key) ?? {
        username: invoice.username || key, nodeIds: new Set<string>(), funding: EMPTY_INVOICE_FUNDING, orders: 0,
      };
      assignment.nodeIds.forEach((id) => row.nodeIds.add(id));
      row.orders += 1;
      row.funding = addInvoiceFunding(row.funding, invoiceFunding(invoice));
      grouped.set(key, row);
    }
    return [...grouped.entries()].sort(([, a], [, b]) => realEarnings(b.funding) - realEarnings(a.funding));
  }, [accounts, invoices, nodes, month]);
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
      <div><h2 className="font-display text-lg">Shared-node customers</h2><Badge variant="outline" className="mt-2">{rows.length} customers</Badge></div>
      <div className="space-y-1"><label className="text-xs text-muted-foreground" htmlFor="shared-month">Month</label><Input id="shared-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
    </div>
    <Card className="overflow-hidden p-0">
      <CardHeaderRow title="Shared earnings" meta={<span className="font-display text-success">{fmtUsd(rows.reduce((sum, [, row]) => sum + realEarnings(row.funding), 0))}</span>} />
      <div className="divide-y divide-border">{rows.map(([key, row]) => <div key={key} className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0"><div className="text-sm font-medium">{row.username} · {row.orders} purchases</div>
            <div className="mt-1 flex flex-wrap gap-1">{[...row.nodeIds].map((id) => <Badge key={id} variant="outline">{nodes.find((node) => node.id === id)?.tag || id}</Badge>)}</div>
          </div>
          <span className="font-display text-lg text-success">{fmtUsd(realEarnings(row.funding))}</span>
        </div>
        <FundingBreakdown funding={row.funding} />
      </div>)}</div>
      {!rows.length && <EmptyState inset title="No shared-node purchases this month" />}
    </Card>
  </div>;
}

function EarningsTab({ invoices, accounts, nodes, loading }: { invoices: Invoice[]; accounts: Account[]; nodes: NodeRow[]; loading: boolean }) {
  const [period, setPeriod] = useState<Period>("month");
  const [month, setMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [year, setYear]   = useState<string>(() => new Date().toISOString().slice(0, 4));
  const [planFilter, setPlanFilter] = useState<string>("");

  const availableMonths = useMemo(() => {
    const s = new Set<string>();
    invoices.forEach((i) => s.add(monthKey(i.issuedAt)));
    return Array.from(s).sort().reverse();
  }, [invoices]);
  const availableYears = useMemo(() => {
    const s = new Set<string>();
    invoices.forEach((i) => s.add(yearKey(i.issuedAt)));
    return Array.from(s).sort().reverse();
  }, [invoices]);
  const availablePlans = useMemo(() => {
    const s = new Set<string>();
    invoices.forEach((i) => { if (i.planName) s.add(i.planName); });
    return Array.from(s).sort();
  }, [invoices]);

  const filtered = useMemo(() => invoices.filter((i) => {
    if (planFilter && i.planName !== planFilter) return false;
    if (period === "month" && monthKey(i.issuedAt) !== month) return false;
    if (period === "year"  && yearKey(i.issuedAt)  !== year)  return false;
    return true;
  }), [invoices, planFilter, period, month, year]);

  const resolveNode = useMemo(() => invoiceNodeResolver(accounts, nodes, getScope), [accounts, nodes]);

  const perNode = useMemo(() => {
    const map = new Map<string, { node: NodeRow; funding: InvoiceFunding; sold: number; shared: number; plans: Map<string, number> }>();
    nodes.forEach((node) => map.set(node.id, { node, funding: EMPTY_INVOICE_FUNDING, sold: 0, shared: 0, plans: new Map() }));
    let shared = EMPTY_INVOICE_FUNDING;
    let unassigned = EMPTY_INVOICE_FUNDING;
    let all = EMPTY_INVOICE_FUNDING;
    for (const invoice of filtered) {
      const funding = invoiceFunding(invoice);
      all = addInvoiceFunding(all, funding);
      const assignment = resolveNode(invoice);
      if (assignment.kind === "shared") {
        shared = addInvoiceFunding(shared, funding);
        for (const id of assignment.nodeIds) {
          const row = map.get(id);
          if (row) row.shared += 1;
        }
        continue;
      }
      const row = map.get(assignment.nodeIds[0]);
      if (!row) {
        unassigned = addInvoiceFunding(unassigned, funding);
        continue;
      }
      row.funding = addInvoiceFunding(row.funding, funding);
      row.sold += 1;
      row.plans.set(invoice.planName, (row.plans.get(invoice.planName) ?? 0) + realEarnings(funding));
    }
    return { rows: [...map.values()].sort((a, b) => realEarnings(b.funding) - realEarnings(a.funding)), all, shared, unassigned };
  }, [filtered, nodes, resolveNode]);

  const providers = useMemo(() => listProviders(), [nodes]);
  const now = Date.now();
  const periodMonths = period === "month" ? 1 : period === "year" ? 12 : 0;
  const nodeStats = new Map<string, {
    monthlyCostCents: number; costCents: number; marginCents: number; provider: string;
    limitBytes: number; used: number; pct: number; daysLeft: number | null;
  }>();
  for (const r of perNode.rows) {
    const monthlyCostCents = Math.round(monthlyCostForNode(r.node, providers) * 100);
    const months = period === "all"
      ? Math.max(1, (now - (r.node.billingStartAt ?? r.node.createdAt ?? now)) / (30 * 86_400_000))
      : periodMonths;
    const costCents = Math.round(monthlyCostCents * months);
    const limitBytes = r.node.trafficLimitGiB > 0 ? r.node.trafficLimitGiB * 1024 ** 3 : 0;
    const used = r.node.trafficUsedBytes || 0;
    const pct = limitBytes > 0 ? Math.min(100, (used / limitBytes) * 100) : 0;
    const cycleStart = r.node.billingStartAt ?? r.node.createdAt ?? now;
    const elapsedDays = Math.max(1 / 24, (now - cycleStart) / 86_400_000);
    const burn = used > 0 ? used / elapsedDays : 0;
    const daysLeft = limitBytes > 0 && used < limitBytes && burn > 0 ? (limitBytes - used) / burn : null;
    nodeStats.set(r.node.id, {
      monthlyCostCents, costCents, marginCents: realEarnings(r.funding) - costCents,
      provider: providers.find((p) => p.id === r.node.providerId)?.name ?? "",
      limitBytes, used, pct, daysLeft,
    });
  }
  const totalCostCents = Array.from(nodeStats.values()).reduce((s, v) => s + v.costCents, 0);
  const totalMonthlyCostCents = Array.from(nodeStats.values()).reduce((s, v) => s + v.monthlyCostCents, 0);
  const totalMarginCents = realEarnings(perNode.all) - totalCostCents;
  const cappedNodes = Array.from(nodeStats.values()).filter((v) => v.limitBytes > 0).length;

  const exportRows = perNode.rows.map((r, i) => {
    const reg = regionForNode(r.node.id);
    const st = nodeStats.get(r.node.id);
    return {
      rank: i + 1,
      node: r.node.id,
      country: `${flagFor(r.node.country)} ${countryName(r.node.country)}`,
      region: reg?.name ?? "—",
      realEarnings: realEarnings(r.funding) / 100,
      directPayment: r.funding.cashCents / 100,
      paidTopup: r.funding.paidTopupCents / 100,
      giftedTopup: r.funding.giftedTopupCents / 100,
      prepaid: r.funding.prepaidCents / 100,
      pointsValue: r.funding.pointsCents / 100,
      pointsUsed: r.funding.pointsUsed,
      unclassified: r.funding.unclassifiedCents / 100,
      sharedPurchases: r.shared,
      plansSold: r.sold,
      topPlan: Array.from(r.plans.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—",
      provider: st?.provider ?? "",
      monthlyCost: (st?.monthlyCostCents ?? 0) / 100,
      periodCost: (st?.costCents ?? 0) / 100,
      netMargin: (st?.marginCents ?? 0) / 100,
      trafficLimitGiB: r.node.trafficLimitGiB || 0,
      cycleTrafficUsedBytes: st?.used ?? 0,
      utilizationPct: st ? Math.round(st.pct * 10) / 10 : 0,
      daysToCap: st?.daysLeft != null ? Math.round(st.daysLeft * 10) / 10 : "",
    };
  });
  const exportColumns = [
    { key: "rank", label: "Rank" },
    { key: "node", label: "Node" },
    { key: "country", label: "Country" },
    { key: "region", label: "Region" },
    { key: "realEarnings", label: "Real earnings ($)" },
    { key: "directPayment", label: "Direct payment ($)" },
    { key: "paidTopup", label: "Paid top-up ($)" },
    { key: "giftedTopup", label: "Gifted top-up ($)" },
    { key: "prepaid", label: "Prepaid ($)" },
    { key: "pointsValue", label: "Points value ($)" },
    { key: "pointsUsed", label: "Points used" },
    { key: "unclassified", label: "Unclassified ($)" },
    { key: "sharedPurchases", label: "Shared purchases" },
    { key: "plansSold", label: "Plans sold" },
    { key: "topPlan", label: "Top plan" },
    { key: "provider", label: "Provider" },
    { key: "monthlyCost", label: "Monthly cost ($)" },
    { key: "periodCost", label: "Period cost ($)" },
    { key: "netMargin", label: "Net margin ($)" },
    { key: "trafficLimitGiB", label: "Traffic limit GiB" },
    { key: "cycleTrafficUsedBytes", label: "Cycle traffic used (bytes)" },
    { key: "utilizationPct", label: "Utilization (%)" },
    { key: "daysToCap", label: "Days to cap" },
  ];
  const exportLabel = period === "all" ? "all-time" : period === "year" ? year : month;
  const exportDisabled = !perNode.rows.length || perNode.rows.every((r) => !r.sold && !r.shared);

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[140px]">
            <label className="text-micro font-medium text-muted-foreground">Period</label>
            <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="month">Monthly</SelectItem>
                <SelectItem value="year">Yearly</SelectItem>
                <SelectItem value="all">All available dates</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {period === "month" && (
            <div className="min-w-[160px]">
              <label className="text-micro font-medium text-muted-foreground">Month</label>
              <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="mt-1" list="node-earnings-months" />
              <datalist id="node-earnings-months">{availableMonths.map((m) => <option key={m} value={m} />)}</datalist>
            </div>
          )}
          {period === "year" && (
            <div className="min-w-[120px]">
              <label className="text-micro font-medium text-muted-foreground">Year</label>
              <Select value={year} onValueChange={setYear}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(availableYears.length ? availableYears : [year]).map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="min-w-[180px]">
            <label className="text-micro font-medium text-muted-foreground">Plan filter</label>
            <Select value={planFilter || "__all__"} onValueChange={(v) => setPlanFilter(v === "__all__" ? "" : v)}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="All plans" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All plans</SelectItem>
                {availablePlans.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="ml-auto">
            <ExportMenu
              filename={`node-earnings-${exportLabel}`}
              sheetName="Node earnings"
              rows={exportRows}
              columns={exportColumns}
              disabled={exportDisabled}
            />
          </div>
        </div>
      </Card>

      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Total real revenue" value={fmtUsd(realEarnings(perNode.all))} icon={Coins} tone="success" />
        <StatCard label="Plans sold"         value={String(filtered.length)} icon={Users} tone="primary" />
        <StatCard label="Paid top-up spent" value={fmtUsd(perNode.all.paidTopupCents)} icon={TrendingUp} tone="info" />
        <StatCard label="Infra cost (period)" value={fmtUsd(totalCostCents)} icon={HardDrive} tone="warning" />
        <StatCard label="Net margin (period)" value={fmtUsd(totalMarginCents)} icon={TrendingUp} tone={totalMarginCents >= 0 ? "success" : "destructive"} />
      </div>
      {(totalMonthlyCostCents > 0 || cappedNodes > 0) && (
        <p className="text-caption text-muted-foreground">
          {totalMonthlyCostCents > 0 && <>Monthly run-rate {fmtUsd(totalMonthlyCostCents)} across assigned provider plans. </>}
          {cappedNodes > 0 && <>{cappedNodes} node{cappedNodes === 1 ? "" : "s"} with a traffic cap; days-to-cap is projected from this cycle&apos;s burn rate.</>}
        </p>
      )}

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow title="Top nodes by earnings" />
        <div className="space-y-3 border-b p-4">
          <FundingBreakdown funding={perNode.all} />
          <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            <span>Shared earnings {fmtUsd(realEarnings(perNode.shared))}</span>
            <span>Unassigned earnings {fmtUsd(realEarnings(perNode.unassigned))}</span>
          </div>
        </div>
        <div className="divide-y divide-border/50">
          {loading && <div className="p-6 text-sm text-muted-foreground">Loading invoices…</div>}
          {!loading && perNode.rows.length === 0 && <EmptyState inset title="No nodes registered" />}
          {perNode.rows.map((r, i) => {
            const reg = regionForNode(r.node.id);
            const topPlan = Array.from(r.plans.entries()).sort((a, b) => b[1] - a[1])[0];
            const st = nodeStats.get(r.node.id);
            return (
              <div key={r.node.id} className="space-y-3 px-4 py-3">
                <div className="flex flex-wrap items-center gap-4">
                <div className="w-8 text-center font-display text-sm text-muted-foreground">#{i + 1}</div>
                <div className="flex items-center gap-2">
                  <span className="text-lg">{flagFor(r.node.country)}</span>
                  <div>
                    <div className="mono text-caption text-foreground">{r.node.id}</div>
                    <div className="text-xs text-foreground/60">{countryName(r.node.country)}{reg ? ` · ${reg.name}` : ""}</div>
                  </div>
                </div>
                <Badge variant="outline" className="mono text-xs">{r.sold} exclusive · {r.shared} shared</Badge>
                {topPlan && <span className="text-xs text-foreground/70">Top plan: <b className="text-foreground">{topPlan[0]}</b></span>}
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <span className="min-w-[100px] text-right font-display text-lg text-success">{fmtUsd(realEarnings(r.funding))}</span>
                </div>
                </div>
                {r.sold > 0 && <FundingBreakdown funding={r.funding} />}
                {st && (st.monthlyCostCents > 0 || st.limitBytes > 0) && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-caption">
                    {st.monthlyCostCents > 0 && (
                      <>
                        <span className="text-muted-foreground">Monthly cost <b className="font-mono text-foreground">{fmtUsd(st.monthlyCostCents)}</b></span>
                        <span className="text-muted-foreground">Period cost <b className="font-mono text-foreground">{fmtUsd(st.costCents)}</b></span>
                        <span className={cn("font-medium", st.marginCents >= 0 ? "text-success" : "text-destructive")}>
                          Margin <b className="font-mono">{fmtUsd(st.marginCents)}</b>
                        </span>
                      </>
                    )}
                    {st.limitBytes > 0 && (
                      <span className="ml-auto inline-flex items-center gap-2">
                        <span className="text-muted-foreground">Cap used <b className="font-mono text-foreground">{Math.round(st.pct)}%</b></span>
                        <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-border">
                          <span
                            className={cn("block h-full rounded-full", st.pct >= 90 ? "bg-destructive" : st.pct >= 75 ? "bg-warning" : "bg-primary")}
                            style={{ width: `${Math.min(100, Math.max(2, st.pct))}%` }}
                          />
                        </span>
                        <span className="text-muted-foreground">
                          {st.used >= st.limitBytes ? "Cap reached" : st.daysLeft != null ? `~${Math.ceil(st.daysLeft)}d headroom` : "No burn yet"}
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}


// Revenue split planner removed — per-combo/per-node revenue attribution
// is now configured on the plan itself (Plans → Pricing matrix).



// ---------- Statistics -------------------------------------------------------

function StatsTab({ accounts, invoices, nodes, regionCount, loading }: { accounts: Account[]; invoices: Invoice[]; nodes: NodeRow[]; regionCount: number; loading: boolean }) {
  const [span, setSpan] = useState<StatSpan>("month");
  const [sortBy, setSortBy] = useState<SortBy>("earnings");
  const [planFilter, setPlanFilter] = useState<string>("");
  // Statistics is VPN-only: per-user proxy accounting (Xray + SSH + ZIVPN).
  // Physical NIC traffic and plan quotas live in the NIC usage tab.
  const userTotals = useNodeUserTotals();



  const availablePlans = useMemo(() => {
    const s = new Set<string>();
    invoices.forEach((i) => { if (i.planName) s.add(i.planName); });
    return Array.from(s).sort();
  }, [invoices]);

  const cutoff = spanCutoff(span);
  const resolveNode = useMemo(() => invoiceNodeResolver(accounts, nodes, getScope), [accounts, nodes]);

  const perNode = useMemo(() => {
    const map = new Map<string, { node: NodeRow; active: number; users: number; bytes: number; sold: number; earningsCents: number }>();
    nodes.forEach((n) => map.set(n.id, { node: n, active: 0, users: 0, bytes: 0, sold: 0, earningsCents: 0 }));
    for (const a of accounts) {
      const assignment = earningsAssignment(getScope(a), nodes);
      const nodeId = assignment.kind === "node" ? assignment.nodeIds[0] : null;
      if (!nodeId) continue;
      const row = map.get(nodeId);
      if (!row) continue;
      row.users += 1;
      if (a.status === "active" || a.online > 0) row.active += 1;
    }
    // VPN payload only (per-user proxy ledger). Physical NIC wire traffic and
    // plan quotas are shown in the NIC usage tab, never here.
    map.forEach((row, id) => {
      // ONE source: the alias-folded per-user ledger for this node. The old
      // Math.max() against the derived hourly-bucket roll-up reported the
      // larger of two views of the same bytes, so this table could disagree
      // with the node page and the dashboard for identical traffic.
      row.bytes = nodeTotalBytes(userTotals, id, accounts);
    });


    for (const inv of invoices) {
      if (planFilter && inv.planName !== planFilter) continue;
      if (cutoff && new Date(inv.issuedAt).getTime() < cutoff) continue;
      const assignment = resolveNode(inv);
      const nodeId = assignment.kind === "node" ? assignment.nodeIds[0] : null;
      if (!nodeId) continue;
      const row = map.get(nodeId);
      if (!row) continue;
      row.sold += 1;
      row.earningsCents += realEarnings(invoiceFunding(inv));
    }
    const arr = Array.from(map.values());
    arr.sort((a, b) => {
      if (sortBy === "bandwidth") return b.bytes - a.bytes;
      if (sortBy === "plans")     return b.sold  - a.sold;
      return b.earningsCents - a.earningsCents;
    });
    return arr;
  }, [accounts, invoices, nodes, cutoff, sortBy, planFilter, userTotals, resolveNode]);

  const fleetBytes = perNode.reduce((s, r) => s + r.bytes, 0);
  const fleetUsers = perNode.reduce((s, r) => s + r.users, 0);
  const fleetActive = perNode.reduce((s, r) => s + r.active, 0);



  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[140px]">
            <label className="text-micro font-medium text-muted-foreground">Time span</label>
            <Select value={span} onValueChange={(v) => setSpan(v as StatSpan)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="day">Last 24h</SelectItem>
                <SelectItem value="week">Last 7d</SelectItem>
                <SelectItem value="month">Last 30d</SelectItem>
                <SelectItem value="year">Last 365d</SelectItem>
                <SelectItem value="all">All available dates</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[160px]">
            <label className="text-micro font-medium text-muted-foreground">Sort by</label>
            <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortBy)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="earnings">Earnings (top → bottom)</SelectItem>
                <SelectItem value="bandwidth">Bandwidth used</SelectItem>
                <SelectItem value="plans">Plans sold</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[180px]">
            <label className="text-micro font-medium text-muted-foreground">Plan filter</label>
            <Select value={planFilter || "__all__"} onValueChange={(v) => setPlanFilter(v === "__all__" ? "" : v)}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="All plans" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All plans</SelectItem>
                {availablePlans.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="ml-auto text-xs text-muted-foreground">
            {nodes.length} node{nodes.length === 1 ? "" : "s"} · {regionCount} region{regionCount === 1 ? "" : "s"}
          </div>
        </div>
      </Card>

      <div className={GRID_3}>
        <StatCard label="Fleet VPN traffic" value={fmtBytes(fleetBytes)} icon={HardDrive} tone="info" />
        <StatCard label="Users" value={String(fleetUsers)} icon={Users} tone="primary" />
        <StatCard label="Active now" value={String(fleetActive)} icon={TrendingUp} tone="success" />
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="grid grid-cols-[minmax(170px,1.3fr)_minmax(110px,1fr)_78px_60px_minmax(110px,1fr)_minmax(96px,0.8fr)] items-center gap-4 border-b border-border/60 bg-muted/30 px-4 py-2 text-caption font-medium text-muted-foreground">
          <span>Node</span>
          <span>Region</span>
          <span className="text-center">Active</span>
          <span className="text-right">Users</span>
          <span className="text-right">VPN used</span>
          <span className="text-right">Earnings</span>
        </div>
        {loading && <div className="p-6 text-sm text-muted-foreground">Loading accounts…</div>}
        <div className="divide-y divide-border/50">
          {perNode.map((r) => {
            const reg = regionForNode(r.node.id);
            return (
              <div key={r.node.id} className="grid grid-cols-[minmax(170px,1.3fr)_minmax(110px,1fr)_78px_60px_minmax(110px,1fr)_minmax(96px,0.8fr)] items-center gap-4 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-base leading-none">{flagFor(r.node.country)}</span>
                  <div className="min-w-0">
                    <div className="mono truncate text-caption">{r.node.id}</div>
                    <div className="truncate text-xs text-muted-foreground">{countryName(r.node.country)}</div>
                  </div>
                </div>
                <div className="min-w-0">
                  {reg
                    ? <Badge variant="outline" className="mono max-w-full truncate text-xs">{reg.name}</Badge>
                    : <span className="text-xs text-muted-foreground">—</span>}
                </div>
                <div className="flex justify-center">
                  {/* variant="outline" clears the default primary fill — the
                      emerald text was previously sitting on a purple pill. */}
                  <Badge
                    variant="outline"
                    className={`mono tabular-nums ${r.active > 0
                      ? "border-success/40 bg-success/10 text-success"
                      : "border-border/60 bg-muted/40 text-muted-foreground"}`}
                  >
                    {r.active}
                  </Badge>
                </div>
                <div className="mono text-right text-caption tabular-nums">{r.users}</div>
                <div className="mono text-right text-caption tabular-nums" title="Attributed VPN traffic (proxy payload)">
                  {fmtBytes(r.bytes)}
                </div>
                <div className="text-right font-display tabular-nums">{fmtUsd(r.earningsCents)}</div>
              </div>
            );
          })}
          {!loading && perNode.length === 0 && <EmptyState inset title="No nodes to display" />}
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">
        VPN traffic only. Physical NIC traffic, plan caps and quota alerts live in the NIC usage tab.
      </p>

    </div>
  );
}



