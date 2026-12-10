// Points wallet section — earned from referrals / admin gifts / redeem codes,
// spent on plans. All three sources are tracked as separate breakouts.

import { useMemo, useState } from "react";
import {
  Coins, Sparkles, Users2, Gift, Ticket, Package, ArrowDownRight, Layers, ClipboardList, Trophy,
  CalendarClock, CircleX, AlertTriangle,
} from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, type Invoice, type ReferralOverview, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isGift, isReferral, isRedeemCode,
  extractInvoiceRef, tgLink, periodBounds, previousBounds, PlanExpiryCard,
  userProfileLink, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";

export function PointsSection({
  pointsTxs, users, userMap, invoices, referrals, accounts = [], findInvoice, onOpenInvoice,
}: {
  pointsTxs: Tx[]; users: WalletUser[]; userMap: Map<string, WalletUser>;
  invoices: Invoice[]; referrals?: ReferralOverview; accounts?: Account[];
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (inv: Invoice) => void;
}) {
  const [period, setPeriod] = useState<PeriodKey>({ kind: "preset", preset: "month" });
  const [drill, setDrill] = useState<{ title: string; rows: Tx[] } | null>(null);
  const [openRankings, setOpenRankings] = useState<null | "all" | "referral">(null);

  const scoped = useMemo(() => pointsTxs.filter(t => inPeriod(t.ts, period)), [pointsTxs, period]);
  const prev = useMemo(() => pointsTxs.filter(t => inPrevious(t.ts, period)), [pointsTxs, period]);

  const earned = scoped.filter(t => t.delta > 0);
  const spent  = scoped.filter(t => t.delta < 0);

  // Source breakouts — referral first, then explicit redeem-code, then any
  // remaining admin/gift credits (default bucket for admin_actor credits).
  const referralPts = earned.filter(isReferral);
  const redeemPts   = earned.filter(t => !isReferral(t) && isRedeemCode(t));
  const giftPts     = earned.filter(t => !isReferral(t) && !isRedeemCode(t) && isGift(t));

  const totalEarned = earned.reduce((s, t) => s + t.delta, 0);
  const totalSpent  = spent.reduce((s, t) => s + Math.abs(t.delta), 0);
  const prevEarned  = prev.filter(t => t.delta > 0).reduce((s, t) => s + t.delta, 0);
  const trend = prevEarned ? Math.round(((totalEarned - prevEarned) / prevEarned) * 100) : 0;

  const currentBalance = users.reduce((s, u) => s + (u.points || 0), 0);
  const planPurchases = spent.filter(t => !!extractInvoiceRef(t));
  const uniqueUsers = new Set(scoped.map(t => t.telegram_id));
  const invoicesInScope = invoices.filter(i => inPeriod(i.issuedAt, period) && /point/i.test(i.method || ""));

  // Point-funded plans → expiry analytics. Plan is "point-funded" when its
  // invoice.method mentions points; we then match those invoices back to
  // accounts by telegramId + planId to bucket by expiresAt.
  const isMonthPreset = period.kind === "preset" && period.preset === "month";
  const [winStart, winEnd] = periodBounds(period);
  const [prevStart, prevEnd] = previousBounds(period);
  const nowMs = Date.now();
  const pointInvoices = useMemo(
    () => invoices.filter(i => /point/i.test(i.method || "")),
    [invoices],
  );
  const pointAccounts = useMemo(() => {
    // Map every point-funded invoice → { telegramId, planId }. The invoice
    // row exposes planId directly (see /invoices in main.py), so match on
    // planId ↔ planId (NOT planName, which is a display string and does not
    // equal an account.planId).
    const keys = new Set(
      pointInvoices
        .map(i => `${i.telegramId || ""}::${(i as { planId?: string }).planId || ""}`)
        .filter(k => !k.endsWith("::"))
    );
    const owners = new Set(pointInvoices.map(i => i.telegramId).filter(Boolean));
    return accounts.filter(a => {
      const byPlan = keys.has(`${a.telegramId || ""}::${a.planId || ""}`);
      // byOwner is only a safety net when the invoice row has no planId at all.
      const byOwner = keys.size === 0 && owners.has(a.telegramId || "");
      return byPlan || byOwner;
    });
  }, [pointInvoices, accounts]);
  const expiryInWindow = pointAccounts.filter(a => {
    const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return ms >= winStart && ms <= winEnd;
  });
  const expiringInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() > nowMs);
  const expiredInWindow = expiryInWindow.filter(a => new Date(a.expiresAt).getTime() <= nowMs);
  const churnAccounts = pointAccounts.filter(a => {
    const created = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const exp = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return created >= prevStart && created <= prevEnd && exp >= winStart && exp <= winEnd;
  });
  const churnUsers = new Set(churnAccounts.map(a => a.telegramId).filter(Boolean) as string[]);

  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const t of scoped) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id, balance: userMap.get(t.telegram_id)?.points || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
        extra: { referral: 0, gift: 0, redeem: 0 },
      };
      if (t.delta > 0) {
        r.added += t.delta;
        if (isReferral(t)) r.extra!.referral += t.delta;
        else if (isRedeemCode(t)) r.extra!.redeem += t.delta;
        else if (isGift(t)) r.extra!.gift += t.delta;
      } else {
        r.used += Math.abs(t.delta);
        if (extractInvoiceRef(t)) { r.plans! += 1; r.invoices! += 1; }
      }
      r.count += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      map.set(t.telegram_id, r);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [scoped, userMap]);

  // Referral leaderboard — cross-references the referrals endpoint for
  // authoritative counts; falls back to tx-inferred figures otherwise.
  const referrerRank: RankRow[] = useMemo(() => {
    if (referrals?.topReferrers?.length) {
      return referrals.topReferrers.map(r => ({
        tgId: r.telegramId, balance: userMap.get(r.telegramId)?.points || 0,
        added: r.pointsEarned, used: 0, count: r.referralsCount, last: r.joinedAt, plans: 0, invoices: 0,
        extra: { referrals: r.referralsCount },
      }));
    }
    const map = new Map<string, RankRow>();
    for (const t of referralPts) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id, balance: userMap.get(t.telegram_id)?.points || 0,
        added: 0, used: 0, count: 0, last: "", extra: { referrals: 0 },
      };
      r.added += t.delta; r.count += 1; r.extra!.referrals += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      map.set(t.telegram_id, r);
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [referrals, referralPts, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={Coins} tone="text-warning bg-warning/10"
        title="Points wallet" sub="Referrals · admin gifts · redeem codes · plan payments"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scoped, track: "points", userMap }}
        stats={[
          { label: "Points earned",   value: totalEarned.toLocaleString(),                             tone: "text-warning" },
          { label: "Points spent",    value: totalSpent.toLocaleString(),                              tone: "text-destructive" },
          { label: "Referral pts",    value: referralPts.reduce((s, t) => s + t.delta, 0).toLocaleString(), tone: "text-success" },
          { label: "Gift pts",        value: giftPts.reduce((s, t) => s + t.delta, 0).toLocaleString(),     tone: "text-fuchsia-400" },
          { label: "Redeem pts",      value: redeemPts.reduce((s, t) => s + t.delta, 0).toLocaleString(),   tone: "text-primary" },
          { label: "Held now",        value: currentBalance.toLocaleString(),                          tone: "text-warning" },
        ]} />

      <TrendChart title="Points flow" subtitle="Earned vs spent in the selected window"
        rows={scoped} period={period}
        format={(n) => `${n.toLocaleString()} pts`}
        addedLabel="Earned" usedLabel="Spent"
        accounts={pointAccounts} accountsLabel="Plans bought" />

      {isMonthPreset && churnAccounts.length > 0 && (
        <Card className="border-warning/40 bg-warning/5 p-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-warning/15 p-2 text-warning"><AlertTriangle className="h-5 w-5" /></div>
            <div className="flex-1">
              <div className="font-display text-sm font-semibold text-warning">
                Point-funded plans bought last month · expired this month
              </div>
              <div className="mt-0.5 text-xs text-warning/80">
                {churnAccounts.length} plan{churnAccounts.length === 1 ? "" : "s"} across {churnUsers.size} user{churnUsers.size === 1 ? "" : "s"} ended
                inside the current window — nudge for renewal.
              </div>
            </div>
          </div>
        </Card>
      )}

      <CollapsibleStatGrid title={"Points · detailed stats"} subtitle={"Referral & bonus points — earned, spent, redeemed"} defaultOpen={false}>
        <BigStatCard Icon={Sparkles} tone="text-warning" label="Total points earned"
          value={totalEarned.toLocaleString()} sub={`${earned.length} credits`} trend={trend}
          onClick={() => setDrill({ title: "Points earned", rows: earned })} />
        <BigStatCard Icon={Layers} tone="text-warning" label="Available points"
          value={currentBalance.toLocaleString()} sub={`${users.filter(u => (u.points || 0) > 0).length} users hold points`}
          onClick={() => setOpenRankings("all")} />
        <BigStatCard Icon={ArrowDownRight} tone="text-destructive" label="Used points"
          value={totalSpent.toLocaleString()} sub={`${spent.length} spends`}
          onClick={() => setDrill({ title: "Points spent", rows: spent })} />
        <BigStatCard Icon={Users2} tone="text-success" label="Referral points"
          value={referralPts.reduce((s, t) => s + t.delta, 0).toLocaleString()}
          sub={`${referralPts.length} referral credits`}
          onClick={() => setDrill({ title: "Referral point credits", rows: referralPts })} />
        <BigStatCard Icon={Gift} tone="text-fuchsia-400" label="Admin gift points"
          value={giftPts.reduce((s, t) => s + t.delta, 0).toLocaleString()}
          sub={`${giftPts.length} gifts`}
          onClick={() => setDrill({ title: "Admin gift points", rows: giftPts })} />
        <BigStatCard Icon={Ticket} tone="text-primary" label="Redeem code points"
          value={redeemPts.reduce((s, t) => s + t.delta, 0).toLocaleString()}
          sub={`${redeemPts.length} redemptions`}
          onClick={() => setDrill({ title: "Redeem-code point credits", rows: redeemPts })} />
        <BigStatCard Icon={Package} tone="text-indigo-400" label="Plans purchased with points"
          value={String(planPurchases.length)} sub="With linked invoice"
          onClick={() => setDrill({ title: "Plans paid with points", rows: planPurchases })} />
        <BigStatCard Icon={Users2} tone="text-primary" label="Total users"
          value={String(uniqueUsers.size)} sub="With point activity"
          onClick={() => setOpenRankings("all")} />
        <BigStatCard Icon={ClipboardList} tone="text-primary" label="Total transactions"
          value={String(scoped.length)} sub={`${invoicesInScope.length} invoices generated`}
          onClick={() => setDrill({ title: "All point transactions", rows: scoped })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-2">
        <TopUsersCard rows={rankRows} track="points" userMap={userMap}
          title="Top point holders" onViewAll={() => setOpenRankings("all")} />
        <TopUsersCard rows={referrerRank} track="points" userMap={userMap}
          title="Top referrers" onViewAll={() => setOpenRankings("referral")} />
      </div>

      <PointsPlansTable rows={planPurchases} userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <LedgerCard title="Full points ledger" subtitle={`${scoped.length} rows in this window`}
        rows={scoped} track="points" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <PlanExpiryCard title="Point-funded plans — expiry log"
        subtitle="Plans paid with points · switch tabs for active / expiring / expired"
        accounts={pointAccounts} period={period} userMap={userMap} monthOnly />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="points"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings === "all"} onOpenChange={(o) => setOpenRankings(o ? "all" : null)}
        title="Points rankings" rows={rankRows} track="points" userMap={userMap}
        extraColumns={[
          { key: "referral", label: "Referral" },
          { key: "gift", label: "Gift" },
          { key: "redeem", label: "Redeem" },
        ]} />
      <RankingsDialog open={openRankings === "referral"} onOpenChange={(o) => setOpenRankings(o ? "referral" : null)}
        title="Referrer leaderboard" rows={referrerRank} track="points" userMap={userMap}
        extraColumns={[{ key: "referrals", label: "Referrals" }]} />
    </div>
  );
}

function PointsPlansTable({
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
          <div className="font-display text-sm font-semibold">Plans purchased using points</div>
          <div className="text-xs text-muted-foreground">Every invoice shows payment method as Points</div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[380px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Coins} title="No point-funded purchases" description="Nothing was paid for with points in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Points spent</TableHead>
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
                    <TableCell className="mono text-right tabular-nums text-xs text-warning">{Math.abs(t.delta).toLocaleString()}</TableCell>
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
