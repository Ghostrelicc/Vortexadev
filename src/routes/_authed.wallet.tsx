// Wallet — enterprise business dashboard.
// Seven live sections: Top-up, Prepaid, Points, gifted top-up / prepaid and
// coupon top-up / prepaid. Every section reads the same WalletUser shape built
// below, so balances, invoice lookups and account links stay consistent.


import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Wallet, DollarSign, Package, Coins, Gift, TicketPercent, Users, Activity, PiggyBank, TrendingUp, ArrowDownRight,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, formatMoney, type Invoice } from "@/lib/api";
import { InvoiceDialog, PeriodKey, WalletUser } from "@/components/wallet/shared";
import { isGift, isCoupon, isRedeemCode, extractInvoiceRef } from "@/components/wallet/shared";
import { TopUpSection } from "@/components/wallet/top-up-section";
import { PrepaidSection } from "@/components/wallet/prepaid-section";
import { PointsSection } from "@/components/wallet/points-section";
import { PrepaidGiftSection } from "@/components/wallet/prepaid-gift-section";
import { CouponPrepaidSection } from "@/components/wallet/coupon-prepaid-section";
import { CouponTopUpSection } from "@/components/wallet/coupon-topup-section";
import { TopUpGiftSection } from "@/components/wallet/topup-gift-section";
import { WalletSkeleton } from "@/components/skeletons";
import { PageBody, PageHeader, SectionRule } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";


export const Route = createFileRoute("/_authed/wallet")({
  head: () => ({
    meta: [
{ title: "Wallet · Business dashboard — ReignovaX VPN" },
{ name: "description", content: "Enterprise financial dashboard for top-up, prepaid and points wallets." },
{ property: "og:title", content: "Wallet · Business dashboard — ReignovaX VPN" },
{ property: "og:description", content: "Enterprise financial dashboard for top-up, prepaid and points wallets." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
],
  }),
  component: WalletPage,
});

type SectionKey =
  | "topup" | "prepaid" | "points"
  | "gifted-topup" | "gifted-prepaid" | "coupon-topup" | "coupon-prepaid";

const SECTIONS: { key: SectionKey; label: string; sub: string; Icon: any; tone: string; live: boolean }[] = [
  { key: "topup",           label: "Top-up",          sub: "Real cash deposits",       Icon: DollarSign,   tone: "text-success", live: true  },
  { key: "prepaid",         label: "Prepaid",         sub: "Plans bought with cash",   Icon: Package,      tone: "text-primary",  live: true  },
  { key: "points",          label: "Points",          sub: "Referrals · gifts · codes", Icon: Coins,       tone: "text-warning",   live: true  },
  { key: "gifted-topup",    label: "Top-up gifted",   sub: "Admin & redeem cash",      Icon: Gift,         tone: "text-primary", live: true  },
  { key: "gifted-prepaid",  label: "Prepaid gifted",  sub: "Admin & redeem prepaid",   Icon: Gift,         tone: "text-primary",    live: true  },
  { key: "coupon-topup",    label: "Coupon top-up",   sub: "Discounted cash deposits", Icon: TicketPercent, tone: "text-primary",    live: true  },
  { key: "coupon-prepaid",  label: "Coupon prepaid",  sub: "Discounted prepaid buys",  Icon: TicketPercent, tone: "text-primary",   live: true  },
];

function WalletPage() {
  const [section, setSection] = useState<SectionKey>("topup");
  const [invoice, setInvoice] = useState<Invoice | null>(null);

  const { data: summary, isLoading: summaryLoading } = useQuery({ queryKey: ["wallet-summary"], queryFn: () => api.wallet.summary(), refetchInterval: 15000 });

  const { data: botUsers = [] }    = useQuery({ queryKey: ["users-list"],     queryFn: () => api.users.list() });
  const { data: invoices = [] }    = useQuery({ queryKey: ["invoices"],       queryFn: () => api.invoices.list() });
  const { data: moneyTxs = [] }    = useQuery({ queryKey: ["wallet-txns", "money"],   queryFn: () => api.wallet.txns("money"),   refetchInterval: 15000 });
  const { data: prepaidTxs = [] }  = useQuery({ queryKey: ["wallet-txns", "prepaid"], queryFn: () => api.wallet.txns("prepaid"), refetchInterval: 15000 });
  const { data: pointsTxs = [] }   = useQuery({ queryKey: ["wallet-txns", "points"],  queryFn: () => api.wallet.txns("points"),  refetchInterval: 15000 });
  const { data: accounts = [] }    = useQuery({ queryKey: ["accounts"],       queryFn: () => api.accounts.list() });
  const { data: referrals }        = useQuery({ queryKey: ["referrals-overview"], queryFn: () => api.referrals.overview(500) });

  // Merge wallet balances (summary) with display names (bot users) into one
  // WalletUser row per telegram id — every wallet section reads this shape.
  const users: WalletUser[] = useMemo(() => {
    const nameById = new Map<string, string | undefined>(botUsers.map((b: any) => [b.telegramId as string, b.telegramName as string | undefined]));
    return (summary?.users || []).map((u: any) => ({

      telegramId: u.telegramId, telegramName: nameById.get(u.telegramId),
      points: u.points, moneyCents: u.moneyCents, prepaidCount: u.prepaidCount,
    }));
  }, [summary, botUsers]);
  const userMap = useMemo<Map<string, WalletUser>>(
    () => new Map(users.map(u => [u.telegramId, u])), [users]);
  const invoiceIndex = useMemo(() => {
    const m = new Map<string, Invoice>();
    for (const inv of invoices) m.set(inv.number.toUpperCase(), inv);
    return m;
  }, [invoices]);
  const findInvoice = (ref: string) => invoiceIndex.get(ref.toUpperCase());

  if (summaryLoading && !summary) {
    return <WalletSkeleton />;
  }

  return (
    <PageBody>

      <PageHeader icon={Wallet} title="Wallet" />
      <SectionRail section={section} setSection={setSection} />

      {/* Hero — reflects the currently selected section only */}
      <Hero section={section} users={users} moneyTxs={moneyTxs} prepaidTxs={prepaidTxs}
        pointsTxs={pointsTxs} invoices={invoices} findInvoice={findInvoice} />

      {/* Active section */}
      <div className="min-h-[400px]">
        {section === "topup" && (
          <TopUpSection moneyTxs={moneyTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "prepaid" && (
          <PrepaidSection prepaidTxs={prepaidTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "points" && (
          <PointsSection pointsTxs={pointsTxs} users={users} userMap={userMap}
            invoices={invoices} referrals={referrals} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "gifted-prepaid" && (
          <PrepaidGiftSection prepaidTxs={prepaidTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "coupon-prepaid" && (
          <CouponPrepaidSection prepaidTxs={prepaidTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "coupon-topup" && (
          <CouponTopUpSection moneyTxs={moneyTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
        {section === "gifted-topup" && (
          <TopUpGiftSection moneyTxs={moneyTxs} users={users} userMap={userMap}
            invoices={invoices} accounts={accounts}
            findInvoice={findInvoice} onOpenInvoice={setInvoice} />
        )}
      </div>

      <InvoiceDialog invoice={invoice} onClose={() => setInvoice(null)} userMap={userMap} />
    </PageBody>
  );
}

// ─── Hero snapshot ────────────────────────────────────────────────────────
// Purely informational; not a "revenue projection" — only sums real recorded
// transactions and live user balances. No estimated or hypothetical values.
function Hero({ section, users, moneyTxs, prepaidTxs, pointsTxs, findInvoice }: {
  section: SectionKey; users: any[]; moneyTxs: any[]; prepaidTxs: any[]; pointsTxs: any[];
  invoices: Invoice[]; findInvoice: (ref: string) => Invoice | undefined;
}) {
  // Live money balance is derived per-bucket below via FIFO attribution
  // so we don't need a naive aggregate here.

  const totalPrepaid = users.reduce((s, u) => s + (u.prepaidCount || 0), 0);
  const totalPoints  = users.reduce((s, u) => s + (u.points || 0), 0);
  const totalUsers = users.length;
  const totalTxns = moneyTxs.length + prepaidTxs.length + pointsTxs.length;
  const sumPos = (arr: any[]) => arr.filter((t: any) => t.delta > 0).reduce((s: number, t: any) => s + t.delta, 0);
  const sumNeg = (arr: any[]) => arr.filter((t: any) => t.delta < 0).reduce((s: number, t: any) => s + Math.abs(t.delta), 0);

  // Per-source splits so each section owns its own all-time numbers.
  // Real = excludes gifts, coupons, redeem codes, and (for prepaid) point-funded buys.
  const isPointFunded = (t: any) => {
    if (/point/i.test(`${t.kind} ${t.note} ${t.ref}`)) return true;
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    return !!inv && /point/i.test(String(inv.method || ""));
  };
  const isFree = (t: any) => isGift(t) || isRedeemCode(t);

  // ── FIFO money attribution (gifted-first) ─────────────────────────────
  // Debits aren't tagged as real vs gifted on the tx itself. Walk every
  // user's money ledger chronologically, draining the gifted bucket first
  // so we can correctly split "spent from real" vs "spent from gift" and
  // "held real" vs "held gift" for the hero tiles below.
  const moneyAttr = (() => {
    const byUser = new Map<string, any[]>();
    for (const t of moneyTxs) {
      const arr = byUser.get(t.telegram_id);
      if (arr) arr.push(t); else byUser.set(t.telegram_id, [t]);
    }
    let realSpent = 0, giftSpent = 0, realHeld = 0, giftHeld = 0;
    let realAdded = 0, giftAdded = 0;
    for (const [, txs] of byUser) {
      txs.sort((a: any, b: any) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      let gift = 0, real = 0;
      for (const t of txs) {
        if (t.delta >= 0) {
          if (isFree(t) || isCoupon(t)) { gift += t.delta; giftAdded += t.delta; }
          else                          { real += t.delta; realAdded += t.delta; }
        } else {
          let need = -t.delta;
          const fg = Math.min(gift, need); gift -= fg; need -= fg; giftSpent += fg;
          const fr = Math.min(real, need); real -= fr;              realSpent += fr;
        }
      }
      realHeld += real; giftHeld += gift;
    }
    return { realSpent, giftSpent, realHeld, giftHeld, realAdded, giftAdded };
  })();

  // Prepaid buckets (per-unit, no FIFO needed — units are homogeneous)
  const prepaidReal   = prepaidTxs.filter((t: any) => !isFree(t) && !isCoupon(t) && !isPointFunded(t));
  const prepaidGift   = prepaidTxs.filter((t: any) => isFree(t));
  const prepaidCoupon = prepaidTxs.filter((t: any) => isCoupon(t));

  // Money "held now" for a bucket = credits − debits from that bucket only.
  const heldOf = (arr: any[]) => Math.max(0, sumPos(arr) - sumNeg(arr));

  type Tile = { Icon: any; label: string; value: string };
  const tilesBySection: Record<SectionKey, { title: string; tone: string; Icon: any; tiles: Tile[] }> = {
    "topup": {
      title: "Top-up · real cash", tone: "emerald", Icon: DollarSign, tiles: [
        { Icon: TrendingUp,     label: "All-time added", value: formatMoney(moneyAttr.realAdded) },
        { Icon: ArrowDownRight, label: "All-time spent", value: formatMoney(moneyAttr.realSpent) },
        { Icon: PiggyBank,      label: "Held now",       value: formatMoney(moneyAttr.realHeld) },
      ],
    },
    "gifted-topup": {
      title: "Top-up · gifted cash", tone: "fuchsia", Icon: Gift, tiles: [
        { Icon: TrendingUp,     label: "All-time gifted", value: formatMoney(moneyAttr.giftAdded) },
        { Icon: ArrowDownRight, label: "All-time spent",  value: formatMoney(moneyAttr.giftSpent) },
        { Icon: PiggyBank,      label: "Held gift cash",  value: formatMoney(moneyAttr.giftHeld) },
      ],
    },
    "coupon-topup": {
      title: "Top-up · coupon", tone: "sky", Icon: TicketPercent, tiles: [
        { Icon: TrendingUp,     label: "Net after coupon",  value: formatMoney(sumPos(moneyTxs.filter((t: any) => isCoupon(t)))) },
        { Icon: ArrowDownRight, label: "Spent from coupon", value: formatMoney(sumNeg(moneyTxs.filter((t: any) => isCoupon(t)))) },
        { Icon: PiggyBank,      label: "Held (coupon)",     value: formatMoney(heldOf(moneyTxs.filter((t: any) => isCoupon(t)))) },
      ],
    },

    "prepaid": {
      title: "Prepaid · real cash", tone: "indigo", Icon: Package, tiles: [
        { Icon: TrendingUp,     label: "All-time bought",   value: `${sumPos(prepaidReal)}×` },
        { Icon: ArrowDownRight, label: "All-time redeemed", value: `${sumNeg(prepaidReal)}×` },
        // Held for THIS bucket only. Using every user's prepaid balance here
        // double-counted the gifted and coupon units shown in their own tabs.
        { Icon: Package,        label: "Held now",          value: `${Math.min(totalPrepaid, heldOf(prepaidReal))}×` },
      ],
    },

    "gifted-prepaid": {
      title: "Prepaid · gifts & redeems", tone: "pink", Icon: Gift, tiles: [
        { Icon: TrendingUp,     label: "All-time gifted",   value: `${sumPos(prepaidGift)}×` },
        { Icon: ArrowDownRight, label: "All-time redeemed", value: `${sumNeg(prepaidGift)}×` },
        { Icon: Package,        label: "Held (gifted)",     value: `${heldOf(prepaidGift)}×` },
      ],
    },
    "coupon-prepaid": {
      title: "Prepaid · coupon", tone: "cyan", Icon: TicketPercent, tiles: [
        { Icon: TrendingUp,     label: "All-time bought",   value: `${sumPos(prepaidCoupon)}×` },
        { Icon: ArrowDownRight, label: "All-time redeemed", value: `${sumNeg(prepaidCoupon)}×` },
        { Icon: Package,        label: "Held (coupon)",     value: `${heldOf(prepaidCoupon)}×` },
      ],
    },
    "points": {
      title: "Points", tone: "amber", Icon: Coins, tiles: [
        { Icon: TrendingUp,     label: "All-time earned", value: sumPos(pointsTxs).toLocaleString() },
        { Icon: ArrowDownRight, label: "All-time spent",  value: sumNeg(pointsTxs).toLocaleString() },
        { Icon: Coins,          label: "Held now",        value: totalPoints.toLocaleString() },
      ],
    },
  };
  const active = tilesBySection[section];

  return (
    <section className="space-y-5">
      <div>
        <HeroGroup Icon={active.Icon} title={active.title} tone={active.tone} tiles={active.tiles} />
      </div>
      <SectionRule label="All wallets" />
      <div className="grid gap-3 sm:grid-cols-2">
        <HeroTile Icon={Users}    label="Users" value={String(totalUsers)} tone="text-primary" />
        <HeroTile Icon={Activity} label="Total transactions" value={String(totalTxns)} tone="text-primary" />
      </div>
    </section>
  );
}

const TONE_MAP: Record<string, { text: string; border: string; bg: string }> = {
  emerald: { text: "text-success", border: "border-success/30", bg: "bg-success/5" },
  indigo:  { text: "text-success", border: "border-success/30", bg: "bg-success/5" },
  amber:   { text: "text-warning", border: "border-warning/30", bg: "bg-warning/5" },
  fuchsia: { text: "text-info",    border: "border-info/30",    bg: "bg-info/5" },
  pink:    { text: "text-info",    border: "border-info/30",    bg: "bg-info/5" },
  sky:     { text: "text-primary", border: "border-primary/30", bg: "bg-primary/5" },
  cyan:    { text: "text-primary", border: "border-primary/30", bg: "bg-primary/5" },
};
/** Wallet tile tone → stat-tile tone class (dashboard design language). */
function heroTone(tone: keyof typeof TONE_MAP): "primary" | "success" | "warning" | "destructive" | "info" {
  switch (tone) {
    case "emerald":
    case "indigo":
      return "success";
    case "amber":
      return "warning";
    case "fuchsia":
    case "pink":
      return "info";
    default:
      return "primary";
  }
}

function HeroGroup({ Icon, title, tone, tiles }: {
  Icon: any; title: string; tone: keyof typeof TONE_MAP;
  tiles: { Icon: any; label: string; value: string }[];
}) {
  const t = TONE_MAP[tone];
  const tileTone = heroTone(tone);
  return (
    <div className="space-y-4">
      <SectionRule label={title} />
      <div className="grid gap-3 sm:grid-cols-3">
        {tiles.map((tile, i) => (
          <div key={i} className={`tone-${tileTone} stat-tile flex min-w-0 flex-col gap-2 p-4`}>
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[color-mix(in_oklab,var(--tile-tone)_22%,transparent)] bg-[color-mix(in_oklab,var(--tile-tone)_12%,transparent)]"
              >
                <tile.Icon className="h-4 w-4 text-[color:var(--tile-tone)]" />
              </span>
              <span className="truncate text-xs font-medium text-muted-foreground">{tile.label}</span>
            </div>
            <div className="truncate font-mono text-[1.4rem] font-semibold leading-none tabular-nums text-foreground">
              {tile.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function HeroTile({ Icon, label, value, tone }: { Icon: any; label: string; value: string; tone: string }) {
  return (
    <div className="tone-primary stat-tile flex min-w-0 flex-col gap-2 p-4">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_11%,transparent)]"
        >
          <Icon className="h-3.5 w-3.5 text-[color:var(--tile-tone)]" />
        </span>
        <span className="truncate text-caption font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="truncate font-mono text-[1.4rem] font-semibold leading-none tabular-nums text-foreground">{value}</div>
    </div>
  );
}

function ComingSoon({ section }: { section: typeof SECTIONS[number] }) {
  const Icon = section.Icon;
  return (
    <Card className="grid place-items-center gap-3 border-dashed border-border/50 bg-card/40 p-16 text-center">
      <div className={`grid h-14 w-14 place-items-center rounded-2xl border border-border/60 ${section.tone}`}>
        <Icon className="h-7 w-7" />
      </div>
      <div>
        <div className="font-display text-lg font-semibold">{section.label}</div>
        <div className="text-sm text-muted-foreground">{section.sub}</div>
      </div>
      <div className="max-w-md text-xs text-muted-foreground">
        This dedicated wallet dashboard is being built next. It will keep balances, analytics and
        invoices completely separate from real cash top-up and prepaid revenue — no mixing.
      </div>
      <Badge variant="outline" className="mt-2 text-xs">Independent module · shipping next</Badge>
    </Card>
  );
}

// ─── Grouped section rail ─────────────────────────────────────────────────
// Business-first grouping: Real cash (what users paid), Points (loyalty),
// Adjustments (admin gifts & coupon discounts). Keeps 7 sections but reads
// as three coherent columns instead of a flat pill rail.
const RAIL_GROUPS: { title: string; keys: SectionKey[] }[] = [
  { title: "Real cash",   keys: ["topup", "prepaid"] },
  { title: "Loyalty",     keys: ["points"] },
  { title: "Adjustments", keys: ["gifted-topup", "gifted-prepaid", "coupon-topup", "coupon-prepaid"] },
];
function SectionRail({ section, setSection }: {
  section: SectionKey; setSection: (k: SectionKey) => void;
}) {
  const byKey = new Map(SECTIONS.map(s => [s.key, s]));
  return (
    <nav aria-label="Wallet sections" className="border-y border-border py-4">
      <div className="grid gap-3 lg:grid-cols-[auto_1fr_auto] lg:items-stretch">
        {RAIL_GROUPS.map((group, gi) => (
          <div key={group.title} className={`flex flex-col gap-2 ${gi > 0 ? "lg:border-l lg:border-border/50 lg:pl-3" : ""}`}>
            <div className="px-1 text-micro font-medium text-muted-foreground">
              {group.title}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {group.keys.map(k => {
                const s = byKey.get(k);
                if (!s) return null;
                const Icon = s.Icon;
                const active = section === k;
                return (
                  <button key={k} type="button" aria-pressed={active} onClick={() => setSection(k)}
                    className={`group flex h-auto items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150 ${
                      active
                        ? "border-primary/40 bg-primary/[0.08] text-primary"
                        : "border-border/70 bg-card/40 text-muted-foreground hover:border-border hover:bg-muted/40 hover:text-foreground"
                    }`}>
                    <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg border transition-colors ${
                      active
                        ? "border-primary/30 bg-primary/15 text-primary"
                        : `border-border/70 bg-muted/40 ${s.tone}`
                    }`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-caption font-semibold leading-tight">{s.label}</span>
                      <span className="block truncate text-micro font-normal text-muted-foreground/80">{s.sub}</span>
                    </span>
                    {!s.live && <Badge variant="outline" className="ml-1 text-micro">Soon</Badge>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </nav>
  );
}



// Ambient period tick — placeholder so tree-shakers keep the type usable
// when the gifted/coupon sections land.
export type _WalletPeriod = PeriodKey;
