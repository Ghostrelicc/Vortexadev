// Top-up Gift wallet section — real cash top-ups handed out for free
// (admin gifts + redeem-code cash drops) plus every downstream account
// purchase that consumed those gift funds. Merges cleanly with real
// top-up: same visual language, same money math, but everything
// flowing through here is isolated so gifted cash never inflates
// revenue in the main Top-up dashboard.
//
// Merged-spend detection: for each user who ever received a gifted
// top-up we surface their debit rows and mark each as either fully
// covered by the gift balance ("from gift"), fully from real cash
// ("from real top-up"), or mixed. Total gifted / total available /
// total spent from gift / all linked invoices are always visible.

import { useMemo, useState } from "react";
import {
  Gift, DollarSign, ShoppingBag, Users, ReceiptText, ClipboardList, Layers,
  UserCheck, PiggyBank, Ticket, TrendingUp, ArrowDownRight, Blend,
} from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import {
  BigStatCard, DrilldownDialog, LedgerCard, RankingsDialog, RankRow, SectionHeader,
  TopUsersCard, TrendChart, Tx, PeriodKey, inPeriod, inPrevious, isGift, isCoupon,
  isRedeemCode, extractInvoiceRef, userProfileLink, CollapsibleStatGrid,} from "./shared";
import type { WalletUser } from "./shared";

export function TopUpGiftSection({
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

  // ── Universe ────────────────────────────────────────────────────────────
  // Any positive cash movement that came from a gift or redeem code and
  // was not a coupon-discounted purchase (those live in coupon-topup).
  const source = (t: Tx): "gift" | "redeem" | null => {
    if (isCoupon(t)) return null;
    if (isRedeemCode(t)) return "redeem";
    if (isGift(t)) return "gift";
    return null;
  };
  const giftDeposits = useMemo(
    () => moneyTxs.filter(t => t.delta > 0 && source(t) !== null),
    [moneyTxs],
  );
  const scopedDeposits = useMemo(() => giftDeposits.filter(t => inPeriod(t.ts, period)), [giftDeposits, period]);
  const prevDeposits   = useMemo(() => giftDeposits.filter(t => inPrevious(t.ts, period)), [giftDeposits, period]);
  const scopedGifts    = useMemo(() => scopedDeposits.filter(t => source(t) === "gift"),   [scopedDeposits]);
  const scopedRedeems  = useMemo(() => scopedDeposits.filter(t => source(t) === "redeem"), [scopedDeposits]);

  // Recipients — any user who was ever gifted cash.
  const recipientIds = useMemo(() => new Set(giftDeposits.map(t => t.telegram_id)), [giftDeposits]);

  // ── Merged-spend allocation ─────────────────────────────────────────────
  // Walk each recipient's money ledger chronologically and split every debit
  // between "consumed gift" (real cash from the gift bucket) and "consumed
  // real" (their own top-ups). This mirrors how the bot actually eats the
  // balance: gift funds are indistinguishable once merged, but we can
  // reconstruct the allocation from the log.
  type Allocated = {
    t: Tx;
    amount: number;         // |delta| in cents
    fromGift: number;       // cents pulled from the gift bucket
    fromReal: number;       // cents pulled from real top-ups
    kind: "gift-only" | "real-only" | "mixed";
  };
  const allocation = useMemo(() => {
    const debitsByUser = new Map<string, Allocated[]>();
    const byUser = new Map<string, Tx[]>();
    for (const t of moneyTxs) {
      if (!recipientIds.has(t.telegram_id)) continue;
      (byUser.get(t.telegram_id) || byUser.set(t.telegram_id, []).get(t.telegram_id)!).push(t);
    }
    for (const [uid, list] of byUser) {
      list.sort((a, b) => a.ts.localeCompare(b.ts));
      let giftBal = 0;  // remaining gifted cash
      const out: Allocated[] = [];
      for (const t of list) {
        if (t.delta > 0) {
          if (source(t) !== null) giftBal += t.delta;
          continue;
        }
        // debit
        const amount = Math.abs(t.delta);
        const fromGift = Math.min(giftBal, amount);
        const fromReal = amount - fromGift;
        giftBal -= fromGift;
        const kind: Allocated["kind"] =
          fromGift === amount ? "gift-only"
          : fromReal === amount ? "real-only" : "mixed";
        out.push({ t, amount, fromGift, fromReal, kind });
      }
      debitsByUser.set(uid, out);
    }
    return debitsByUser;
  }, [moneyTxs, recipientIds]);
  const flatAllocated = useMemo(
    () => [...allocation.values()].flat().sort((a, b) => b.t.ts.localeCompare(a.t.ts)),
    [allocation],
  );
  const scopedAlloc = useMemo(
    () => flatAllocated.filter(a => inPeriod(a.t.ts, period)),
    [flatAllocated, period],
  );
  const scopedGiftSpend = scopedAlloc.filter(a => a.fromGift > 0);
  const scopedMixed     = scopedAlloc.filter(a => a.kind === "mixed");

  const sumDeposit = (arr: Tx[]) => arr.reduce((s, t) => s + t.delta, 0);
  const giftedScoped     = sumDeposit(scopedGifts);
  const redeemedScoped   = sumDeposit(scopedRedeems);
  const totalGiftedScoped= giftedScoped + redeemedScoped;
  const giftSpentScoped  = scopedGiftSpend.reduce((s, a) => s + a.fromGift, 0);
  const mixedRealScoped  = scopedMixed.reduce((s, a) => s + a.fromReal, 0);
  const uniqueRecipients = new Set(scopedDeposits.map(t => t.telegram_id));
  const prevCount = prevDeposits.length;
  const trend = prevCount ? Math.round(((scopedDeposits.length - prevCount) / prevCount) * 100) : 0;

  // All-time totals
  const totalGiftedAllTime = sumDeposit(giftDeposits);
  const giftedAT   = sumDeposit(giftDeposits.filter(t => source(t) === "gift"));
  const redeemedAT = sumDeposit(giftDeposits.filter(t => source(t) === "redeem"));
  const giftSpentAllTime = flatAllocated.reduce((s, a) => s + a.fromGift, 0);
  const giftAvailable = Math.max(0, totalGiftedAllTime - giftSpentAllTime); // held gift cash
  const recipientsAT = new Set(giftDeposits.map(t => t.telegram_id));

  // Invoices linked to any gift-funded spend row
  const invoicedGiftSpend = scopedGiftSpend.filter(a => extractInvoiceRef(a.t));

  // Rankings — top recipients by gifted cash received
  const rankRows: RankRow[] = useMemo(() => {
    const map = new Map<string, RankRow>();
    for (const t of scopedDeposits) {
      const r = map.get(t.telegram_id) ?? {
        tgId: t.telegram_id, balance: userMap.get(t.telegram_id)?.moneyCents || 0,
        added: 0, used: 0, count: 0, last: "", plans: 0, invoices: 0,
      };
      r.added += t.delta;
      r.count += 1;
      if (!r.last || t.ts > r.last) r.last = t.ts;
      map.set(t.telegram_id, r);
    }
    // fold gift-spend usage
    for (const a of scopedAlloc) {
      const r = map.get(a.t.telegram_id);
      if (!r) continue;
      r.used += a.fromGift;
      if (extractInvoiceRef(a.t)) r.invoices! += 1;
    }
    return [...map.values()].sort((a, b) => b.added - a.added);
  }, [scopedDeposits, scopedAlloc, userMap]);

  return (
    <div className="space-y-4">
      <SectionHeader Icon={Gift} tone="text-fuchsia-400 bg-fuchsia-500/10"
        title="Top-up gifts & redeems"
        sub="Real cash gifted (admin + redeem codes) — merged into real top-up balance, tracked here separately"
        period={period} setPeriod={setPeriod}
        exportRows={{ rows: scopedDeposits, track: "money", userMap }}
        presets={["week", "month", "year"]}
        stats={[
          { label: "Gifted (window)",         value: formatMoney(giftedScoped),       tone: "text-fuchsia-400" },
          { label: "Redeemed (window)",       value: formatMoney(redeemedScoped),     tone: "text-warning" },
          { label: "Total gifted (window)",   value: formatMoney(totalGiftedScoped),  tone: "text-destructive" },
          { label: "Spent from gift",         value: formatMoney(giftSpentScoped),    tone: "text-destructive" },
          { label: "Recipients",              value: String(uniqueRecipients.size),   tone: "text-primary" },
          { label: "Merged (real + gift)",    value: `${scopedMixed.length}× · ${formatMoney(mixedRealScoped)} real`, tone: "text-indigo-300" },
        ]} />

      <div className="grid gap-3 lg:grid-cols-2">
        <TrendChart title="Admin cash gifts" subtitle="Real money gifted by admins in this window"
          rows={scopedGifts} period={period}
          format={(n) => formatMoney(n)} addedLabel="Gifted" usedLabel="Used" />
        <TrendChart title="Redeem codes" subtitle="Cash issued through redeem codes"
          rows={scopedRedeems} period={period}
          format={(n) => formatMoney(n)} addedLabel="Redeemed" usedLabel="Used" />
      </div>

      <CollapsibleStatGrid title={"Gifted top-up · detailed stats"} subtitle={"Admin & redeem cash — merged spend split shown below"} defaultOpen={false}>
        <BigStatCard Icon={Gift} tone="text-fuchsia-400" label="Total gifted (window)"
          value={formatMoney(totalGiftedScoped)}
          sub={`Gift ${formatMoney(giftedScoped)} · Redeem ${formatMoney(redeemedScoped)}`}
          trend={trend}
          onClick={() => setDrill({ title: "All gifted cash top-ups", rows: scopedDeposits })} />
        <BigStatCard Icon={PiggyBank} tone="text-success" label="Total available (all-time held)"
          value={formatMoney(giftAvailable)}
          sub={`Gifted ${formatMoney(totalGiftedAllTime)} − spent ${formatMoney(giftSpentAllTime)}`} />
        <BigStatCard Icon={ArrowDownRight} tone="text-destructive" label="Spent from gift (window)"
          value={formatMoney(giftSpentScoped)}
          sub={`All-time ${formatMoney(giftSpentAllTime)} consumed from gift`}
          onClick={() => setDrill({ title: "Debits paid from gifted top-up", rows: scopedGiftSpend.map(a => a.t) })} />
        <BigStatCard Icon={Blend} tone="text-indigo-300" label="Merged real + gift"
          value={`${scopedMixed.length}×`}
          sub={`Real portion ${formatMoney(mixedRealScoped)} · gift portion ${formatMoney(scopedMixed.reduce((s, a) => s + a.fromGift, 0))}`}
          onClick={() => setDrill({ title: "Mixed-funded purchases (real + gift)", rows: scopedMixed.map(a => a.t) })} />
        <BigStatCard Icon={Gift} tone="text-destructive" label="Admin gifts (window)"
          value={formatMoney(giftedScoped)} sub={`${scopedGifts.length} txns · all-time ${formatMoney(giftedAT)}`}
          onClick={() => setDrill({ title: "Admin cash gifts", rows: scopedGifts })} />
        <BigStatCard Icon={Ticket} tone="text-warning" label="Redeem-code cash (window)"
          value={formatMoney(redeemedScoped)} sub={`${scopedRedeems.length} codes · all-time ${formatMoney(redeemedAT)}`}
          onClick={() => setDrill({ title: "Redeem-code cash drops", rows: scopedRedeems })} />
        <BigStatCard Icon={UserCheck} tone="text-primary" label="Recipients (window)"
          value={String(uniqueRecipients.size)} sub={`All-time ${recipientsAT.size} recipients`}
          onClick={() => setOpenRankings(true)} />
        <BigStatCard Icon={ShoppingBag} tone="text-primary" label="Plans bought from gift"
          value={String(scopedGiftSpend.length)}
          sub={`${formatMoney(giftSpentScoped)} consumed from gifted funds`}
          onClick={() => setDrill({ title: "Plans purchased using gifted top-up", rows: scopedGiftSpend.map(a => a.t) })} />
        <BigStatCard Icon={TrendingUp} tone="text-success" label="All-time gifted"
          value={formatMoney(totalGiftedAllTime)} sub={`${giftDeposits.length} deposits · ${recipientsAT.size} users`}
          onClick={() => setDrill({ title: "All-time gifted top-ups", rows: giftDeposits })} />
        <BigStatCard Icon={Layers} tone="text-fuchsia-300" label="All-time spent from gift"
          value={formatMoney(giftSpentAllTime)} sub="Consumed from the gift bucket ever"
          onClick={() => setDrill({ title: "All debits ever paid from gifted top-up", rows: flatAllocated.filter(a => a.fromGift > 0).map(a => a.t) })} />
        <BigStatCard Icon={ReceiptText} tone="text-primary" label="Invoices linked (window)"
          value={String(invoicedGiftSpend.length)}
          sub={`${scopedGiftSpend.length - invoicedGiftSpend.length} without invoice`}
          onClick={() => setDrill({ title: "Gift-funded spend with invoice", rows: invoicedGiftSpend.map(a => a.t) })} />
        <BigStatCard Icon={ClipboardList} tone="text-lime-300" label="Gift deposits (window)"
          value={String(scopedDeposits.length)}
          sub={`${scopedGifts.length} admin · ${scopedRedeems.length} codes`}
          onClick={() => setDrill({ title: "All gifted deposits in window", rows: scopedDeposits })} />
      </CollapsibleStatGrid>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <TopUsersCard rows={rankRows} track="money" userMap={userMap}
          title="Top cash-gift recipients" onViewAll={() => setOpenRankings(true)} />
        <MergedSpendTable rows={scopedGiftSpend} userMap={userMap}
          findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      </div>

      <LedgerCard title="Full gifted top-up ledger" subtitle={`${scopedDeposits.length} deposits`}
        rows={scopedDeposits} track="money" userMap={userMap}
        findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />

      <DrilldownDialog open={!!drill} onOpenChange={(o) => { if (!o) setDrill(null); }}
        title={drill?.title || ""} rows={drill?.rows || []} track="money"
        userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      <RankingsDialog open={openRankings} onOpenChange={setOpenRankings}
        title="Cash-gift recipients · ranked by gifted amount"
        rows={rankRows} track="money" userMap={userMap} />
    </div>
  );
}

// ── Merged-spend ledger ────────────────────────────────────────────────────
// Every debit by a gift recipient, with the allocation between gift funds
// and real top-up funds. When both are >0 the row is a genuine merged
// purchase; those rows are highlighted so admins can see instantly which
// plans were part-paid from gifted cash.
function MergedSpendTable({
  rows, userMap, findInvoice, onOpenInvoice,
}: {
  rows: { t: Tx; amount: number; fromGift: number; fromReal: number; kind: "gift-only" | "real-only" | "mixed" }[];
  userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Card className="overflow-hidden border-border/60 bg-card/60 backdrop-blur">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">Spend from gifted top-up</div>
          <div className="text-xs text-muted-foreground">
            Every debit that consumed gift cash · merged (real + gift) rows are highlighted
          </div>
        </div>
        <Badge variant="outline" className="text-xs">{rows.length}</Badge>
      </div>
      <div className="max-h-[520px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Gift} title="No gift funds used" description="No gifted balance was spent in the selected window." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card/95 backdrop-blur">
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Plan / ref</TableHead>
                <TableHead className="text-right">From gift</TableHead>
                <TableHead className="text-right">From real</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Invoice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => {
                const bu = userMap.get(r.t.telegram_id);
                const ref = extractInvoiceRef(r.t);
                const inv = ref ? findInvoice(ref) : undefined;
                const cleanNote = (r.t.note || "").replace(/\s*\[gifted=[^\]]*\]\s*/gi, "").replace(/\s*\(gifted=[^)]*\)\s*/gi, "").trim();
                const label = inv?.planName || cleanNote || r.t.ref || "—";
                return (
                  <TableRow key={`${r.t.id}-${r.t.ts}`}
                    className={r.kind === "mixed" ? "bg-indigo-500/5" : undefined}>
                    <TableCell className="mono text-xs">{formatDateTime(r.t.ts)}</TableCell>
                    <TableCell>
                      <a href={userProfileLink(r.t.telegram_id)}
                        className="text-xs text-primary hover:underline">
                        {bu?.telegramName || r.t.telegram_id}
                      </a>
                    </TableCell>
                    <TableCell className="text-xs">{label}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-fuchsia-300">
                      {r.fromGift ? formatMoney(r.fromGift) : "—"}
                    </TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-success">
                      {r.fromReal ? formatMoney(r.fromReal) : "—"}
                    </TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">
                      {formatMoney(r.amount)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline"
                        className={
                          r.kind === "mixed" ? "border-indigo-400/40 text-indigo-300 text-xs" :
                          r.kind === "gift-only" ? "border-fuchsia-400/40 text-fuchsia-300 text-xs" :
                          "border-success/40 text-success text-xs"
                        }>
                        {r.kind === "mixed" ? "Merged" : r.kind === "gift-only" ? "From gift" : "From real"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {inv ? (
                        <button onClick={() => onOpenInvoice(inv)}
                          className="text-xs text-primary hover:underline mono">{inv.number}</button>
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