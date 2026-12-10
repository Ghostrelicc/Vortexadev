// Prepaid wallet section — plans bought with cash (delta>0 credits) and
// activations (delta<0 debits). Gifted/coupon prepaid are excluded here.

import { useMemo, useState } from "react";
import { Package, ShoppingBag, ShieldCheck, CircleX, Users, ReceiptText, ClipboardList, Layers, DollarSign, Clock, CalendarClock, AlertTriangle } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isGift, isCoupon, extractInvoiceRef, tgLink,
  userProfileLink, periodBounds, previousBounds, PlanExpiryCard,
  PerPlanEarningsCard, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";
import { MixedFundingCard, type MixedRow } from "./top-up-section";

export function PrepaidSection({
  prepaidTxs, users, userMap, invoices, accounts, findInvoice, onOpenInvoice,
}: {
  prepaidTxs: Tx[]; users: WalletUser[]; userMap: Map<string, WalletUser>;
  invoices: Invoice[]; accounts: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (inv: Invoice) => void;
}) {
  const [period, setPeriod] = useState<PeriodKey>({ kind: "preset", preset: "month" });
  const [drill, setDrill] = useState<{ title: string; rows: Tx[] } | null>(null);
  const [openRankings, setOpenRankings] = useState(false);
  const [expiryTab, setExpiryTab] = useState<"active" | "expiring" | "expired">("expiring");
  const jumpExpiry = (t: "active" | "expiring" | "expired") => {
    setExpiryTab(t);
    setTimeout(() => document.getElementById("prepaid-expiry-log")?.scrollIntoView({ behavior: "smooth", block: "start" }), 30);
  };

  // Money-funded prepaid only: exclude gifts, coupons, and point-funded buys.
  // A prepaid credit is "point-funded" when the tx or its invoice attributes
  // point payment (kind/note/ref/method mentions points).
  const isPointFunded = (t: Tx) => {
    if (/point/i.test(`${t.kind} ${t.note} ${t.ref}`)) return true;
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    return !!inv && /point/i.test(String(inv.method || ""));
  };
  const pool = useMemo(
    () => prepaidTxs.filter(t => !isGift(t) && !isCoupon(t) && !isPointFunded(t)),
    [prepaidTxs, invoices],
  );
  const scoped = useMemo(() => pool.filter(t => inPeriod(t.ts, period)), [pool, period]);
  const prev = useMemo(() => pool.filter(t => inPrevious(t.ts, period)), [pool, period]);

  const purchases = scoped.filter(t => t.delta > 0);
  const activations = scoped.filter(t => t.delta < 0);
  const totalPurchases = purchases.length;
  const totalPlansSold = purchases.reduce((s, t) => s + t.delta, 0);
  const prevPurchases = prev.filter(t => t.delta > 0).length;
  const trend = prevPurchases ? Math.round(((totalPurchases - prevPurchases) / prevPurchases) * 100) : 0;

  // Active vs expired come from the accounts inventory (real state, not projection).
  const active = accounts.filter(a => a.status === "active" || a.status === "trial");
  const expired = accounts.filter(a => a.status === "expired");
  const uniqueUsers = new Set(scoped.map(t => t.telegram_id));
  const invoicesInScope = invoices.filter(i => inPeriod(i.issuedAt, period) && (i.method || "").toLowerCase().includes("prepaid"));
  const currentPrepaidBalance = users.reduce((s, u) => s + (u.prepaidCount || 0), 0);

  // ── Expiry analytics ─────────────────────────────────────────────────────
  // Buckets accounts by their expiresAt against the selected window so the
  // dashboard shows "what expires now" and flags plans bought last period
  // that already ended in this one (churn warning).
  const isMonthPreset = period.kind === "preset" && period.preset === "month";
  const [winStart, winEnd] = periodBounds(period);
  const [prevStart, prevEnd] = previousBounds(period);
  const nowMs = Date.now();
  const expiryInWindow = accounts.filter(a => {
    const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return ms >= winStart && ms <= winEnd;
  });
  const expiringInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() > nowMs);
  const expiredInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() <= nowMs);
  const churnAccounts = accounts.filter(a => {
    const created = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const exp = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return created >= prevStart && created <= prevEnd && exp >= winStart && exp <= winEnd;
  });
  const churnUsers = new Set(churnAccounts.map(a => a.telegramId).filter(Boolean) as string[]);

  // ── Money earned from selling prepaid ────────────────────────────────────
  // Sum invoice.amountCents for every money-funded prepaid credit (all-time),
  // then derive hourly average from the span between first and last sale.
  const earnings = useMemo(() => {
    const allBuys = pool.filter(t => t.delta > 0);
    let allTime = 0;
    let withInvoice = 0;
    let allTimePlans = 0;
    let firstTs = Number.POSITIVE_INFINITY;
    let lastTs = 0;
    for (const t of allBuys) {
      allTimePlans += t.delta;
      const ref = extractInvoiceRef(t);
      const inv = ref ? findInvoice(ref) : undefined;
      if (!inv) continue;
      allTime += inv.amountCents;
      withInvoice += 1;
      const ms = new Date(t.ts).getTime();
      if (ms < firstTs) firstTs = ms;
      if (ms > lastTs) lastTs = ms;
    }
    const spanMs = firstTs < lastTs ? lastTs - firstTs : 0;
    const hours   = spanMs ? Math.max(1, spanMs / 3_600_000)         : 0;
    const days    = spanMs ? Math.max(1, spanMs / 86_400_000)        : 0;
    const weeks   = spanMs ? Math.max(1, spanMs / (86_400_000 * 7))  : 0;
    const months  = spanMs ? Math.max(1, spanMs / (86_400_000 * 30)) : 0;
    const years   = spanMs ? Math.max(1, spanMs / (86_400_000 * 365)): 0;
    const perHour   = hours   ? allTime / hours   : 0;
    const perDay    = days    ? allTime / days    : 0;
    const perWeek   = weeks   ? allTime / weeks   : 0;
    const perMonth  = months  ? allTime / months  : 0;
    const perYear   = years   ? allTime / years   : 0;
    const allTimeBuys = allBuys.length;
    return { allTime, withInvoice, perHour, perDay, perWeek, perMonth, perYear,
             hours, days, weeks, months, years, allTimePlans, allTimeBuys };
  }, [pool, invoices]);

  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const t of scoped) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id, balance: userMap.get(t.telegram_id)?.prepaidCount || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      if (t.delta > 0) { r.added += t.delta; r.plans! += t.delta; if (extractInvoiceRef(t)) r.invoices! += 1; }
      else r.used += Math.abs(t.delta);
      r.count += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      map.set(t.telegram_id, r);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [scoped, userMap]);

  // Mixed-funding for prepaid: users who — in the window — activated at least
  // one real-paid prepaid plan AND at least one gifted prepaid plan. Values are
  // plan counts, not cents, so the card uses a plain "×N" formatter.
  const computePrepaidMixed = (filterFn: (ts: string) => boolean): MixedRow[] => {
    const rowsAll = prepaidTxs.filter(t => filterFn(t.ts) && t.delta < 0);
    const perUser = new Map<string, MixedRow>();
    for (const t of rowsAll) {
      const gifted = isGift(t) || isCoupon(t);
      const row = perUser.get(t.telegram_id) ?? {
        tgId: t.telegram_id,
        realSpent: 0, giftSpent: 0, realPlans: [], giftPlans: [],
        totalPlans: 0, totalSpent: 0,
      };
      const qty = Math.abs(t.delta);
      if (gifted) { row.giftSpent += qty; row.giftPlans.push(t); }
      else        { row.realSpent += qty; row.realPlans.push(t); }
      perUser.set(t.telegram_id, row);
    }
    return [...perUser.values()]
      .filter(r => r.realPlans.length > 0 && r.giftPlans.length > 0)
      .map(r => ({ ...r, totalPlans: r.realPlans.length + r.giftPlans.length, totalSpent: r.realSpent + r.giftSpent }))
      .sort((a, b) => b.totalSpent - a.totalSpent);
  };
  const prepaidMixed = useMemo(() => computePrepaidMixed(ts => inPeriod(ts, period)), [prepaidTxs, period]);
  const prepaidMixedPrev = useMemo(() => computePrepaidMixed(ts => inPrevious(ts, period)), [prepaidTxs, period]);
  const prepaidMixedTotals = {
    users: prepaidMixed.length,
    plans: prepaidMixed.reduce((s, u) => s + u.totalPlans, 0),
    real:  prepaidMixed.reduce((s, u) => s + u.realSpent, 0),
    gift:  prepaidMixed.reduce((s, u) => s + u.giftSpent, 0),
  };
  const prepaidMixedPrevTotals = {
    users: prepaidMixedPrev.length,
    plans: prepaidMixedPrev.reduce((s, u) => s + u.totalPlans, 0),
    real:  prepaidMixedPrev.reduce((s, u) => s + u.realSpent, 0),
    gift:  prepaidMixedPrev.reduce((s, u) => s + u.giftSpent, 0),
  };
  const formatCount = (n: number) => `${n}×`;

  return (
    <div className="space-y-4">
      <SectionHeader Icon={Package} tone="text-indigo-400 bg-indigo-500/10"
        title="Prepaid wallet" sub="Prepaid plans purchased with cash · gifted & coupon prepaid excluded"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scoped, track: "prepaid", userMap }}
        stats={[
          { label: "Prepaid purchases", value: String(totalPurchases),           tone: "text-indigo-400" },
          { label: "Plans sold",        value: `${totalPlansSold}×`,             tone: "text-indigo-300" },
          { label: "Plans activated",   value: String(activations.length),       tone: "text-destructive" },
          { label: "Active now",        value: String(active.length),            tone: "text-success" },
          { label: "Unique buyers",     value: String(uniqueUsers.size),         tone: "text-primary" },
          { label: "Balance held",      value: `${currentPrepaidBalance}×`,      tone: "text-fuchsia-400" },
        ]} />

      <TrendChart title="Prepaid activity" subtitle="Plans credited vs plans activated"
        rows={scoped} period={period}
        format={(n) => `${n}×`} addedLabel="Bought" usedLabel="Activated"
        accounts={accounts} accountsLabel="Plans created" />

      {isMonthPreset && churnAccounts.length > 0 && (
        <Card className="border-warning/40 bg-warning/5 p-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-warning/15 p-2 text-warning"><AlertTriangle className="h-5 w-5" /></div>
            <div className="flex-1">
              <div className="font-display text-sm font-semibold text-warning">
                Bought last month · expired this month
              </div>
              <div className="mt-0.5 text-xs text-warning/80">
                {churnAccounts.length} plan{churnAccounts.length === 1 ? "" : "s"} across {churnUsers.size} user{churnUsers.size === 1 ? "" : "s"} ended
                inside the current window — likely renewal opportunities.
              </div>
            </div>
          </div>
        </Card>
      )}

      <CollapsibleStatGrid title={"Prepaid · detailed stats"} subtitle={"Cash-funded plans only · gifts, coupons and points excluded"} defaultOpen={false}>
        <BigStatCard Icon={DollarSign} tone="text-success" label="All-time earned from prepaid"
          value={formatMoney(earnings.allTime)}
          sub={`${earnings.withInvoice} sales with invoice · ${earnings.allTimePlans}× plans sold all-time`}
          onClick={() => setDrill({ title: "Prepaid sales with invoices", rows: pool.filter(t => t.delta > 0 && !!extractInvoiceRef(t)) })} />
        <BigStatCard Icon={Clock} tone="text-success" label="Hourly earning (avg)"
          value={formatMoney(Math.round(earnings.perHour))}
          sub={earnings.hours ? `Across ${Math.round(earnings.hours).toLocaleString()} h of sales` : "Not enough data yet"} />
        <BigStatCard Icon={Clock} tone="text-success" label="Daily earning (avg)"
          value={formatMoney(Math.round(earnings.perDay))}
          sub={earnings.days ? `Across ${Math.round(earnings.days).toLocaleString()} d of sales` : "Not enough data yet"} />
        <BigStatCard Icon={Clock} tone="text-success" label="Weekly earning (avg)"
          value={formatMoney(Math.round(earnings.perWeek))}
          sub={earnings.weeks ? `Across ${Math.round(earnings.weeks).toLocaleString()} w of sales` : "Not enough data yet"} />
        <BigStatCard Icon={Clock} tone="text-success" label="Monthly earning (avg)"
          value={formatMoney(Math.round(earnings.perMonth))}
          sub={earnings.months ? `Across ${Math.round(earnings.months).toLocaleString()} mo of sales` : "Not enough data yet"} />
        <BigStatCard Icon={Clock} tone="text-success" label="Yearly earning (avg)"
          value={formatMoney(Math.round(earnings.perYear))}
          sub={earnings.years ? `Across ${earnings.years.toFixed(1)} y of sales` : "Not enough data yet"} />
        <BigStatCard Icon={ShoppingBag} tone="text-indigo-400" label="Total prepaid purchases"
          value={String(totalPurchases)} sub={`${uniqueUsers.size} unique buyers`} trend={trend}
          onClick={() => setDrill({ title: "Prepaid purchases", rows: purchases })} />
        <BigStatCard Icon={Layers} tone="text-indigo-300" label="Total plans sold"
          value={`${totalPlansSold}×`} sub="Sum of prepaid credits"
          onClick={() => setDrill({ title: "All prepaid credits", rows: purchases })} />
        <BigStatCard Icon={ShieldCheck} tone="text-success" label="Active plans"
          value={String(active.length)} sub="Live subscriptions · click to see users"
          onClick={() => jumpExpiry("active")} />
        <BigStatCard Icon={CircleX} tone="text-destructive" label="Expired plans"
          value={String(expired.length)} sub="Ended · click to see users"
          onClick={() => jumpExpiry("expired")} />
        <BigStatCard Icon={Users} tone="text-primary" label="Total users"
          value={String(uniqueUsers.size)} sub="With prepaid activity in window"
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={Layers} tone="text-fuchsia-400" label="Remaining prepaid balance"
          value={`${currentPrepaidBalance}×`} sub="Held in user wallets" />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="Total transactions"
          value={String(scoped.length)} sub={`Credits + activations`}
          onClick={() => setDrill({ title: "All prepaid transactions", rows: scoped })} />
        <BigStatCard Icon={ReceiptText} tone="text-primary" label="Total invoices"
          value={String(invoicesInScope.length)} sub="Prepaid purchases with invoice"
          onClick={() => setDrill({ title: "Invoiced prepaid purchases", rows: purchases.filter(t => extractInvoiceRef(t)) })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="prepaid" userMap={userMap}
          title="Top prepaid buyers" onViewAll={() => setOpenRankings(true)} />
        <PrepaidPurchasesTable rows={purchases} userMap={userMap} accounts={accounts}
          findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      </div>

      <LedgerCard title="Full prepaid ledger" subtitle={`${scoped.length} rows`}
        rows={scoped} track="prepaid" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <PerPlanEarningsCard
        title="Earnings by plan — real-money prepaid"
        subtitle="How much every prepaid plan earned in this window · list price · discount applied · net earned"
        rows={purchases}
        invoices={invoices}
        findInvoice={findInvoice}
      />

      <MixedFundingCard
        users={prepaidMixed} totals={prepaidMixedTotals} userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice}
        prev={isMonthPreset ? { totals: prepaidMixedPrevTotals, count: prepaidMixedPrev.length } : null}
        title="Mixed funding — gifted + real prepaid plans"
        subtitle="Users who activated at least one prepaid plan from real balance AND at least one from gifted prepaid in this window"
        formatValue={formatCount}
        realLabel="Real prepaid" giftLabel="Gifted prepaid"
        emptyLabel="No mixed-funding prepaid users in this window." />

      <PlanExpiryCard id="prepaid-expiry-log" tab={expiryTab} onTabChange={setExpiryTab}
        title="Prepaid plans — expiry log"
        subtitle="Every prepaid-funded plan · switch tabs for active / expiring / expired"
        accounts={accounts} period={period} userMap={userMap} monthOnly />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="prepaid"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Prepaid rankings" rows={rankRows} track="prepaid" userMap={userMap} />
    </div>
  );
}

function PrepaidPurchasesTable({
  rows, userMap, accounts, findInvoice, onOpenInvoice,
}: {
  rows: Tx[]; userMap: Map<string, WalletUser>; accounts: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Every prepaid purchase</div>
          <div className="text-xs text-muted-foreground">Cash-funded plan credits with linked invoice</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[420px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={ShoppingBag} title="No purchases" description="No plan was bought in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead>Purchased</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(t => {
                const bu = userMap.get(t.telegram_id);
                const ref = extractInvoiceRef(t);
                const inv = ref ? findInvoice(ref) : undefined;
                // Best-effort expiry: newest account for this user.
                const acct = accounts.filter(a => a.telegramId === t.telegram_id)
                  .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))[0];
                return (
                  <TableRow key={`${t.id}-${t.ts}`}>
                    <TableCell>
                      <a href={userProfileLink(t.telegram_id)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell className="text-xs">{inv?.planName || t.note || t.ref || "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{t.delta}</TableCell>
                    <TableCell className="mono text-xs">{formatDateTime(t.ts)}</TableCell>
                    <TableCell className="mono text-xs">{acct?.expiresAt ? formatDateTime(acct.expiresAt) : "—"}</TableCell>
                    <TableCell><Badge variant="outline" className="text-xs">{inv?.paidAt ? "paid" : "pending"}</Badge></TableCell>
                    <TableCell>
                      {ref ? (
                        <button onClick={() => inv && onOpenInvoice(inv)} disabled={!inv}
                          className="mono text-xs rounded border border-primary/40 bg-primary/5 px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-40">
                          {ref}
                        </button>
                      ) : <span className="mono text-xs text-muted-foreground">—</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}
