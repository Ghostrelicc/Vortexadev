// Coupon Prepaid wallet section — prepaid plans purchased where the buyer
// applied a discount coupon. Isolated from real-money prepaid so the coupon
// discount never disappears silently from revenue metrics.
//
// Discount amount is best-effort: we parse "(NN% off …)" from the tx note
// (that's the format bot writes when a plan_discount coupon is redeemed) and
// derive saved cents from the linked invoice as
//     saved = paid * pct / (100 - pct)
// When the % isn't parseable we fall back to 0 for the saved column but still
// count the row as a coupon use.

import { useMemo, useState } from "react";
import {
  TicketPercent, Users, ReceiptText, ClipboardList, Layers, DollarSign,
  ShoppingBag, Percent, PiggyBank, BadgeDollarSign,
} from "lucide-react";
import { Ticket } from "lucide-react";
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

// ── Coupon parsing ─────────────────────────────────────────────────────────
// Try to pull the coupon code (`promo:XYZ` / `coupon:XYZ`) and the discount
// percent (`(NN% off …)`) out of a transaction's note/ref.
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
// Saved cents from an invoice.paid + pct discount:
//   original = paid / (1 - pct/100)  →  saved = paid * pct / (100 - pct)
function savedCentsFor(paidCents: number, pct: number): number {
  if (!paidCents || !pct) return 0;
  return Math.round((paidCents * pct) / (100 - pct));
}

export function CouponPrepaidSection({
  prepaidTxs, users, userMap, invoices, accounts, findInvoice, onOpenInvoice,
}: {
  prepaidTxs: Tx[]; users: WalletUser[]; userMap: Map<string, WalletUser>;
  invoices: Invoice[]; accounts: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (inv: Invoice) => void;
}) {
  void users; void invoices;
  const [period, setPeriod] = useState<PeriodKey>({ kind: "preset", preset: "month" });
  const [drill, setDrill] = useState<{ title: string; rows: Tx[] } | null>(null);
  const [openRankings, setOpenRankings] = useState(false);

  // Coupon-prepaid universe: prepaid credits (delta>0) tagged as a coupon.
  const pool = useMemo(
    () => prepaidTxs.filter(t => t.delta > 0 && isCoupon(t)),
    [prepaidTxs],
  );
  const scoped = useMemo(() => pool.filter(t => inPeriod(t.ts, period)), [pool, period]);
  const prev   = useMemo(() => pool.filter(t => inPrevious(t.ts, period)), [pool, period]);

  // ── Money math ──────────────────────────────────────────────────────────
  // For each row: paid (from linked invoice), discount pct (parsed), saved.
  const enrich = (t: Tx) => {
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    const paid = inv?.amountCents ?? 0;
    const pct  = extractDiscountPct(t);
    const saved = savedCentsFor(paid, pct);
    return { t, inv, ref, paid, pct, saved, code: extractCouponCode(t) };
  };
  const enrichedAll    = useMemo(() => pool.map(enrich),   [pool, invoices]);
  const enrichedScoped = useMemo(() => scoped.map(enrich), [scoped, invoices]);
  const enrichedPrev   = useMemo(() => prev.map(enrich),   [prev, invoices]);
  const sumSaved = (arr: { saved: number }[]) => arr.reduce((s, r) => s + r.saved, 0);
  const sumPaid  = (arr: { paid: number  }[]) => arr.reduce((s, r) => s + r.paid, 0);

  const uses         = scoped.length;
  const uniqueUsers  = new Set(scoped.map(t => t.telegram_id));
  const plansSold    = scoped.reduce((s, t) => s + t.delta, 0);
  const savedScoped  = sumSaved(enrichedScoped);
  const paidScoped   = sumPaid(enrichedScoped);
  const grossScoped  = savedScoped + paidScoped;              // "would-be" pre-discount
  const netScoped    = paidScoped;                             // real money in the door
  const prevUses     = prev.length;
  const prevSaved    = sumSaved(enrichedPrev);
  const trend        = prevUses ? Math.round(((uses - prevUses) / prevUses) * 100) : 0;
  const savedTrend   = prevSaved ? Math.round(((savedScoped - prevSaved) / prevSaved) * 100) : 0;

  const savedAllTime = sumSaved(enrichedAll);
  const paidAllTime  = sumPaid(enrichedAll);
  const grossAllTime = savedAllTime + paidAllTime;
  const usesAllTime  = pool.length;
  const usersAllTime = new Set(pool.map(t => t.telegram_id));
  const avgSavedPerUse = uses ? Math.round(savedScoped / uses) : 0;

  // Per-coupon roll-up (windowed).
  const perCoupon = useMemo(() => {
    type Row = { code: string; uses: number; users: Set<string>; saved: number; paid: number; plans: number; last: string };
    const map = new Map<string, Row>();
    for (const r of enrichedScoped) {
      const key = r.code || "(unknown code)";
      const row = map.get(key) ?? { code: key, uses: 0, users: new Set(), saved: 0, paid: 0, plans: 0, last: "" };
      row.uses += 1;
      row.users.add(r.t.telegram_id);
      row.saved += r.saved;
      row.paid  += r.paid;
      row.plans += r.t.delta;
      if (!row.last || r.t.ts > row.last) row.last = r.t.ts;
      map.set(key, row);
    }
    return [...map.values()].sort((a, b) => b.saved - a.saved || b.uses - a.uses);
  }, [enrichedScoped]);

  // Top users by savings.
  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const r of enrichedScoped) {
      const cur = map.get(r.t.telegram_id) ?? {
        tgId: r.t.telegram_id, balance: userMap.get(r.t.telegram_id)?.prepaidCount || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      cur.added += r.saved;              // "added" column repurposed as saved cents
      cur.plans! += r.t.delta;
      if (r.ref) cur.invoices! += 1;
      cur.count += 1;
      if (!cur.last || r.t.ts > cur.last) cur.last = r.t.ts;
      map.set(r.t.telegram_id, cur);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [enrichedScoped, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={TicketPercent} tone="text-primary bg-primary/10"
        title="Coupon prepaid"
        sub="Prepaid plans purchased with a discount coupon · discount subtracted from prepaid revenue"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scoped, track: "prepaid", userMap }}
        stats={[
          { label: "Coupon uses (window)", value: String(uses),               tone: "text-primary" },
          { label: "Plans sold",           value: `${plansSold}×`,            tone: "text-indigo-300" },
          { label: "Users",                value: String(uniqueUsers.size),   tone: "text-primary" },
          { label: "Discount given",       value: formatMoney(savedScoped),   tone: "text-destructive" },
          { label: "Net earned",           value: formatMoney(netScoped),     tone: "text-success" },
          { label: "Would-be gross",       value: formatMoney(grossScoped),   tone: "text-fuchsia-400" },
        ]} />

      <TrendChart title="Coupon prepaid activity" subtitle="Coupon-discounted prepaid plans purchased in this window"
        rows={scoped} period={period}
        format={(n) => `${n}×`} addedLabel="Coupon buys" usedLabel="Plans" />

      <CollapsibleStatGrid title={"Coupon prepaid · detailed stats"} subtitle={"Discounted prepaid buys only · real prepaid revenue lives in Prepaid"} defaultOpen={false}>
        <BigStatCard Icon={TicketPercent} tone="text-primary" label="Coupon uses (window)"
          value={String(uses)}
          sub={`${uniqueUsers.size} unique users · ${plansSold}× plans`}
          trend={trend}
          onClick={() => setDrill({ title: "Coupon prepaid uses", rows: scoped })} />
        <BigStatCard Icon={DollarSign} tone="text-destructive" label="Discount given (window)"
          value={formatMoney(savedScoped)}
          sub={`Avg ${formatMoney(avgSavedPerUse)} / use · all-time ${formatMoney(savedAllTime)}`}
          trend={savedTrend}
          onClick={() => setDrill({ title: "Coupon prepaid — with discount", rows: scoped })} />
        <BigStatCard Icon={PiggyBank} tone="text-success" label="Net prepaid earned"
          value={formatMoney(netScoped)}
          sub="Real cash received after coupon discount"
          onClick={() => setDrill({ title: "Coupon prepaid — invoiced", rows: scoped.filter(t => extractInvoiceRef(t)) })} />
        <BigStatCard Icon={BadgeDollarSign} tone="text-fuchsia-400" label="Would-be gross"
          value={formatMoney(grossScoped)}
          sub={`If sold at full price · saved ${formatMoney(savedScoped)}`} />
        <BigStatCard Icon={Layers} tone="text-indigo-300" label="Plans sold with coupon"
          value={`${plansSold}×`} sub="Sum of coupon-prepaid credits"
          onClick={() => setDrill({ title: "Plans sold via coupon", rows: scoped })} />
        <BigStatCard Icon={Users} tone="text-primary" label="Unique users (window)"
          value={String(uniqueUsers.size)} sub={`All-time ${usersAllTime.size} users`}
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={ShoppingBag} tone="text-primary" label="All-time coupon uses"
          value={String(usesAllTime)}
          sub={`Discount ${formatMoney(savedAllTime)} · net ${formatMoney(paidAllTime)}`}
          onClick={() => setDrill({ title: "All coupon-prepaid uses", rows: pool })} />
        <BigStatCard Icon={Percent} tone="text-warning" label="Effective discount rate"
          value={`${grossAllTime ? Math.round((savedAllTime / grossAllTime) * 100) : 0}%`}
          sub={`All-time · ${formatMoney(savedAllTime)} off ${formatMoney(grossAllTime)}`} />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="Distinct coupons used"
          value={String(perCoupon.length)} sub="In this window" />
        <BigStatCard Icon={ReceiptText} tone="text-success" label="Invoices linked"
          value={String(enrichedScoped.filter(r => r.ref).length)}
          sub={`${scoped.length - enrichedScoped.filter(r => r.ref).length} without invoice`}
          onClick={() => setDrill({ title: "Coupon prepaid with invoice", rows: scoped.filter(t => extractInvoiceRef(t)) })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="prepaid" userMap={userMap}
          title="Top savers via coupon" onViewAll={() => setOpenRankings(true)} />
        <PerCouponTable rows={perCoupon} />
      </div>

      <CouponUsageTable rows={enrichedScoped} userMap={userMap}
        onOpenInvoice={onOpenInvoice} />

      <LedgerCard title="Full coupon-prepaid ledger" subtitle={`${scoped.length} rows`}
        rows={scoped} track="prepaid" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="prepaid"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Coupon savers · ranked by discount received" rows={rankRows}
        track="prepaid" userMap={userMap} />
    </div>
  );
}

// ── Per-coupon roll-up table ───────────────────────────────────────────────
function PerCouponTable({
  rows,
}: {
  rows: { code: string; uses: number; users: Set<string>; saved: number; paid: number; plans: number; last: string }[];
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Coupons used on prepaid</div>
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
                <TableHead className="text-right">Plans</TableHead>
                <TableHead className="text-right">Discount</TableHead>
                <TableHead className="text-right">Net paid</TableHead>
                <TableHead>Last used</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.code}>
                  <TableCell className="mono text-xs font-semibold text-primary">{r.code}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.uses}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.users.size}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.plans}×</TableCell>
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

// ── Per-use table — when, where, who, how much saved ───────────────────────
function CouponUsageTable({
  rows, userMap, onOpenInvoice,
}: {
  rows: { t: Tx; inv?: Invoice; ref: string | null; paid: number; pct: number; saved: number; code: string | null }[];
  userMap: Map<string, WalletUser>;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Every coupon use on prepaid</div>
          <div className="text-xs text-muted-foreground">Who used which code, when, on which plan, and how much they saved</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[520px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Ticket} title="No coupon uses" description="No coupon was applied to a purchase in this window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Coupon</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">%</TableHead>
                <TableHead className="text-right">Saved</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => {
                const bu = userMap.get(r.t.telegram_id);
                const plan = r.inv?.planName || r.t.note || r.t.ref || "—";
                return (
                  <TableRow key={`${r.t.id}-${r.t.ts}`}>
                    <TableCell className="mono text-xs">{formatDateTime(r.t.ts)}</TableCell>
                    <TableCell>
                      <a href={userProfileLink(r.t.telegram_id)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || r.t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell className="mono text-xs text-primary">{r.code || "—"}</TableCell>
                    <TableCell className="text-xs">{plan}</TableCell>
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