// Prepaid Gift wallet section — prepaid plans handed out for free by admin
// (delta>0 gift credits) and their subsequent activations. Fully isolated
// from real-money prepaid so gifted volume never inflates revenue metrics.

import { useMemo, useState } from "react";
import {
  Gift, Package, ShieldCheck, CircleX, Users, ReceiptText, ClipboardList, Layers,
  UserCheck, ShoppingBag, DollarSign, Clock, Ticket,
} from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isGift, isCoupon,
  extractInvoiceRef, userProfileLink, PlanExpiryCard, isRedeemCode,
  PerPlanEarningsCard, computeListPrices, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";

export function PrepaidGiftSection({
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
  const [giftExpiryTab, setGiftExpiryTab] = useState<"active" | "expiring" | "expired">("active");
  const [redeemExpiryTab, setRedeemExpiryTab] = useState<"active" | "expiring" | "expired">("active");
  const [planBreakdown, setPlanBreakdown] = useState<{ title: string; rows: Tx[] } | null>(null);
  const jumpExpiry = (kind: "gift" | "redeem", t: "active" | "expiring" | "expired") => {
    if (kind === "gift") setGiftExpiryTab(t); else setRedeemExpiryTab(t);
    setTimeout(() => document.getElementById(`prepaid-${kind}-expiry-log`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" }), 30);
  };
  const isYearPreset = period.kind === "preset" && period.preset === "year";

  // Free prepaid universe: admin gifts + redeem-code drops. Coupons stay in
  // the coupon-prepaid section. Every row is split into its source so admins
  // can see gift vs redeem separately.
  const source = (t: Tx): "gift" | "redeem" | null => {
    if (isCoupon(t)) return null;
    if (isRedeemCode(t)) return "redeem";
    if (isGift(t)) return "gift";
    return null;
  };
  const pool = useMemo(
    () => prepaidTxs.filter(t => t.delta > 0 && source(t) !== null),
    [prepaidTxs],
  );
  const giftPool   = useMemo(() => pool.filter(t => source(t) === "gift"),   [pool]);
  const redeemPool = useMemo(() => pool.filter(t => source(t) === "redeem"), [pool]);
  // Activations of gifted plans — best effort: prepaid debits by users who
  // received a free prepaid plan. Surfaces every debit tagged with a free
  // source so admins can inspect usage patterns for the free pool.
  const giftedUserIds = useMemo(() => new Set(pool.map(t => t.telegram_id)), [pool]);
  const activationsPool = useMemo(
    () => prepaidTxs.filter(t => t.delta < 0 && giftedUserIds.has(t.telegram_id) && (isGift(t) || isRedeemCode(t))),
    [prepaidTxs, giftedUserIds],
  );

  const scoped = useMemo(() => pool.filter(t => inPeriod(t.ts, period)), [pool, period]);
  const scopedGifts   = useMemo(() => scoped.filter(t => source(t) === "gift"),   [scoped]);
  const scopedRedeems = useMemo(() => scoped.filter(t => source(t) === "redeem"), [scoped]);
  const scopedActs = useMemo(() => activationsPool.filter(t => inPeriod(t.ts, period)), [activationsPool, period]);
  const prev = useMemo(() => pool.filter(t => inPrevious(t.ts, period)), [pool, period]);

  const totalFree = scoped.length;
  const totalPlansFree = scoped.reduce((s, t) => s + t.delta, 0);
  const plansGifted   = scopedGifts.reduce((s, t) => s + t.delta, 0);
  const plansRedeemed = scopedRedeems.reduce((s, t) => s + t.delta, 0);
  const activationsCount = scopedActs.length;
  const uniqueRecipients = new Set(scoped.map(t => t.telegram_id));
  const prevCount = prev.length;
  const trend = prevCount ? Math.round(((totalFree - prevCount) / prevCount) * 100) : 0;

  // All-time free-prepaid totals — independent of the selected window.
  const allTimePlansFree = pool.reduce((s, t) => s + t.delta, 0);
  const allTimePlansGiftedAT   = giftPool.reduce((s, t) => s + t.delta, 0);
  const allTimePlansRedeemedAT = redeemPool.reduce((s, t) => s + t.delta, 0);
  const allTimeTxns = pool.length;
  const allTimeRecipients = new Set(pool.map(t => t.telegram_id));

  // Monthly (last 30d) and yearly (last 365d) totals — headers show ONE
  // aggregate number; click opens a plan-type breakdown. Yearly is only
  // surfaced when the yearly preset is active.
  const monthCut = Date.now() - 30 * 86400_000;
  const yearCut  = Date.now() - 365 * 86400_000;
  const rowsAfter = (arr: Tx[], cut: number) => arr.filter(t => new Date(t.ts).getTime() >= cut);
  const monthlyRows = useMemo(() => rowsAfter(pool, monthCut), [pool]);
  const yearlyRows  = useMemo(() => rowsAfter(pool, yearCut),  [pool]);
  const sumPlans = (arr: Tx[]) => arr.reduce((s, t) => s + t.delta, 0);

  // Split gifted accounts by source. A user may be in both cohorts — that
 // is fine, the two cards intentionally count each cohort independently.
  const giftUserIds   = useMemo(() => new Set(giftPool.map(t => t.telegram_id)),   [giftPool]);
  const redeemUserIds = useMemo(() => new Set(redeemPool.map(t => t.telegram_id)), [redeemPool]);
  const giftAccounts   = useMemo(() => accounts.filter(a => a.telegramId && giftUserIds.has(a.telegramId)),   [accounts, giftUserIds]);
  const redeemAccounts = useMemo(() => accounts.filter(a => a.telegramId && redeemUserIds.has(a.telegramId)), [accounts, redeemUserIds]);
  const giftedAccounts = useMemo(
    () => accounts.filter(a => a.telegramId && giftedUserIds.has(a.telegramId)),
    [accounts, giftedUserIds],
  );
  const splitByExpiry = (arr: Account[]) => {
    const now = Date.now();
    const monthEnd = new Date(); monthEnd.setMonth(monthEnd.getMonth() + 1); monthEnd.setHours(0,0,0,0);
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);
    const active = arr.filter(a => a.status === "active" || a.status === "trial");
    const expiring = arr.filter(a => {
      const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
      return ms > now && ms <= monthEnd.getTime();
    });
    const expired = arr.filter(a => {
      const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
      return ms > 0 && ms <= now && ms >= monthStart.getTime();
    });
    return { active, expiring, expired };
  };
  const giftBuckets   = useMemo(() => splitByExpiry(giftAccounts),   [giftAccounts]);
  const redeemBuckets = useMemo(() => splitByExpiry(redeemAccounts), [redeemAccounts]);

  // Money-equivalent: real invoice amount attached to each free credit.
  const moneyOf = (t: Tx) => {
    const ref = extractInvoiceRef(t);
    if (!ref) return 0;
    return findInvoice(ref)?.amountCents ?? 0;
  };
  const sumMoney = (arr: Tx[]) => arr.reduce((s, t) => s + moneyOf(t), 0);
  const moneyGiftScoped     = sumMoney(scopedGifts);
  const moneyRedeemScoped   = sumMoney(scopedRedeems);
  const moneyGiftAllTime    = sumMoney(giftPool);
  const moneyRedeemAllTime  = sumMoney(redeemPool);

  const invoicesInScope = invoices.filter(i =>
    inPeriod(i.issuedAt, period) &&
    /admin|gift|manual|redeem|code/i.test(String(i.method || "")));

  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const t of scoped) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id,
        balance: userMap.get(t.telegram_id)?.prepaidCount || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      r.added += t.delta;
      r.plans! += t.delta;
      if (extractInvoiceRef(t)) r.invoices! += 1;
      r.count += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      map.set(t.telegram_id, r);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [scoped, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={Gift} tone="text-destructive bg-destructive/10"
        title="Prepaid gifts & redeems"
        sub="Free prepaid plans — admin gifts + redeem-code drops · isolated from real-money prepaid"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scoped, track: "prepaid", userMap }}
        presets={["week", "month", "year"]}
        stats={[
          { label: "Free plans (window)", value: `${totalPlansFree}×`,          tone: "text-destructive" },
          { label: "Gifted (window)",     value: `${plansGifted}×`,             tone: "text-destructive" },
          { label: "Redeemed (window)",   value: `${plansRedeemed}×`,           tone: "text-warning" },
          { label: "Recipients",          value: String(uniqueRecipients.size), tone: "text-primary" },
          { label: "Monthly (30d)",       value: `${sumPlans(monthlyRows)}×`,   tone: "text-success" },
          ...(isYearPreset
            ? [{ label: "Yearly (365d)", value: `${sumPlans(yearlyRows)}×`, tone: "text-success" }]
            : []),
        ]} />

      <div className="grid gap-3 lg:grid-cols-2">
        <TrendChart title="Admin gifts" subtitle="Prepaid plans gifted by admins in this window"
          rows={[...scopedGifts, ...scopedActs.filter(t => isGift(t))]} period={period}
          format={(n) => `${n}×`} addedLabel="Gifted" usedLabel="Activated" />
        <TrendChart title="Redeem codes" subtitle="Prepaid plans issued through redeem codes"
          rows={[...scopedRedeems, ...scopedActs.filter(t => isRedeemCode(t))]} period={period}
          format={(n) => `${n}×`} addedLabel="Redeemed" usedLabel="Activated" />
      </div>

      <CollapsibleStatGrid title={"Prepaid gifts · detailed stats"} subtitle={"Gifted & redeemed prepaid — kept separate from real prepaid"} defaultOpen={false}>
        <BigStatCard Icon={Gift} tone="text-destructive" label="Plans gifted (window)"
          value={`${plansGifted}×`}
          sub={`${scopedGifts.length} txns · ${formatMoney(moneyGiftScoped)} equiv.`}
          trend={trend}
          onClick={() => setPlanBreakdown({ title: "Admin prepaid gifts — plan breakdown", rows: scopedGifts })} />
        <BigStatCard Icon={Gift} tone="text-warning" label="Plans redeemed (window)"
          value={`${plansRedeemed}×`}
          sub={`${scopedRedeems.length} txns · ${formatMoney(moneyRedeemScoped)} equiv.`}
          onClick={() => setPlanBreakdown({ title: "Redeem-code prepaid — plan breakdown", rows: scopedRedeems })} />
        <BigStatCard Icon={DollarSign} tone="text-success" label="Money equiv. gifted (window)"
          value={formatMoney(moneyGiftScoped)}
          sub={`All-time ${formatMoney(moneyGiftAllTime)} · admin-paid`}
          onClick={() => setDrill({ title: "Admin prepaid gifts — with invoice", rows: scopedGifts.filter(t => extractInvoiceRef(t)) })} />
        <BigStatCard Icon={Ticket} tone="text-lime-400" label="Money equiv. redeemed (window)"
          value={formatMoney(moneyRedeemScoped)}
          sub={`All-time ${formatMoney(moneyRedeemAllTime)} · code drops`}
          onClick={() => setDrill({ title: "Redeem-code prepaid — with invoice", rows: scopedRedeems.filter(t => extractInvoiceRef(t)) })} />
        <BigStatCard Icon={Layers} tone="text-fuchsia-400" label="All-time free prepaid"
          value={`${allTimePlansFree}×`} sub={`Gift ${allTimePlansGiftedAT}× · Redeem ${allTimePlansRedeemedAT}× · ${allTimeRecipients.size} users`}
          onClick={() => setPlanBreakdown({ title: "All-time free prepaid — plan breakdown", rows: pool })} />
        <BigStatCard Icon={UserCheck} tone="text-primary" label="Recipients (window)"
          value={String(uniqueRecipients.size)} sub="Unique users gifted a prepaid plan"
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={ShoppingBag} tone="text-destructive" label="Gift activations"
          value={String(activationsCount)} sub="Gifted plans activated in window"
          onClick={() => setDrill({ title: "Gift activations", rows: scopedActs })} />
        <BigStatCard Icon={ShieldCheck} tone="text-success" label="Active — gifted"
          value={String(giftBuckets.active.length)} sub="Live subs from gift recipients"
          onClick={() => jumpExpiry("gift", "active")} />
        <BigStatCard Icon={ShieldCheck} tone="text-lime-400" label="Active — redeemed"
          value={String(redeemBuckets.active.length)} sub="Live subs from redeem-code users"
          onClick={() => jumpExpiry("redeem", "active")} />
        <BigStatCard Icon={Clock} tone="text-warning" label="Expiring this month — gifted"
          value={String(giftBuckets.expiring.length)} sub="Ends before next month"
          onClick={() => jumpExpiry("gift", "expiring")} />
        <BigStatCard Icon={Clock} tone="text-warning" label="Expiring this month — redeemed"
          value={String(redeemBuckets.expiring.length)} sub="Ends before next month"
          onClick={() => jumpExpiry("redeem", "expiring")} />
        <BigStatCard Icon={CircleX} tone="text-destructive" label="Expired this month — gifted"
          value={String(giftBuckets.expired.length)} sub="Ended in current month"
          onClick={() => jumpExpiry("gift", "expired")} />
        <BigStatCard Icon={CircleX} tone="text-destructive" label="Expired this month — redeemed"
          value={String(redeemBuckets.expired.length)} sub="Ended in current month"
          onClick={() => jumpExpiry("redeem", "expired")} />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="All free-prepaid txns"
          value={String(scoped.length)} sub="Gift + redeem credits in window"
          onClick={() => setDrill({ title: "All free prepaid credits", rows: scoped })} />
        <BigStatCard Icon={ReceiptText} tone="text-primary" label="Admin-paid invoices"
          value={String(invoicesInScope.length)} sub="Invoices marked paid-by-admin"
          onClick={() => setDrill({ title: "Free prepaid with invoice", rows: scoped.filter(t => extractInvoiceRef(t)) })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="prepaid" userMap={userMap}
          title="Top free-prepaid recipients" onViewAll={() => setOpenRankings(true)} />
        <GiftedPurchasesTable rows={scoped} userMap={userMap} accounts={giftedAccounts}
          findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      </div>

      <LedgerCard title="Full free-prepaid ledger" subtitle={`${scoped.length} rows · gifts + redeems`}
        rows={scoped} track="prepaid" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <div className="grid gap-3 lg:grid-cols-2">
        <PerPlanEarningsCard
          title="Value by plan — admin gifts"
          subtitle="Per-plan list price · discount given away · net earned (usually 0 for gifts)"
          rows={scopedGifts} invoices={invoices} findInvoice={findInvoice} giftMode
        />
        <PerPlanEarningsCard
          title="Value by plan — redeem codes"
          subtitle="Per-plan list price · discount given away · net earned from code drops"
          rows={scopedRedeems} invoices={invoices} findInvoice={findInvoice} giftMode
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <PlanExpiryCard id="prepaid-gift-expiry-log" tab={giftExpiryTab} onTabChange={setGiftExpiryTab}
          title="Gifted prepaid — expiry log"
          subtitle="Admin-gifted recipients · active · expiring this month · expired this month"
          accounts={giftAccounts} period={period} userMap={userMap} monthOnly />
        <PlanExpiryCard id="prepaid-redeem-expiry-log" tab={redeemExpiryTab} onTabChange={setRedeemExpiryTab}
          title="Redeemed prepaid — expiry log"
          subtitle="Redeem-code recipients · active · expiring this month · expired this month"
          accounts={redeemAccounts} period={period} userMap={userMap} monthOnly />
      </div>

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="prepaid"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Free prepaid recipients" rows={rankRows} track="prepaid" userMap={userMap} />
      <PlanBreakdownDialog open={!!planBreakdown} onOpenChange={(o) => { if (!o) setPlanBreakdown(null); }}
        title={planBreakdown?.title || ""} rows={planBreakdown?.rows || []}
        findInvoice={findInvoice} invoices={invoices} />
    </div>
  );
}

// Plan-type roll-up. Groups rows by plan name (falls back to note/ref) and
// shows count + total money-equivalent per plan so admins can see "which
// plans got given out and how much they're worth" at a glance.
function PlanBreakdownDialog({
  open, onOpenChange, title, rows, findInvoice, invoices,
}: {
  open: boolean; onOpenChange: (o: boolean) => void;
  title: string; rows: Tx[];
  findInvoice: (ref: string) => Invoice | undefined;
  invoices: Invoice[];
}) {
  const listPrices = computeListPrices(invoices);
  type Row = { plan: string; qty: number; txns: number; amount: number; gross: number; users: Set<string> };
  const groups = new Map<string, Row>();
  for (const t of rows) {
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    const plan = inv?.planName || t.note || t.ref || "—";
    const qty = Math.abs(t.delta) || 1;
    const list = listPrices.get(plan) ?? inv?.amountCents ?? 0;
    const g = groups.get(plan) ?? { plan, qty: 0, txns: 0, amount: 0, gross: 0, users: new Set<string>() };
    g.qty += qty; g.txns += 1;
    g.amount += inv?.amountCents ?? 0;
    g.gross  += list * qty;
    g.users.add(t.telegram_id);
    groups.set(plan, g);
  }
  const list = [...groups.values()]
    .map(r => ({ ...r, discount: Math.max(0, r.gross - r.amount) }))
    .sort((a, b) => b.qty - a.qty);
  const totQty = list.reduce((s, r) => s + r.qty, 0);
  const totAmt = list.reduce((s, r) => s + r.amount, 0);
  const totGross = list.reduce((s, r) => s + r.gross, 0);
  const totDisc  = Math.max(0, totGross - totAmt);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {list.length} plan type{list.length === 1 ? "" : "s"} · {totQty}× total ·
            gross {formatMoney(totGross)} · discount {formatMoney(totDisc)} · earned {formatMoney(totAmt)}
          </DialogDescription>
        </DialogHeader>
        {list.length === 0 ? (
          <EmptyState inset icon={Package} title="No plans in this scope" description="No plan matches the current scope filter." />
        ) : (
          <div className="max-h-[420px] overflow-auto">
            <Table>
              <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
                <TableRow>
                  <TableHead>Plan</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Txns</TableHead>
                  <TableHead className="text-right">Recipients</TableHead>
                  <TableHead className="text-right">Gross (@ list)</TableHead>
                  <TableHead className="text-right">Discount</TableHead>
                  <TableHead className="text-right">Net earned</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map(r => (
                  <TableRow key={r.plan}>
                    <TableCell className="text-xs">{r.plan}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.qty}×</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.txns}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.users.size}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-muted-foreground">{r.gross ? formatMoney(r.gross) : "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-warning">{r.discount > 0 ? `−${formatMoney(r.discount)}` : "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-success">{formatMoney(r.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function GiftedPurchasesTable({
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
          <div className="font-display text-sm font-semibold">Every prepaid gift</div>
          <div className="text-xs text-muted-foreground">Admin-issued plan credits · invoice = paid by admin</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[420px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Gift} title="No gifts sent" description="No prepaid gift was issued in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>Recipient</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead>Issued at</TableHead>
                <TableHead>By / code</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(t => {
                const bu = userMap.get(t.telegram_id);
                const ref = extractInvoiceRef(t);
                const inv = ref ? findInvoice(ref) : undefined;
                const acct = accounts.filter(a => a.telegramId === t.telegram_id)
                  .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))[0];
                const isRedeem = isRedeemCode(t);
                return (
                  <TableRow key={`${t.id}-${t.ts}`}>
                    <TableCell>
                      <a href={userProfileLink(t.telegram_id)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline"
                        className={`text-xs ${isRedeem ? "text-warning" : "text-destructive"}`}>
                        {isRedeem ? "redeem" : "gift"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{inv?.planName || t.note || t.ref || "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{t.delta}</TableCell>
                    <TableCell className="mono text-xs">{formatDateTime(t.ts)}</TableCell>
                    <TableCell className="mono text-xs">
                      {isRedeem ? (t.ref || t.note || "code") : (t.admin_actor || "—")}
                    </TableCell>
                    <TableCell className="mono text-xs">{acct?.expiresAt ? formatDateTime(acct.expiresAt) : "—"}</TableCell>
                    <TableCell>
                      {inv ? (
                        <button onClick={() => onOpenInvoice(inv)}
                          className="mono text-xs text-primary underline-offset-2 hover:underline">
                          {inv.number}
                        </button>
                      ) : (
                        <Badge variant="outline" className="text-xs">
                          {isRedeem ? "code drop" : "paid by admin"}
                        </Badge>
                      )}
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