// Coupon Top-up wallet section — top-up deposits (real cash) purchased with
// a discount coupon, plus any plan purchases whose spend line was tagged with
// a coupon. Isolated from the main Top-up section so coupon savings never
// disappear silently from cash revenue and admins can attribute plans bought
// with coupon-discounted top-up funds.
//
// This section intentionally does NOT surface "All-time top up added" or
// "Available balance" — those live in the main Top-up dashboard. Here we only
// show what was earned *after* coupon discount and the plans tied to it.

import { useMemo, useState } from "react";
import {
  TicketPercent, Users, ReceiptText, ClipboardList, Layers, DollarSign,
  ShoppingBag, Percent, PiggyBank, BadgeDollarSign,
} from "lucide-react";
import { Inbox, Ticket } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isCoupon,
  extractInvoiceRef, userProfileLink, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";

function extractCouponCode(t: Tx): string | null {
  const src = `${t.ref} ${t.note}`;
  const m = src.match(/(?:promo|coupon|code)[:\s-]+([A-Za-z0-9_-]+)/i);
  return m ? m[1] : null;
}
function extractDiscountPct(t: Tx): number {
  const m = `${t.ref} ${t.note}`.match(/(\d{1,3})\s*%/);
  if (!m) return 0;
  const pct = parseInt(m[1], 10);
  return isFinite(pct) && pct > 0 && pct < 100 ? pct : 0;
}
// saved = paid * pct / (100 - pct)
function savedCentsFor(paidCents: number, pct: number): number {
  if (!paidCents || !pct) return 0;
  return Math.round((paidCents * pct) / (100 - pct));
}
// Fallback: some top-up coupons record the saved amount inline (e.g. "saved $2.50"
// or "-$2.50 off"). If we don't have an invoice to back-derive from, try that.
function extractSavedInline(t: Tx): number {
  const m = `${t.ref} ${t.note}`.match(/saved\s*\$?(\d+(?:\.\d{1,2})?)/i);
  if (!m) return 0;
  return Math.round(parseFloat(m[1]) * 100);
}

export function CouponTopUpSection({
  moneyTxs, users, userMap, invoices, accounts, findInvoice, onOpenInvoice,
}: {
  moneyTxs: Tx[]; users: WalletUser[]; userMap: Map<string, WalletUser>;
  invoices: Invoice[]; accounts: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (inv: Invoice) => void;
}) {
  void users; void accounts;
  const [period, setPeriod] = useState<PeriodKey>({ kind: "preset", preset: "month" });
  const [drill, setDrill] = useState<{ title: string; rows: Tx[] } | null>(null);
  const [openRankings, setOpenRankings] = useState(false);

  // Two universes:
  //  · deposits: money delta>0 tagged as coupon → the coupon top-up itself
  //  · spends:   money delta<0 tagged as coupon → plans bought using coupon
  //              (only the spend rows the bot writes with promo/coupon note).
  const deposits = useMemo(
    () => moneyTxs.filter(t => t.delta > 0 && isCoupon(t)),
    [moneyTxs],
  );
  const spends = useMemo(
    () => moneyTxs.filter(t => t.delta < 0 && isCoupon(t)),
    [moneyTxs],
  );
  const scopedDeposits = useMemo(() => deposits.filter(t => inPeriod(t.ts, period)), [deposits, period]);
  const prevDeposits   = useMemo(() => deposits.filter(t => inPrevious(t.ts, period)), [deposits, period]);
  const scopedSpends   = useMemo(() => spends.filter(t => inPeriod(t.ts, period)),   [spends, period]);

  // enrich a deposit: paid = delta (real cash), pct + saved from note/invoice.
  const enrichDeposit = (t: Tx) => {
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    const paid = t.delta; // for deposits, delta is what actually landed
    const pct  = extractDiscountPct(t);
    let saved  = savedCentsFor(paid, pct);
    if (!saved) saved = extractSavedInline(t);
    return { t, inv, ref, paid, pct, saved, code: extractCouponCode(t) };
  };
  // enrich a spend: paid = |delta|, saved parsed the same way.
  const enrichSpend = (t: Tx) => {
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    const paid = Math.abs(t.delta);
    const pct  = extractDiscountPct(t);
    let saved  = savedCentsFor(paid, pct);
    if (!saved) saved = extractSavedInline(t);
    return { t, inv, ref, paid, pct, saved, code: extractCouponCode(t) };
  };

  const enrichedDepositsAll    = useMemo(() => deposits.map(enrichDeposit),       [deposits, invoices]);
  const enrichedDepositsScoped = useMemo(() => scopedDeposits.map(enrichDeposit), [scopedDeposits, invoices]);
  const enrichedDepositsPrev   = useMemo(() => prevDeposits.map(enrichDeposit),   [prevDeposits, invoices]);
  const enrichedSpendsScoped   = useMemo(() => scopedSpends.map(enrichSpend),     [scopedSpends, invoices]);
  const sumSaved = (arr: { saved: number }[]) => arr.reduce((s, r) => s + r.saved, 0);
  const sumPaid  = (arr: { paid: number  }[]) => arr.reduce((s, r) => s + r.paid, 0);

  // Windowed KPIs
  const uses         = scopedDeposits.length;
  const uniqueUsers  = new Set(scopedDeposits.map(t => t.telegram_id));
  const savedScoped  = sumSaved(enrichedDepositsScoped);
  const paidScoped   = sumPaid(enrichedDepositsScoped);   // net cash IN after coupon
  const grossScoped  = savedScoped + paidScoped;
  const prevUses     = prevDeposits.length;
  const prevSaved    = sumSaved(enrichedDepositsPrev);
  const trend        = prevUses ? Math.round(((uses - prevUses) / prevUses) * 100) : 0;
  const savedTrend   = prevSaved ? Math.round(((savedScoped - prevSaved) / prevSaved) * 100) : 0;

  // Plans bought from coupon-tagged spend
  const plansCount   = scopedSpends.length;
  const plansSpent   = sumPaid(enrichedSpendsScoped); // cash spent on plans (post-coupon)
  const plansSaved   = sumSaved(enrichedSpendsScoped);

  // All-time
  const savedAllTime = sumSaved(enrichedDepositsAll);
  const paidAllTime  = sumPaid(enrichedDepositsAll);
  const grossAllTime = savedAllTime + paidAllTime;
  const usesAllTime  = deposits.length;
  const usersAllTime = new Set(deposits.map(t => t.telegram_id));
  const avgSavedPerUse = uses ? Math.round(savedScoped / uses) : 0;

  // Per-coupon roll-up (windowed) — deposits only, since that's the coupon top-up itself
  const perCoupon = useMemo(() => {
    type Row = { code: string; uses: number; users: Set<string>; saved: number; paid: number; last: string };
    const map = new Map<string, Row>();
    for (const r of enrichedDepositsScoped) {
      const key = r.code || "(unknown code)";
      const row = map.get(key) ?? { code: key, uses: 0, users: new Set(), saved: 0, paid: 0, last: "" };
      row.uses += 1;
      row.users.add(r.t.telegram_id);
      row.saved += r.saved;
      row.paid  += r.paid;
      if (!row.last || r.t.ts > row.last) row.last = r.t.ts;
      map.set(key, row);
    }
    return [...map.values()].sort((a, b) => b.saved - a.saved || b.uses - a.uses);
  }, [enrichedDepositsScoped]);

  // Top users by savings
  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const r of enrichedDepositsScoped) {
      const cur = map.get(r.t.telegram_id) ?? {
        tgId: r.t.telegram_id, balance: userMap.get(r.t.telegram_id)?.moneyCents || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      cur.added += r.saved; // repurposed as saved cents
      cur.used  += r.paid;  // net paid
      if (r.ref) cur.invoices! += 1;
      cur.count += 1;
      if (!cur.last || r.t.ts > cur.last) cur.last = r.t.ts;
      map.set(r.t.telegram_id, cur);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [enrichedDepositsScoped, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={TicketPercent} tone="text-primary bg-primary/10"
        title="Coupon top-up"
        sub="Manual admin top-ups tagged coupon/promo/discount · automated coupon flows credit points/plans, not cash — those live in their own sections"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scopedDeposits, track: "money", userMap }}
        stats={[
          { label: "Coupon uses (window)", value: String(uses),               tone: "text-primary" },
          { label: "Users",                value: String(uniqueUsers.size),   tone: "text-primary" },
          { label: "Discount given",       value: formatMoney(savedScoped),   tone: "text-destructive" },
          { label: "Net cash received",    value: formatMoney(paidScoped),    tone: "text-success" },
          { label: "Would-be gross",       value: formatMoney(grossScoped),   tone: "text-fuchsia-400" },
          { label: "Plans bought after",   value: `${plansCount}× · ${formatMoney(plansSpent)}`, tone: "text-indigo-300" },
        ]} />

      <TrendChart title="Coupon top-up activity" subtitle="Cash landed after coupon discount, in this window"
        rows={scopedDeposits} period={period}
        format={(n) => formatMoney(n)} addedLabel="Net cash in" usedLabel="Discount" />

      <CollapsibleStatGrid title={"Coupon top-up · detailed stats"} subtitle={"Discounted deposits only · real cash lives in Top-up"} defaultOpen={false}>
        <BigStatCard Icon={TicketPercent} tone="text-primary" label="Coupon uses (window)"
          value={String(uses)}
          sub={`${uniqueUsers.size} unique users`}
          trend={trend}
          onClick={() => setDrill({ title: "Coupon top-up uses", rows: scopedDeposits })} />
        <BigStatCard Icon={DollarSign} tone="text-destructive" label="Discount given (window)"
          value={formatMoney(savedScoped)}
          sub={`Avg ${formatMoney(avgSavedPerUse)} / use · all-time ${formatMoney(savedAllTime)}`}
          trend={savedTrend}
          onClick={() => setDrill({ title: "Coupon top-up — with discount", rows: scopedDeposits })} />
        <BigStatCard Icon={PiggyBank} tone="text-success" label="Net cash received"
          value={formatMoney(paidScoped)}
          sub="Real money landed after coupon"
          onClick={() => setDrill({ title: "Coupon top-up — invoiced", rows: scopedDeposits.filter(t => extractInvoiceRef(t)) })} />
        <BigStatCard Icon={BadgeDollarSign} tone="text-fuchsia-400" label="Would-be gross"
          value={formatMoney(grossScoped)}
          sub={`If sold at full price · saved ${formatMoney(savedScoped)}`} />
        <BigStatCard Icon={Layers} tone="text-indigo-300" label="Plans bought after coupon"
          value={`${plansCount}×`}
          sub={`Spent ${formatMoney(plansSpent)} · saved ${formatMoney(plansSaved)}`}
          onClick={() => setDrill({ title: "Plans purchased with coupon-tagged top-up spend", rows: scopedSpends })} />
        <BigStatCard Icon={Users} tone="text-primary" label="Unique users (window)"
          value={String(uniqueUsers.size)} sub={`All-time ${usersAllTime.size} users`}
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={ShoppingBag} tone="text-primary" label="All-time coupon top-ups"
          value={String(usesAllTime)}
          sub={`Discount ${formatMoney(savedAllTime)} · net ${formatMoney(paidAllTime)}`}
          onClick={() => setDrill({ title: "All coupon top-up deposits", rows: deposits })} />
        <BigStatCard Icon={Percent} tone="text-warning" label="Effective discount rate"
          value={`${grossAllTime ? Math.round((savedAllTime / grossAllTime) * 100) : 0}%`}
          sub={`All-time · ${formatMoney(savedAllTime)} off ${formatMoney(grossAllTime)}`} />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="Distinct coupons used"
          value={String(perCoupon.length)} sub="In this window" />
        <BigStatCard Icon={ReceiptText} tone="text-success" label="Invoices linked"
          value={String(enrichedDepositsScoped.filter(r => r.ref).length)}
          sub={`${scopedDeposits.length - enrichedDepositsScoped.filter(r => r.ref).length} without invoice`}
          onClick={() => setDrill({ title: "Coupon top-up with invoice", rows: scopedDeposits.filter(t => extractInvoiceRef(t)) })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="money" userMap={userMap}
          title="Top savers via coupon" onViewAll={() => setOpenRankings(true)} />
        <PerCouponTable rows={perCoupon} />
      </div>

      <CouponUsageTable rows={enrichedDepositsScoped} userMap={userMap}
        onOpenInvoice={onOpenInvoice} label="Every coupon top-up"
        subtitle="Who used which code, when, how much they saved and how much cash actually landed" />

      <CouponUsageTable rows={enrichedSpendsScoped} userMap={userMap}
        onOpenInvoice={onOpenInvoice} label="Plans bought after coupon"
        subtitle="Spend rows tagged with a coupon — the plan bought using the discounted top-up balance" />

      <LedgerCard title="Full coupon top-up ledger" subtitle={`${scopedDeposits.length} deposits`}
        rows={scopedDeposits} track="money" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="money"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Coupon savers · ranked by discount received" rows={rankRows}
        track="money" userMap={userMap} />
    </div>
  );
}

// ── Per-coupon roll-up table ───────────────────────────────────────────────
function PerCouponTable({
  rows,
}: {
  rows: { code: string; uses: number; users: Set<string>; saved: number; paid: number; last: string }[];
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Coupons used on top-up</div>
          <div className="text-xs text-muted-foreground">Per-code roll-up in this window</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[420px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Ticket} title="No coupons used" description="No coupon redemptions landed in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead className="text-right">Uses</TableHead>
                <TableHead className="text-right">Users</TableHead>
                <TableHead className="text-right">Discount</TableHead>
                <TableHead className="text-right">Net cash</TableHead>
                <TableHead>Last used</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.code}>
                  <TableCell className="mono text-xs font-semibold text-primary">{r.code}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.uses}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.users.size}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs text-destructive">{formatMoney(r.saved)}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs text-success">{formatMoney(r.paid)}</TableCell>
                  <TableCell className="mono text-xs">{r.last ? formatDateTime(r.last) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}

// ── Per-use table — shared between deposit and spend log ───────────────────
function CouponUsageTable({
  rows, userMap, onOpenInvoice, label, subtitle,
}: {
  rows: { t: Tx; inv?: Invoice; ref: string | null; paid: number; pct: number; saved: number; code: string | null }[];
  userMap: Map<string, WalletUser>;
  onOpenInvoice: (i: Invoice) => void;
  label: string;
  subtitle: string;
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">{label}</div>
          <div className="text-xs text-muted-foreground">{subtitle}</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[520px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Inbox} title="Nothing in this window" description="Widen the date range to see earlier activity." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Coupon</TableHead>
                <TableHead>Ref / plan</TableHead>
                <TableHead className="text-right">%</TableHead>
                <TableHead className="text-right">Saved</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => {
                const bu = userMap.get(r.t.telegram_id);
                const ref = r.inv?.planName || r.t.note || r.t.ref || "—";
                return (
                  <TableRow key={`${r.t.id}-${r.t.ts}`}>
                    <TableCell className="mono text-xs">{formatDateTime(r.t.ts)}</TableCell>
                    <TableCell>
                      <a href={userProfileLink(r.t.telegram_id)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || r.t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell className="mono text-xs text-primary">{r.code || "—"}</TableCell>
                    <TableCell className="text-xs">{ref}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.pct ? `${r.pct}%` : "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-destructive">{r.saved ? formatMoney(r.saved) : "—"}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-success">{r.paid ? formatMoney(r.paid) : "—"}</TableCell>
                    <TableCell>
                      {r.inv ? (
                        <button onClick={() => onOpenInvoice(r.inv!)}
                          className="text-xs text-primary hover:underline mono">{r.inv.number}</button>
                      ) : <span className="text-xs text-muted-foreground">—</span>}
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