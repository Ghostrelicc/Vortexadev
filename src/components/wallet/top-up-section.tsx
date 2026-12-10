// Top-up wallet section — real cash paid by users into their money track.
// Every stat card is scoped and clickable; gifted top-up (admin/redeem) is
// hard-excluded here — it lives in the future Top Up Gifted section.

import { useMemo, useState } from "react";
import {
  DollarSign, Wallet, ArrowDownRight, Package, Users, Layers, ReceiptText, Archive, ClipboardList,
  Gift, Sigma, ChevronDown, ChevronRight, CalendarClock, CircleX, AlertTriangle,
} from "lucide-react";
import { Clock, ShoppingBag } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isGift, isCoupon, extractInvoiceRef, tgLink,
  userProfileLink, periodBounds, previousBounds, PlanExpiryCard, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";

export function TopUpSection({
  moneyTxs, users, userMap, invoices, accounts = [], findInvoice, onOpenInvoice,
}: {
  moneyTxs: Tx[]; users: WalletUser[]; userMap: Map<string, WalletUser>;
  invoices: Invoice[]; accounts?: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (inv: Invoice) => void;
}) {
  const [period, setPeriod] = useState<PeriodKey>({ kind: "preset", preset: "month" });
  const [drill, setDrill] = useState<{ title: string; rows: Tx[] } | null>(null);
  const [openRankings, setOpenRankings] = useState(false);

  // Pure top-up universe: money-track, non-gift, non-coupon.
  const pool = useMemo(() => moneyTxs.filter(t => !isGift(t) && !isCoupon(t)), [moneyTxs]);
  const scoped = useMemo(() => pool.filter(t => inPeriod(t.ts, period)), [pool, period]);
  const prev = useMemo(() => pool.filter(t => inPrevious(t.ts, period)), [pool, period]);

  // ── Real vs gifted FIFO attribution ─────────────────────────────────────
  // Debits aren't tagged as gift/real on the tx itself. To correctly split
  // "real cash spent" from "gifted cash spent", walk every user's money
  // ledger chronologically and drain the gifted balance first, then real.
  const attribution = useMemo(() => {
    const byUser = new Map<string, Tx[]>();
    for (const t of moneyTxs) {
      const arr = byUser.get(t.telegram_id);
      if (arr) arr.push(t); else byUser.set(t.telegram_id, [t]);
    }
    const txMap = new Map<string, { real: number; gift: number }>();
    const finalBal = new Map<string, { real: number; gift: number }>();
    for (const [uid, txs] of byUser) {
      txs.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      let gift = 0, real = 0;
      for (const t of txs) {
        const key = String(t.id);
        if (t.delta >= 0) {
          if (isGift(t) || isCoupon(t)) { gift += t.delta; txMap.set(key, { real: 0, gift: t.delta }); }
          else                          { real += t.delta; txMap.set(key, { real: t.delta, gift: 0 }); }
        } else {
          let need = -t.delta;
          const fg = Math.min(gift, need); gift -= fg; need -= fg;
          const fr = Math.min(real, need); real -= fr;
          txMap.set(key, { real: fr, gift: fg });
        }
      }
      finalBal.set(uid, { real, gift });
    }
    return { txMap, finalBal };
  }, [moneyTxs]);
  const attr = (t: Tx) => attribution.txMap.get(String(t.id)) ?? { real: t.delta > 0 ? t.delta : Math.abs(t.delta), gift: 0 };

  // Credits vs debits inside the top-up wallet only — debits are gated to
  // those that actually consumed real cash (gifted-first draining).
  const credits = scoped.filter(t => t.delta > 0);
  const debitsRaw = scoped.filter(t => t.delta < 0);
  const debits = debitsRaw.filter(t => attr(t).real > 0);
  const totalAdded = credits.reduce((s, t) => s + t.delta, 0);
  const prevAdded  = prev.filter(t => t.delta > 0).reduce((s, t) => s + t.delta, 0);
  const prevUsed   = prev.filter(t => t.delta < 0).reduce((s, t) => s + attr(t).real, 0);
  const trend = prevAdded ? Math.round(((totalAdded - prevAdded) / prevAdded) * 100) : 0;

  // Held now = only the REAL portion of every user's live money balance.
  const currentBalance = [...attribution.finalBal.values()].reduce((s, v) => s + v.real, 0);

  const planPurchases = debits.filter(t => !!extractInvoiceRef(t));
  const invoicesInScope = invoices.filter(i => inPeriod(i.issuedAt, period) && (i.method || "").toLowerCase().includes("wallet"));


  // Real-money revenue from top-up-funded plan purchases. Uses linked invoice
  // amounts so we report actual money, not wallet-credit deltas — scoped by
  // period so it reacts to All-time / Month / Custom range.
  const planRevenueScoped = useMemo(() => {
    let sum = 0;
    for (const t of planPurchases) {
      const ref = extractInvoiceRef(t);
      const inv = ref ? findInvoice(ref) : undefined;
      if (inv) sum += inv.amountCents;
    }
    return sum;
  }, [planPurchases, findInvoice]);
  const planRevenueAllTime = useMemo(() => {
    let sum = 0;
    for (const t of pool.filter(x => x.delta < 0 && !!extractInvoiceRef(x))) {
      const ref = extractInvoiceRef(t);
      const inv = ref ? findInvoice(ref) : undefined;
      if (inv) sum += inv.amountCents;
    }
    return sum;
  }, [pool, findInvoice]);

  const uniqueUsers = new Set(scoped.map(t => t.telegram_id));

  // Top-up-funded plans → expiry analytics. Plan is "top-up funded" when its
  // invoice.method mentions wallet; match those invoices back to accounts by
  // owner + plan name.
  const isMonthPreset = period.kind === "preset" && period.preset === "month";
  const [winStart, winEnd] = periodBounds(period);
  const [prevStart, prevEnd] = previousBounds(period);
  const nowMs = Date.now();
  const topupInvoices = useMemo(
    () => invoices.filter(i => (i.method || "").toLowerCase().includes("wallet")),
    [invoices],
  );
  const topupAccounts = useMemo(() => {
    const owners = new Set(topupInvoices.map(i => i.telegramId).filter(Boolean));
    const planKeys = new Set(topupInvoices.map(i => `${i.telegramId || ""}::${i.planName || ""}`));
    return accounts.filter(a => planKeys.has(`${a.telegramId || ""}::${a.planId || ""}`) || (a.telegramId && owners.has(a.telegramId)));
  }, [topupInvoices, accounts]);
  const expiryInWindow = topupAccounts.filter(a => {
    const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return ms >= winStart && ms <= winEnd;
  });
  const expiringInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() > nowMs);
  const expiredInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() <= nowMs);
  const churnAccounts = topupAccounts.filter(a => {
    const created = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const exp = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return created >= prevStart && created <= prevEnd && exp >= winStart && exp <= winEnd;
  });
  const churnUsers = new Set(churnAccounts.map(a => a.telegramId).filter(Boolean) as string[]);

  // ── Mixed-funding detection ──────────────────────────────────────────────
  // Plan purchases (money-track debits with an invoice ref) come from either
  // real top-up credit or gifted credit. A user is "mixed" when — inside the
  // current window — they paid for at least one plan from each source.
  const computeMixed = (filterFn: (ts: string) => boolean) => {
    const scopedAll = moneyTxs.filter(t => filterFn(t.ts));
    type Src = "real" | "gift";
    const perUser = new Map<string, {
      realSpent: number; giftSpent: number;
      realPlans: Tx[]; giftPlans: Tx[];
    }>();
    for (const t of scopedAll) {
      if (t.delta >= 0) continue;
      if (!extractInvoiceRef(t)) continue;
      const src: Src = (isGift(t) || isCoupon(t)) ? "gift" : "real";
      const row = perUser.get(t.telegram_id) ?? {
        realSpent: 0, giftSpent: 0, realPlans: [], giftPlans: [],
      };
      if (src === "gift") { row.giftSpent += Math.abs(t.delta); row.giftPlans.push(t); }
      else                { row.realSpent += Math.abs(t.delta); row.realPlans.push(t); }
      perUser.set(t.telegram_id, row);
    }
    return [...perUser.entries()]
      .filter(([, r]) => r.realPlans.length > 0 && r.giftPlans.length > 0)
      .map(([tgId, r]) => ({
        tgId, ...r,
        totalPlans: r.realPlans.length + r.giftPlans.length,
        totalSpent: r.realSpent + r.giftSpent,
      }))
      .sort((a, b) => b.totalSpent - a.totalSpent);
  };
  const mixedFunding = useMemo(() => computeMixed(ts => inPeriod(ts, period)), [moneyTxs, period]);
  // Total spent excludes debits from mixed-funding users — those are surfaced
  // separately in the Mixed funding card so we don't double-count.
  const mixedUserIds = useMemo(() => new Set(mixedFunding.map(m => m.tgId)), [mixedFunding]);
  const totalUsed = debitsRaw.reduce(
    (s, t) => (mixedUserIds.has(t.telegram_id) && extractInvoiceRef(t) ? s : s + attr(t).real),
    0,
  );
  const mixedPrev = useMemo(
    () => computeMixed(ts => inPrevious(ts, period)),
    [moneyTxs, period],
  );
  const showPrev = period.kind === "preset" && period.preset === "month";

  const totalsOf = (rows: MixedRow[]) => ({
    users: rows.length,
    plans: rows.reduce((s, u) => s + u.totalPlans, 0),
    real:  rows.reduce((s, u) => s + u.realSpent, 0),
    gift:  rows.reduce((s, u) => s + u.giftSpent, 0),
  });
  const mixedTotals = useMemo(() => totalsOf(mixedFunding), [mixedFunding]);
  const mixedPrevTotals = useMemo(() => totalsOf(mixedPrev), [mixedPrev]);

  // Previous-window closing balance: current balance minus net movement in the current window.
  const prevBalance = currentBalance - (totalAdded - totalUsed);

  // Rank rows aggregated per user across all pool activity.
  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const t of scoped) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id, balance: userMap.get(t.telegram_id)?.moneyCents || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      if (t.delta > 0) r.added += t.delta;
      else r.used += Math.abs(t.delta);
      r.count += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      if (t.delta < 0 && extractInvoiceRef(t)) { r.plans! += 1; r.invoices! += 1; }
      map.set(t.telegram_id, r);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [scoped, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={DollarSign} tone="text-success bg-success/10"
        title="Top-up wallet" sub="Real cash deposited by users · gifted & coupon flows excluded"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scoped, track: "money", userMap }}
        stats={[
          { label: "Total top-up added", value: formatMoney(totalAdded),  tone: "text-success" },
          { label: "Total top-up used",  value: formatMoney(totalUsed),   tone: "text-destructive" },
          { label: "Plan revenue (real)",value: formatMoney(planRevenueScoped), tone: "text-indigo-400" },
          { label: "Plans via top-up",   value: String(planPurchases.length), tone: "text-indigo-300" },
          { label: "Active users",       value: String(uniqueUsers.size), tone: "text-primary" },
          { label: "Live balance",       value: formatMoney(currentBalance), tone: "text-success" },
          { label: "Transactions",       value: String(scoped.length),    tone: "text-fuchsia-400" },
        ]} />

      <TrendChart title="Top-up flow" subtitle="Added vs used in the selected window"
        rows={scoped} period={period} format={formatMoney}
        addedLabel="Added" usedLabel="Spent"
        accounts={topupAccounts} accountsLabel="Plans bought" />

      {isMonthPreset && churnAccounts.length > 0 && (
        <Card className="border-warning/40 bg-warning/5 p-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-warning/15 p-2 text-warning"><AlertTriangle className="h-5 w-5" /></div>
            <div className="flex-1">
              <div className="font-display text-sm font-semibold text-warning">
                Top-up-funded plans bought last month · expired this month
              </div>
              <div className="mt-0.5 text-xs text-warning/80">
                {churnAccounts.length} plan{churnAccounts.length === 1 ? "" : "s"} across {churnUsers.size} user{churnUsers.size === 1 ? "" : "s"} ended
                inside the current window — renewal opportunity.
              </div>
            </div>
          </div>
        </Card>
      )}

      <CollapsibleStatGrid title={"Top-up · detailed stats"} subtitle={"Every counter for real cash flow — click any tile to drill in"} defaultOpen={false}>
        <BigStatCard Icon={DollarSign} tone="text-success" label="Total top-up added"
          value={formatMoney(totalAdded)} sub={`${credits.length} credits`} trend={trend}
          onClick={() => setDrill({ title: "Top-up credits", rows: credits })} />
        <BigStatCard Icon={Wallet} tone="text-success" label="Current available balance"
          value={formatMoney(currentBalance)} sub={`${users.filter(u => (u.moneyCents || 0) > 0).length} users hold funds`}
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={ArrowDownRight} tone="text-destructive" label="Total top-up used"
          value={formatMoney(totalUsed)} sub={`Excludes mixed-funding buys · ${debits.length} debits`}
          onClick={() => setDrill({ title: "Top-up debits (used)", rows: debits })} />
        <BigStatCard Icon={Package} tone="text-indigo-400" label="Plans purchased via top-up"
          value={formatMoney(planRevenueScoped)}
          sub={`${planPurchases.length} plans · ${formatMoney(planRevenueAllTime)} all-time`}
          onClick={() => setDrill({ title: "Plans purchased using top-up", rows: planPurchases })} />
        <BigStatCard Icon={Users} tone="text-primary" label="Users who used top-up"
          value={String(uniqueUsers.size)} sub="Any credit or debit in window"
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={Layers} tone="text-fuchsia-400" label="Remaining user balances"
          value={formatMoney(currentBalance)} sub="Sum of live money-track balances"
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={Archive} tone="text-warning" label="Previous window balance"
          value={formatMoney(Math.max(prevBalance, 0))}
          sub={`Prev added ${formatMoney(prevAdded)} · used ${formatMoney(prevUsed)}`} />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="Total transactions"
          value={String(scoped.length)} sub={`In ${period}`}
          onClick={() => setDrill({ title: "All top-up transactions", rows: scoped })} />
        <BigStatCard Icon={ReceiptText} tone="text-primary" label="Total invoices"
          value={String(invoicesInScope.length)} sub="Paid from top-up"
          onClick={() => setDrill({ title: "Invoices paid from top-up", rows: planPurchases })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="money" userMap={userMap}
          title="Top top-up users" onViewAll={() => setOpenRankings(true)} />
        <PlansPurchasedTable rows={planPurchases} userMap={userMap}
          findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      </div>

      <MixedFundingCard
        users={mixedFunding} totals={mixedTotals} userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice}
        prev={showPrev ? { totals: mixedPrevTotals, count: mixedPrev.length } : null} />

      <MonthlyCarryForward pool={pool} userMap={userMap} />

      <LedgerCard title="Full top-up ledger" subtitle={`${scoped.length} rows in ${period}`}
        rows={scoped} track="money" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <PlanExpiryCard title="Top-up-funded plans — expiry log"
        subtitle="Every plan paid from real top-up balance · switch tabs for active / expiring / expired"
        accounts={topupAccounts} period={period} userMap={userMap} monthOnly />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="money"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Top-up rankings" rows={rankRows} track="money" userMap={userMap} />
    </div>
  );
}

// Plan purchases table — shows what plan a top-up debit funded, using ref/note
// heuristics + linked invoice for accurate name/amount.
function PlansPurchasedTable({
  rows, userMap, findInvoice, onOpenInvoice,
}: {
  rows: Tx[]; userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Plans purchased using top-up</div>
          <div className="text-xs text-muted-foreground">Every debit that consumed real cash from the top-up wallet</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[360px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={ShoppingBag} title="No plan purchases" description="No plan was bought in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Purchased</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(t => {
                const bu = userMap.get(t.telegram_id);
                const ref = extractInvoiceRef(t)!;
                const inv = findInvoice(ref);
                return (
                  <TableRow key={`${t.id}-${t.ts}`}>
                    <TableCell>
                      <a href={userProfileLink(t.telegram_id)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell className="text-xs">{inv?.planName || t.note || t.ref || "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-destructive">{formatMoney(Math.abs(t.delta))}</TableCell>
                    <TableCell className="mono text-xs">{formatDateTime(t.ts)}</TableCell>
                    <TableCell><Badge variant="outline" className="text-xs">{inv?.paidAt ? "paid" : "pending"}</Badge></TableCell>
                    <TableCell>
                      <button onClick={() => inv && onOpenInvoice(inv)} disabled={!inv}
                        className="mono text-xs rounded border border-primary/40 bg-primary/5 px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-40">
                        {ref}
                      </button>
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

// Monthly carry-forward — shows how last month's remaining balance rolled
// into this month. Top-up funds never expire so this is real, not projected.
function MonthlyCarryForward({ pool, userMap }: { pool: Tx[]; userMap: Map<string, WalletUser> }) {
  const months = useMemo(() => {
    const buckets = new Map<string, { added: number; used: number }>();
    for (const t of pool) {
      const d = new Date(t.ts);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      const b = buckets.get(key) ?? { added: 0, used: 0 };
      if (t.delta > 0) b.added += t.delta; else b.used += Math.abs(t.delta);
      buckets.set(key, b);
    }
    const sorted = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    let carry = 0;
    return sorted.slice(-6).map(([m, v]) => {
      const start = carry;
      carry += v.added - v.used;
      return { month: m, opening: start, added: v.added, used: v.used, closing: carry };
    }).reverse();
  }, [pool]);
  void userMap;
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="border-b border-border/60 px-4 py-3">
        <div className="font-display text-sm font-semibold">Monthly carry-forward</div>
        <div className="text-xs text-muted-foreground">Top-up never expires — closing balance rolls into next month for every user</div>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Month</TableHead>
            <TableHead className="text-right">Opening (carry-in)</TableHead>
            <TableHead className="text-right">Added</TableHead>
            <TableHead className="text-right">Used</TableHead>
            <TableHead className="text-right">Closing (carry-out)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {months.length === 0 && <TableRow><TableCell colSpan={5} className="py-6"><EmptyState inset icon={Clock} title="No history yet" description="Monthly history appears once a first period closes." className="border-0 bg-transparent" /></TableCell></TableRow>}
          {months.map(m => (
            <TableRow key={m.month}>
              <TableCell className="mono text-xs">{m.month}</TableCell>
              <TableCell className="mono text-right tabular-nums text-xs">{formatMoney(m.opening)}</TableCell>
              <TableCell className="mono text-right tabular-nums text-xs text-success">+{formatMoney(m.added)}</TableCell>
              <TableCell className="mono text-right tabular-nums text-xs text-destructive">−{formatMoney(m.used)}</TableCell>
              <TableCell className="mono text-right tabular-nums text-xs font-semibold">{formatMoney(m.closing)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

// ─── Mixed funding — users who paid plans with both gifted + real top-up ──
// Expandable row per user. Shows breakdown: gifted spend vs real spend, total
// plans on each source, and every linked invoice.
export interface MixedRow {
  tgId: string;
  realSpent: number; giftSpent: number;
  realPlans: Tx[]; giftPlans: Tx[];
  totalPlans: number; totalSpent: number;
}
export function MixedFundingCard({
  users, totals, userMap, findInvoice, onOpenInvoice, prev,
  title = "Mixed funding — gifted + real for plans",
  subtitle = "Users who paid for at least one plan from gifted balance AND at least one from real top-up in this window",
  formatValue = formatMoney,
  realLabel = "Real", giftLabel = "Gifted",
  emptyLabel = "No mixed-funding users in this window.",
}: {
  users: MixedRow[];
  totals: { users: number; plans: number; real: number; gift: number };
  userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
  prev?: { totals: { users: number; plans: number; real: number; gift: number }; count: number } | null;
  title?: string; subtitle?: string;
  formatValue?: (n: number) => string;
  realLabel?: string; giftLabel?: string;
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => {
    setOpen(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold flex items-center gap-1.5">
            <Sigma className="h-4 w-4 text-warning" /> {title}
          </div>
          <div className="text-xs text-muted-foreground">{subtitle}</div>
          {prev && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="text-[11px] font-medium text-muted-foreground">Previous month:</span>
              <Badge variant="outline" className="text-xs">{prev.totals.users} users</Badge>
              <Badge variant="outline" className="text-xs">{prev.totals.plans} plans</Badge>
              <Badge variant="outline" className="border-success/30 text-success/80 text-xs">{realLabel} {formatValue(prev.totals.real)}</Badge>
              <Badge variant="outline" className="border-fuchsia-500/30 text-fuchsia-400/80 text-xs">{giftLabel} {formatValue(prev.totals.gift)}</Badge>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="outline">{totals.users} users</Badge>
          <Badge variant="outline">{totals.plans} plans</Badge>
          <Badge variant="outline" className="border-success/40 bg-success/10 text-success">{realLabel} {formatValue(totals.real)}</Badge>
          <Badge variant="outline" className="border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-400">{giftLabel} {formatValue(totals.gift)}</Badge>
        </div>
      </div>
      {users.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground">{emptyLabel}</div>
      ) : (
        <div className="max-h-[520px] overflow-auto">
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>User</TableHead>
                <TableHead className="text-right">Real plans</TableHead>
                <TableHead className="text-right">Real spend</TableHead>
                <TableHead className="text-right">Gifted plans</TableHead>
                <TableHead className="text-right">Gifted spend</TableHead>
                <TableHead className="text-right">Total plans</TableHead>
                <TableHead className="text-right">Total spend</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map(u => {
                const bu = userMap.get(u.tgId);
                const isOpen = open.has(u.tgId);
                return (
                  <>
                    <TableRow key={u.tgId} className="cursor-pointer hover:bg-muted/20" onClick={() => toggle(u.tgId)}>
                      <TableCell>
                        {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      </TableCell>
                      <TableCell>
                        <a href={userProfileLink(u.tgId)} onClick={(e) => e.stopPropagation()}
                          className="text-xs text-primary hover:underline">
                          {bu?.telegramName || u.tgId}
                        </a>
                        <div className="mono text-xs text-muted-foreground">{u.tgId}</div>
                      </TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs">{u.realPlans.length}</TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs text-success">{formatValue(u.realSpent)}</TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs">{u.giftPlans.length}</TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs text-fuchsia-400">{formatValue(u.giftSpent)}</TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs font-semibold">{u.totalPlans}</TableCell>
                      <TableCell className="mono text-right tabular-nums text-xs font-semibold">{formatValue(u.totalSpent)}</TableCell>
                    </TableRow>
                    {isOpen && (
                      <TableRow key={`${u.tgId}-detail`} className="bg-background/30">
                        <TableCell />
                        <TableCell colSpan={7} className="p-3">
                          <div className="grid gap-3 md:grid-cols-2">
                            <MixedPlanList title={`${realLabel} plans`} tone="text-success" Icon={Wallet}
                              rows={u.realPlans} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice}
                              formatValue={formatValue} />
                            <MixedPlanList title={`${giftLabel} plans`} tone="text-fuchsia-400" Icon={Gift}
                              rows={u.giftPlans} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice}
                              formatValue={formatValue} />
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}
function MixedPlanList({
  title, tone, Icon, rows, findInvoice, onOpenInvoice, formatValue = formatMoney,
}: {
  title: string; tone: string; Icon: any; rows: Tx[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
  formatValue?: (n: number) => string;
}) {
  const total = rows.reduce((s, t) => s + Math.abs(t.delta), 0);
  return (
    <div className="rounded-lg border border-border/50 bg-card/40 p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className={`flex items-center gap-1 text-[10px] font-medium ${tone}`}>
          <Icon className="h-3 w-3" /> {title}
        </div>
        <span className="mono text-xs tabular-nums">{rows.length} · {formatValue(total)}</span>
      </div>
      {rows.length === 0 ? (
        <EmptyState inset icon={Package} title="No plans on this source" description="Nothing has been funded from this source yet." />
      ) : (
        <div className="space-y-1">
          {rows.map(t => {
            const ref = extractInvoiceRef(t)!;
            const inv = findInvoice(ref);
            return (
              <div key={`${t.id}-${t.ts}`} className="flex items-center justify-between gap-2 rounded border border-border/40 bg-background/40 px-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs">{inv?.planName || t.note || t.ref || "—"}</div>
                  <div className="mono text-xs text-muted-foreground">{formatDateTime(t.ts)}</div>
                </div>
                <div className={`mono text-xs tabular-nums ${tone}`}>{formatValue(Math.abs(t.delta))}</div>
                <button onClick={() => inv && onOpenInvoice(inv)} disabled={!inv}
                  className="mono text-xs rounded border border-primary/40 bg-primary/5 px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-40">
                  {ref}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
