// Bot Users — expanded per-user detail panel (drawer).
// Moved verbatim out of src/routes/_authed.users.tsx (see REDESIGN-AUDIT.md §3).
// Presentation-only extraction: exported ExpandedUser is the drawer entry point,
// the rest are its private support components/helpers.
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, Suspense } from "react";
import { CountryFlag } from "@/components/ui/country-flag";
import { toast } from "sonner";
import { api, formatBytes, formatDate, formatDateTime, formatMoney } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { UserAutomationCard } from "@/components/user-automation-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Users as UsersIcon,
  Search,
  Gift,
  Coins,
  Copy,
  ChevronDown,
  Package,
  RotateCcw,
  Send,
  Clock,
  ArrowUp,
  Download,
  Banknote,
  Ticket,
  TicketPercent,
  Sparkles,
  TrendingDown,
  TrendingUp,
  CircleDot,
  MoreHorizontal,
  Minus,
  Plus,
  FileText,
  Mail,
  ExternalLink,
  MessageSquare,
  UserPlus,
  ShieldCheck,
} from "lucide-react";
import { Activity, Inbox } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import type { BotUser, Account, Plan, GiftRedemption } from "@/lib/api";
import { nodeForKey, countryName } from "@/lib/nodes-store";
import { EMPTY_WALLET, tgHref, tgUsername, initials } from "@/components/users/shared";
import type { WalletTxn, PerUserWallet } from "@/components/users/shared";

export function ExpandedUser({
  u,
  accts,
  pays,
  w,
  red,
  referred,
  referrer,
  onOpenUser,
  planNameById,
  onCopy,
  onGrant,
  onDm,
  onInvoice,
  onQuickGrant,
  quickPending,
  onResetTrial,
  resetting,
}: {
  u: BotUser;
  accts: Account[];
  pays: any[];
  w: PerUserWallet;
  red: { coupons: GiftRedemption[]; giftPoints: GiftRedemption[] };
  referred: BotUser[];
  referrer: BotUser | null;
  onOpenUser: (tgId: string) => void;
  planNameById: Map<string, string>;
  onCopy: (s: string, label?: string) => void;
  onGrant: (
    u: BotUser,
    t: "points" | "money" | "prepaid",
    mode?: "add" | "deduct",
    moneyScope?: "any" | "real" | "gifted",
    reasonOverride?: string,
  ) => void;

  onDm: (u: BotUser) => void;
  onInvoice: (orderId: string) => void;
  onQuickGrant: (u: BotUser, t: "points" | "money", mode: "add" | "deduct", amount: number) => void;
  quickPending: boolean;
  onResetTrial: () => void;
  resetting: boolean;
}) {
  const qc = useQueryClient();
  // Split the (previously endless) user dashboard into scoped sections so the
  // admin can jump straight to what they need instead of scrolling past every
  // analytics block. Persisted per-user so re-opening a card stays put.
  type UserSec =
    "overview" | "insights" | "accounts" | "money" | "rewards" | "activity" | "automation";
  const USER_SECS = [
    "overview",
    "insights",
    "accounts",
    "money",
    "rewards",
    "activity",
    "automation",
  ] as const;
  const secKey = `grvpn.userSec.v1.${u.telegramId}`;
  const [sec, setSec] = useState<UserSec>(() => {
    if (typeof window === "undefined") return "overview";
    const v = window.localStorage.getItem(secKey);
    return (USER_SECS as readonly string[]).includes(v ?? "") ? (v as UserSec) : "overview";
  });
  useEffect(() => {
    if (typeof window !== "undefined") window.localStorage.setItem(secKey, sec);
  }, [sec, secKey]);
  const activityQ = useQuery({
    queryKey: ["user-activity", u.telegramId],
    queryFn: () => api.users.activity(u.telegramId),
    enabled: !!u.telegramId,
    retry: 1,
  });
  const deletedAccts: any[] = ((activityQ.data as any)?.deletedAccounts ?? []) as any[];
  const quickCancel = useMutation({
    mutationFn: (aid: string) =>
      (api.accounts as any).cancelPrepaid(aid, {
        refund: true,
        reason: "Cancelled from activity log",
      }),
    onSuccess: (res: any) => {
      toast.success(res.refunded ? "Cancelled — 1 prepaid credit refunded" : "Cancelled");

      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["wallet-txns-all"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      qc.invalidateQueries({ queryKey: ["user-activity", u.telegramId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  // --- Derived analytics ---
  const online = accts.reduce((s, a) => s + (a.online || 0), 0);
  const usage = accts.reduce((s, a) => s + (a.usedBytes || 0), 0);
  const activeCount = accts.filter((a) => a.status === "active" || a.status === "trial").length;
  const expiredCount = accts.filter((a) => a.status === "expired").length;
  const trialCount = accts.filter((a) => a.status === "trial" || a.trial).length;
  const isGrace = (a: Account) =>
    a.status === "suspended" && String(a.note || "").startsWith("grace_until:");
  const isLimited = (a: Account) =>
    a.status === "suspended" && String(a.note || "").startsWith("daily_quota_locked:");
  const suspendedCount = accts.filter(
    (a) => a.status === "suspended" && !isGrace(a) && !isLimited(a),
  ).length;
  const limitedCount = accts.filter(isLimited).length;
  const graceAccts = accts.filter(isGrace);
  const graceCount = graceAccts.length;
  const graceSoonest = graceAccts.reduce<string | null>((min, a) => {
    const d = String(a.note || "").split(":", 2)[1] || "";
    if (!d) return min;
    return !min || d < min ? d : min;
  }, null);
  // Gifted prepaid credit tracking (for revoke-unused-gift button)
  const giftedPrepaidTotal = w.txns
    .filter(
      (t) =>
        t.track === "prepaid" &&
        t.delta > 0 &&
        ((t.kind || "").toLowerCase() === "gift" || !!t.admin_actor),
    )
    .reduce((s, t) => s + t.delta, 0);
  const giftedPrepaidRevoked = w.txns
    .filter((t) => t.track === "prepaid" && t.delta < 0 && !!t.admin_actor)
    .reduce((s, t) => s + Math.abs(t.delta), 0);
  const giftedPrepaidActivated = w.txns
    .filter((t) => t.track === "prepaid" && t.delta < 0 && !t.admin_actor)
    .reduce((s, t) => s + Math.abs(t.delta), 0);
  const giftHeldUnused = Math.max(
    0,
    giftedPrepaidTotal - giftedPrepaidRevoked - giftedPrepaidActivated,
  );
  // Gifted prepaid orders (admin gift) must NOT count as real income.

  const isGiftedPrepaid = (p: any) => /admin prepaid gift/i.test(p.note || "");
  const realPays = pays.filter((p) => !isGiftedPrepaid(p));
  const cashSpent = realPays.reduce((s, p) => s + p.amountCents, 0);
  const realNetCents = Math.max(0, cashSpent - w.discountTopupCents);
  const acctValue = cashSpent;

  const bySource = {
    topup: pays.filter((p) => p.paidWith === "topup").length,
    gift: pays.filter((p) => p.paidWith === "gift").length,
    prepaid: pays.filter((p) => p.paidWith === "prepaid").length,
    points: pays.filter((p) => p.paidWith === "points").length,
    other: pays.filter((p) => !p.paidWith || p.paidWith === "manual").length,
  };
  const giftSpendOnAccts = pays
    .filter((p) => p.paidWith === "gift")
    .reduce((s, p) => s + p.amountCents, 0);

  const monthlyAccounts = monthlyBuckets(accts.map((a) => a.createdAt));
  const monthlyTopupBuys = monthlyBuckets(
    w.txns
      .filter((t) => t.track === "money" && (t.kind || "").toLowerCase() === "topup")
      .map((t) => t.ts),
  );
  const monthlyPrepaidBuys = monthlyBuckets(
    w.txns
      .filter(
        (t) => t.track === "prepaid" && t.delta > 0 && (t.kind || "").toLowerCase() === "topup",
      )
      .map((t) => t.ts),
  );
  const monthlyPointsIn = monthlyBuckets(
    w.txns.filter((t) => t.track === "points" && t.delta > 0).map((t) => t.ts),
  );

  // Drills
  const [drill, setDrill] = useState<null | {
    title: string;
    sub?: string;
    rows: WalletTxn[];
    payments?: any[];
  }>(null);
  const openDrill = (title: string, filter: (t: WalletTxn) => boolean, sub?: string) =>
    setDrill({ title, sub, rows: w.txns.filter(filter) });
  const openPayments = (title: string, filterFn?: (p: any) => boolean, sub?: string) =>
    setDrill({ title, sub, rows: [], payments: filterFn ? pays.filter(filterFn) : pays });
  const [acctDrill, setAcctDrill] = useState<null | { title: string; rows: Account[] }>(null);
  const [referredOpen, setReferredOpen] = useState(false);

  const isDiscount = (t: WalletTxn) =>
    /discount|coupon|promo/i.test(`${t.note} ${t.ref} ${t.kind}`);
  const isReferral = (t: WalletTxn) => /referr/i.test(`${t.note} ${t.ref} ${t.kind}`);
  const isCode = (t: WalletTxn) => /gift.?code|redeem|claim/i.test(`${t.note} ${t.ref} ${t.kind}`);

  const tg = tgHref(u.telegramName || "", u.telegramId || "");
  const username = tgUsername(u.telegramName || "");
  const trialBadge = u.trialUsedAt ? (
    u.trialResetAllowed ? (
      <Badge variant="outline" className="border-warning/40 text-warning">
        trial reset
      </Badge>
    ) : (
      <Badge variant="outline" className="border-muted text-muted-foreground">
        trial used
      </Badge>
    )
  ) : (
    <Badge variant="outline" className="border-success/40 text-success">
      trial available
    </Badge>
  );

  const feed = useMemo<FeedEvent[]>(() => {
    const events: FeedEvent[] = [];
    for (const t of w.txns) events.push({ ts: t.ts, kind: "wallet", tx: t });
    for (const p of pays) events.push({ ts: p.createdAt, kind: "payment", payment: p });
    for (const a of accts) events.push({ ts: a.createdAt, kind: "account", account: a });
    for (const r of red.coupons) events.push({ ts: r.at, kind: "coupon", redemption: r });
    for (const r of red.giftPoints) events.push({ ts: r.at, kind: "code", redemption: r });
    events.sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
    return events;
  }, [w.txns, pays, accts, red]);

  const lastActivity = feed[0]?.ts ?? u.joinedAt;
  const prepaidRevenue = realPays
    .filter((p) => p.paidWith === "prepaid")
    .reduce((s, p) => s + p.amountCents, 0);
  const topupSpendOnAccts = pays
    .filter((p) => p.paidWith === "topup")
    .reduce((s, p) => s + p.amountCents, 0);
  const cashOnAccts = pays
    .filter((p) => !p.paidWith || p.paidWith === "manual")
    .reduce((s, p) => s + p.amountCents, 0);

  // Merged funding split: proportionally allocate wallet debits between real top-up and gifted top-up.
  const giftCreditedCents = Math.max(w.giftedMoneyCents, w.adminTopupCents);
  const realCreditedCents = w.topupTotalCents;
  const totalCreditedCents = realCreditedCents + giftCreditedCents;
  const realShare = totalCreditedCents > 0 ? realCreditedCents / totalCreditedCents : 1;
  const realSpentCents = Math.round(w.spentMoneyCents * realShare);
  const giftSpentCents = Math.max(0, w.spentMoneyCents - realSpentCents);
  const isMixedFunded = giftCreditedCents > 0 && realCreditedCents > 0 && w.spentMoneyCents > 0;

  return (
    <div className="border-t border-border/60 bg-background/50 px-3 py-5 md:px-6">
      <div className="space-y-5">
        {/* ============ HERO ============ */}
        <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-5">
          <div className="pointer-events-none absolute -right-32 -top-32 h-72 w-72 rounded-full bg-primary/10 blur-3xl" />
          <div className="pointer-events-none absolute -left-24 bottom-0 h-52 w-52 rounded-full bg-success/5 blur-3xl" />
          <div className="relative flex flex-wrap items-start gap-4">
            <div className="relative">
              <span
                className={`pointer-events-none absolute -inset-1 rounded-2xl bg-primary/25 opacity-70 blur-md ${online > 0 ? "animate-pulse" : ""}`}
              />
              <span className="relative grid h-16 w-16 place-items-center rounded-2xl bg-primary/15 font-display text-xl font-semibold text-primary ring-1 ring-primary/30 elev-2">
                {initials(u.telegramName || u.telegramId || "?")}
              </span>
              <span
                className={`absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border-2 border-background ${online > 0 ? "bg-success elev-2" : "bg-muted-foreground/40"}`}
              >
                <CircleDot
                  className={`h-2.5 w-2.5 text-background ${online > 0 ? "animate-heart-pump" : ""}`}
                />
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate font-display text-2xl font-semibold">
                  {username
                    ? `@${username}`
                    : u.telegramName || (u.telegramId ? `User ${u.telegramId}` : "Unlinked user")}
                </h2>
                {trialBadge}
                {online > 0 && (
                  <Badge className="flex items-center gap-1.5 border-success/30 bg-success/15 text-success">
                    <CircleDot className="h-2.5 w-2.5 animate-pulse" />
                    Online · {online}
                  </Badge>
                )}
                {referrer && (
                  <button
                    type="button"
                    onClick={() => onOpenUser(referrer.telegramId)}
                    className="flex items-center gap-1.5 rounded-md border border-border/60 bg-background/50 px-2 py-0.5 text-[10.5px] text-muted-foreground transition hover:border-primary/50 hover:text-primary"
                  >
                    <UserPlus className="h-3 w-3" />
                    invited by {referrer.telegramName || `@${referrer.telegramId}`}
                  </button>
                )}
              </div>
              <div className="mono mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span>TG {u.telegramId || "\u2014"}</span>
                <span>Ref {u.referralCode || "—"}</span>
                <span>Joined {formatDate(u.joinedAt || "")}</span>
                <span>Last activity {formatDate(lastActivity || "")}</span>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] text-success">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${online > 0 ? "bg-success animate-heart-pump" : "bg-muted-foreground/40"}`}
                  />
                  {online > 0 ? `${online} live` : "offline"}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                  {accts.length} acct{accts.length === 1 ? "" : "s"}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                  {realPays.length} orders
                </span>
                {deletedAccts.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive">
                    {deletedAccts.length} cancelled
                  </span>
                )}
                {referred.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[10px] text-warning">
                    {referred.length} referred
                  </span>
                )}
              </div>
              {(() => {
                const giftTxs = w.txns.filter(
                  (t) =>
                    t.track === "prepaid" &&
                    t.delta > 0 &&
                    ((t.kind || "").toLowerCase() === "gift" || !!t.admin_actor),
                );
                const revokeTxs = w.txns.filter(
                  (t) => t.track === "prepaid" && t.delta < 0 && !!t.admin_actor,
                );
                const activationTxs = w.txns.filter(
                  (t) => t.track === "prepaid" && t.delta < 0 && !t.admin_actor,
                );
                const totalGifted = giftTxs.reduce((s, t) => s + t.delta, 0);
                const revoked = revokeTxs.reduce((s, t) => s + Math.abs(t.delta), 0);
                const activated = activationTxs.reduce((s, t) => s + Math.abs(t.delta), 0);
                const giftHeld = Math.max(0, totalGifted - revoked - activated);
                const realAvail = Math.max(0, (w.prepaidCount ?? 0) - giftHeld);
                const lastUsedAcct = accts
                  .slice()
                  .sort(
                    (a, b) =>
                      (b.online || 0) - (a.online || 0) || (b.usedBytes || 0) - (a.usedBytes || 0),
                  )[0];
                const lastNode = lastUsedAcct ? nodeForKey(lastUsedAcct.id) : null;
                const nodeIsLive = (lastUsedAcct?.online || 0) > 0;

                return (
                  <div className="mt-3 space-y-3">
                    {lastNode && (
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-muted-foreground">Recent Node:</span>
                        <span
                          className={`mono flex items-center gap-1.5 rounded-full px-2 py-0.5 font-semibold ${
                            nodeIsLive
                              ? "border border-success/30 bg-success/10 text-success"
                              : "border border-border/60 bg-muted/30 text-muted-foreground"
                          }`}
                        >
                          <CountryFlag code={lastNode.country} className="h-2.5 rounded-[1px]" />
                          {countryName(lastNode.country)}
                          <span className="opacity-60">· {lastNode.id}</span>
                          {nodeIsLive && (
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                          )}
                        </span>
                      </div>
                    )}
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <BalancePill
                        icon={<Coins className="h-3.5 w-3.5" />}
                        label="Points (total)"
                        tone="primary"
                        value={`${(u.points ?? 0).toLocaleString()} pts`}
                        sub={`≈ ${formatMoney(Math.round(((u.points ?? 0) / 300) * 100))}`}
                      />
                      <BalancePill
                        icon={<Banknote className="h-3.5 w-3.5" />}
                        label="Top-up (real)"
                        tone="emerald"
                        value={formatMoney(w.topupTotalCents - w.spentMoneyCents)}
                        sub={`of ${formatMoney(w.topupTotalCents)}`}
                      />
                      <BalancePill
                        icon={<Gift className="h-3.5 w-3.5" />}
                        label="Prepaid (gifted)"
                        tone="violet"
                        value={`${giftHeldUnused} unused`}
                        sub={`of ${giftedPrepaidTotal} gifted`}
                      />
                      <BalancePill
                        icon={<Ticket className="h-3.5 w-3.5" />}
                        label="Prepaid (real)"
                        tone="primary"
                        value={`${realAvail} available`}
                        sub={`of ${w.prepaidCount - giftedPrepaidTotal + giftedPrepaidRevoked} bought`}
                      />
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="relative mt-4 flex flex-wrap gap-1.5 border-t border-border/50 pt-4">
            <Button size="sm" onClick={() => onDm(u)}>
              <MessageSquare className="mr-1 h-3.5 w-3.5" /> Send DM
            </Button>
            <Button size="sm" variant="outline" onClick={() => onGrant(u, "points", "add")}>
              <Coins className="mr-1 h-3.5 w-3.5" /> Gift points
            </Button>
            {giftHeldUnused > 0 && (
              <Button
                size="sm"
                variant="outline"
                className="border-warning/40 text-warning hover:bg-warning/10"
                onClick={() =>
                  onGrant(u, "prepaid", "deduct", "any", "Admin revoke gifted prepaid credit")
                }
              >
                <Ticket className="mr-1 h-3.5 w-3.5" /> Revoke unused gift ({giftHeldUnused})
              </Button>
            )}

            <Button size="sm" variant="outline" asChild>
              <a href={tg} target="_blank" rel="noreferrer">
                <Send className="mr-1 h-3.5 w-3.5" /> Telegram
              </a>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onCopy(u.telegramId, "Telegram ID copied")}
            >
              <Copy className="mr-1 h-3.5 w-3.5" /> Copy ID
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={resetting || !u.trialUsedAt || u.trialResetAllowed}
              onClick={onResetTrial}
            >
              <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset trial
            </Button>
            <SupportMuteControl telegramId={u.telegramId} />
          </div>
        </div>

        {/* ============ SECTION NAV ============ */}
        <div className="sticky top-2 z-10 -mx-1 flex flex-wrap gap-1 rounded-full border border-border/60 bg-background/80 p-1 backdrop-blur">
          {(
            [
              { id: "overview", label: "Overview" },
              { id: "accounts", label: "Accounts" },
              { id: "rewards", label: "Rewards" },
              { id: "activity", label: "Activity" },
              { id: "automation", label: "Automation" },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSec(s.id)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                sec === s.id
                  ? "bg-primary text-primary-foreground elev-1"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* ============ AUTOMATION (server-run policy) ============ */}
        {sec === "automation" && (
          <UserAutomationCard usernames={accts.map((a) => String(a.username ?? ""))} />
        )}
        {sec === "accounts" && deletedAccts.length === 0 && (
          <DashCard
            defaultOpen
            title="Accounts"
            icon={<Package className="h-4 w-4" />}
            meta={`${accts.length} live · nothing cancelled`}
          >
            <div className="px-1 py-2 text-xs text-muted-foreground">
              No cancelled or removed accounts for this user. Live accounts and their settings are
              listed above.
            </div>
          </DashCard>
        )}
        {/* ============ ACCOUNTS ANALYTICS ============ */}
        {sec === "overview" && (
          <DashCard
            defaultOpen
            title="Accounts analytics"
            icon={<Package className="h-4 w-4" />}
            meta={`${accts.length} total · ${formatBytes(usage)} lifetime traffic`}
          >
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-9">
              <BigStat
                label="Total"
                value={accts.length}
                onClick={() => setAcctDrill({ title: "All accounts", rows: accts })}
              />
              <BigStat
                tone="emerald"
                label="Active"
                value={activeCount}
                sub={`${online} online now`}
                onClick={() =>
                  setAcctDrill({
                    title: "Active accounts",
                    rows: accts.filter((a) => a.status === "active"),
                  })
                }
              />
              <BigStat
                tone="rose"
                label="Expired"
                value={expiredCount}
                onClick={() =>
                  setAcctDrill({
                    title: "Expired accounts",
                    rows: accts.filter((a) => a.status === "expired"),
                  })
                }
              />
              <BigStat
                tone="amber"
                label="Grace (7-day)"
                value={graceCount}
                sub={
                  graceSoonest
                    ? `next delete ${formatDate(graceSoonest)}`
                    : "user has time to renew"
                }
                onClick={() => setAcctDrill({ title: "Grace-period accounts", rows: graceAccts })}
              />
              <BigStat
                tone="amber"
                label="Limited"
                value={limitedCount}
                sub="daily quota locked"
                onClick={() =>
                  setAcctDrill({ title: "Daily-limited accounts", rows: accts.filter(isLimited) })
                }
              />
              <BigStat
                tone="rose"
                label="Disabled"
                value={suspendedCount}
                sub="admin/quota suspend"
                onClick={() =>
                  setAcctDrill({
                    title: "Disabled accounts",
                    rows: accts.filter(
                      (a) => a.status === "suspended" && !isGrace(a) && !isLimited(a),
                    ),
                  })
                }
              />
              <BigStat
                tone="rose"
                label="Cancelled"
                value={deletedAccts.length}
                sub={deletedAccts.length ? "removed by admin" : "none cancelled"}
              />
              <BigStat
                tone="primary"
                label="Trial"
                value={trialCount}
                onClick={() =>
                  setAcctDrill({
                    title: "Trial accounts",
                    rows: accts.filter((a) => a.status === "trial" || a.trial),
                  })
                }
              />
              <BigStat
                tone="emerald"
                label="Total value"
                value={formatMoney(acctValue)}
                sub={`${realPays.length} orders`}
                onClick={() =>
                  openPayments(
                    "All account purchases",
                    (p) => !isGiftedPrepaid(p),
                    `${realPays.length} approved orders`,
                  )
                }
              />
            </div>
            {graceCount > 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-[11px] text-warning/90">
                <span className="mt-0.5">⏳</span>
                <div className="leading-snug">
                  <b>{graceCount}</b> account{graceCount === 1 ? "" : "s"} in the 7-day renewal
                  window. User has been notified and can renew from the bot with any available plan.
                  Unrenewed accounts are auto-deleted after the window.
                </div>
              </div>
            )}
          </DashCard>
        )}

        {/* ============ INSIGHTS (charts) ============ */}
        {sec === "insights" && (
          <DashCard
            defaultOpen
            title="Account insights"
            icon={<Package className="h-4 w-4" />}
            meta="status mix · growth · purchase source"
          >
            <div className="grid gap-3 lg:grid-cols-3">
              <ChartCard title="Status mix">
                <MiniDonut
                  slices={[
                    { label: "Active", value: activeCount, color: "hsl(160 70% 45%)" },
                    { label: "Grace", value: graceCount, color: "hsl(38 90% 55%)" },
                    { label: "Limited", value: limitedCount, color: "hsl(45 90% 55%)" },
                    { label: "Disabled", value: suspendedCount, color: "hsl(0 60% 55%)" },
                    { label: "Expired", value: expiredCount, color: "hsl(0 70% 55%)" },
                  ]}
                />
              </ChartCard>
              <ChartCard title="Accounts created / month">
                <MiniLine data={monthlyAccounts} />
              </ChartCard>
              <ChartCard title="Purchase source">
                <MiniBars
                  data={[
                    {
                      label: "Top-up (real cash)",
                      value: bySource.topup,
                      color: "hsl(160 70% 50%)",
                    },
                    { label: "Gifted top-up", value: bySource.gift, color: "hsl(45 90% 60%)" },
                    { label: "Prepaid plan", value: bySource.prepaid, color: "hsl(270 70% 68%)" },
                    { label: "Points", value: bySource.points, color: "hsl(217 90% 62%)" },
                    { label: "Other / manual", value: bySource.other, color: "hsl(220 10% 60%)" },
                  ]}
                />
              </ChartCard>
            </div>
          </DashCard>
        )}

        {/* ============ CANCELLED / REMOVED ACCOUNTS ============ */}
        {sec === "accounts" && deletedAccts.length > 0 && (
          <DashCard
            title="Cancelled & removed accounts"
            icon={<Minus className="h-4 w-4" />}
            meta={`${deletedAccts.length} removed · admin cancel · prepaid revoke · manual delete`}
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {(() => {
                const src = (r: any) => {
                  const s = `${r.reason || ""}`.toLowerCase();
                  if (/gift|revoke/.test(s))
                    return { label: "Gift revoked", tone: "amber" as const };
                  if (/cancel/.test(s)) return { label: "Cancelled", tone: "primary" as const };
                  if (/expire/.test(s)) return { label: "Expired", tone: "rose" as const };
                  return { label: "Deleted", tone: "rose" as const };
                };
                const by = { cancel: 0, gift: 0, del: 0, exp: 0 };
                for (const r of deletedAccts) {
                  const s = `${r.reason || ""}`.toLowerCase();
                  if (/gift|revoke/.test(s)) by.gift++;
                  else if (/cancel/.test(s)) by.cancel++;
                  else if (/expire/.test(s)) by.exp++;
                  else by.del++;
                }
                return (
                  <>
                    <BigStat
                      tone="primary"
                      label="Admin cancelled"
                      value={by.cancel}
                      sub="prepaid subs revoked"
                    />
                    <BigStat
                      tone="amber"
                      label="Gift taken back"
                      value={by.gift}
                      sub="unused gift revoked"
                    />
                    <BigStat
                      tone="rose"
                      label="Manually deleted"
                      value={by.del}
                      sub="removed from panel"
                    />
                    <BigStat
                      tone="rose"
                      label="Auto-deleted"
                      value={by.exp}
                      sub="expired past grace"
                    />
                  </>
                );
              })()}
            </div>
            <div className="mt-3 grid gap-1.5 md:grid-cols-2">
              {deletedAccts.slice(0, 40).map((r: any) => {
                const s = `${r.reason || ""}`.toLowerCase();
                const tag = /gift|revoke/.test(s)
                  ? {
                      label: "Gift revoked",
                      cls: "border-warning/40 bg-warning/10 text-warning",
                    }
                  : /cancel/.test(s)
                    ? { label: "Cancelled", cls: "border-primary/40 bg-primary/10 text-primary" }
                    : /expire/.test(s)
                      ? {
                          label: "Auto-deleted",
                          cls: "border-destructive/40 bg-destructive/10 text-destructive",
                        }
                      : {
                          label: "Deleted",
                          cls: "border-destructive/40 bg-destructive/10 text-destructive",
                        };
                return (
                  <div
                    key={`del-${r.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/40 px-2.5 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] border ${tag.cls}`}
                      >
                        {tag.label}
                      </span>
                      <code className="rounded bg-muted/60 px-1 text-xs">
                        {String(r.protocol || "").toUpperCase()}
                      </code>
                      <span className="truncate font-medium">{r.username}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(r.deleted_at)} · by {r.deleted_by || "admin"}
                      {r.reason ? ` · ${r.reason}` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          </DashCard>
        )}

        {/* ============ POINTS & REFERRALS ============ */}
        {sec === "rewards" && (
          <DashCard
            title="Referral & points analytics"
            icon={<UserPlus className="h-4 w-4" />}
            meta={`${(u.points ?? 0).toLocaleString()} pts · ${referred.length} referrals`}
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <BigStat
                tone="primary"
                label="Balance"
                value={(u.points ?? 0).toLocaleString()}
                sub={`≈ ${formatMoney(Math.round(((u.points ?? 0) / 300) * 100))}`}
                onClick={() => openDrill("Points · all events", (t) => t.track === "points")}
              />
              <BigStat
                tone="emerald"
                label="From referrals"
                value={w.referralPoints}
                sub={`${w.referralCount} rewards`}
                onClick={() =>
                  openDrill(
                    "Points · referrals",
                    (t) => t.track === "points" && t.delta > 0 && isReferral(t),
                  )
                }
              />
              <BigStat
                tone="rose"
                label="Spent"
                value={w.spentPoints}
                sub="points used on plans"
                onClick={() =>
                  openDrill("Points · spent", (t) => t.track === "points" && t.delta < 0)
                }
              />
              <BigStat
                tone="primary"
                label="Referred users"
                value={referred.length}
                sub={
                  referred.length
                    ? `${referred.length} tracked · view all`
                    : u.referralsCount
                      ? `${u.referralsCount} on record`
                      : "none"
                }
                onClick={referred.length ? () => setReferredOpen(true) : undefined}
              />
            </div>
            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              <ChartCard title="Points inflow / month">
                <MiniLine data={monthlyPointsIn} />
              </ChartCard>
              <ChartCard title="Source split">
                <MiniDonut
                  slices={[
                    { label: "Referral", value: w.referralPoints, color: "var(--chart-2)" },
                    { label: "Admin", value: w.adminPoints, color: "var(--chart-1)" },
                    { label: "Redeem codes", value: w.giftCodePoints, color: "var(--warning)" },
                    { label: "Purchased", value: w.purchasedPoints, color: "var(--chart-4)" },
                  ]}
                />
              </ChartCard>
            </div>
            {referred.length > 0 && (
              <div className="mt-4">
                <div className="mb-2 text-[10px] text-muted-foreground">
                  Referred users
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {referred.slice(0, 30).map((r) => (
                    <button
                      key={r.telegramId}
                      type="button"
                      onClick={() => onOpenUser(r.telegramId)}
                      className="group flex items-center gap-2 rounded-lg border border-border/40 bg-background/40 px-2.5 py-2 text-left text-xs transition hover:border-primary/50 hover:bg-primary/[0.04]"
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10 font-display text-xs font-semibold text-primary ring-1 ring-primary/20">
                        {initials(r.telegramName || r.telegramId)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">
                          {r.telegramName || `User ${r.telegramId}`}
                        </div>
                        <div className="mono truncate text-xs text-muted-foreground">
                          {r.telegramId} · {(r.points ?? 0).toLocaleString()} pts
                        </div>
                      </div>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100" />
                    </button>
                  ))}
                  {referred.length > 30 && (
                    <div className="col-span-full text-xs text-muted-foreground">
                      +{referred.length - 30} more…
                    </div>
                  )}
                </div>
              </div>
            )}
          </DashCard>
        )}

        {/* ============ GIFTED POINTS ============ */}
        {sec === "rewards" && (
          <DashCard
            title="Gifted points"
            icon={<Sparkles className="h-4 w-4" />}
            meta={`${red.giftPoints.length} redemptions · ${(w?.giftCodePoints ?? 0).toLocaleString()} pts claimed`}
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <BigStat
                tone="emerald"
                label="Received (all gifts)"
                value={((w?.giftedPoints ?? 0) + (w?.giftCodePoints ?? 0)).toLocaleString()}
                onClick={() =>
                  openDrill(
                    "Points · gifts received",
                    (t) =>
                      t.track === "points" &&
                      t.delta > 0 &&
                      ((t.kind || "").toLowerCase() === "gift" || isCode(t)),
                  )
                }
              />
              <BigStat
                label="From redeem codes"
                value={w.giftCodePoints}
                sub={`${w.giftCodeCount} claims`}
                onClick={() =>
                  openDrill(
                    "Points · redeem codes",
                    (t) => t.track === "points" && t.delta > 0 && isCode(t),
                  )
                }
              />
              <BigStat
                tone="primary"
                label="Money equivalent"
                value={formatMoney(Math.round(((w.giftedPoints + w.giftCodePoints) / 300) * 100))}
                sub="at current rate"
              />
              <BigStat label="Redeem count" value={red.giftPoints.length} />
            </div>
            {red.giftPoints.length > 0 && (
              <div className="mt-3 max-h-56 space-y-1 overflow-y-auto pr-1">
                {red.giftPoints.slice(0, 30).map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-background/30 px-2.5 py-1.5 text-xs"
                  >
                    <span className="mono truncate">{r.code}</span>
                    <span className="mono shrink-0 text-success">+{r.points} pts</span>
                    <span className="shrink-0 text-[10.5px] text-muted-foreground">
                      {formatDate(r.at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </DashCard>
        )}

        {/* ============ COUPONS ============ */}
        {sec === "rewards" && (
          <DashCard
            title="Coupon analytics"
            icon={<TicketPercent className="h-4 w-4" />}
            meta={`${red.coupons.length} redemptions · ${formatMoney(w.discountTopupCents)} saved`}
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <BigStat
                tone="emerald"
                label="Coupons used"
                value={red.coupons.length}
                onClick={() => openDrill("Coupon activity", (t) => isDiscount(t))}
              />
              <BigStat
                label="Total savings"
                value={formatMoney(w.discountTopupCents)}
                onClick={() => openDrill("Coupon savings", (t) => isDiscount(t))}
              />
              <BigStat
                label="On top-up"
                value={formatMoney(w.discountTopupCents)}
                onClick={() =>
                  openDrill("Coupons · top-up", (t) => t.track === "money" && isDiscount(t))
                }
              />
              <BigStat
                label="On prepaid"
                value={w.discountPrepaid}
                onClick={() =>
                  openDrill("Coupons · prepaid", (t) => t.track === "prepaid" && isDiscount(t))
                }
              />
              <BigStat
                label="Avg discount"
                value={
                  red.coupons.length
                    ? formatMoney(Math.round(w.discountTopupCents / red.coupons.length))
                    : "—"
                }
              />
            </div>
            {red.coupons.length > 0 && (
              <div className="mt-3 max-h-56 space-y-1 overflow-y-auto pr-1">
                {red.coupons.slice(0, 30).map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-background/30 px-2.5 py-1.5 text-xs"
                  >
                    <span className="mono truncate">{r.code}</span>
                    <span className="truncate text-muted-foreground">
                      {planNameById.get(r.planId || "") || r.planId || "—"}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-muted-foreground">
                      {formatDate(r.at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </DashCard>
        )}

        {/* ============ FINANCIAL SUMMARY ============ */}
        {sec === "money" && (
          <DashCard
            title="Financial summary"
            icon={<Banknote className="h-4 w-4" />}
            meta="real-money only · virtual balances excluded"
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <BigStat
                tone="emerald"
                label="Lifetime revenue"
                value={formatMoney(cashSpent)}
                sub={`${realPays.length} payments`}
                onClick={() => openPayments("Lifetime revenue", undefined, "All approved payments")}
              />
              <BigStat
                label="Discounts received"
                value={formatMoney(w.discountTopupCents)}
                sub="from coupons"
              />
              <BigStat
                tone="emerald"
                label="Net spending"
                value={formatMoney(realNetCents)}
                sub="after discounts"
              />
              <BigStat tone="rose" label="Refunds" value={formatMoney(0)} sub="none recorded" />
            </div>
            <div className="mt-4">
              <ChartCard title="Cash allocation">
                <MiniBars
                  formatter={(v) => formatMoney(v)}
                  data={[
                    { label: "Direct accounts", value: cashOnAccts, color: "hsl(160 70% 45%)" },
                    { label: "Top-up wallet", value: w.topupTotalCents, color: "hsl(217 90% 60%)" },
                    { label: "Prepaid orders", value: prepaidRevenue, color: "hsl(270 60% 65%)" },
                  ]}
                />
              </ChartCard>
            </div>
          </DashCard>
        )}

        {/* ============ LIVE ACTIVITY ============ */}
        {sec === "activity" && (
          <DashCard
            title="Live activity feed"
            icon={<Clock className="h-4 w-4" />}
            meta={`${feed.length} events`}
          >
            <LiveFeed
              items={feed.slice(0, 80)}
              planNameById={planNameById}
              onInvoice={onInvoice}
              onCancelAccount={(aid) => quickCancel.mutate(aid)}
            />
            <div className="mt-4 border-t border-border/30 pt-4">
              <UserActivityHistory
                telegramId={u.telegramId}
                walletTxns={w.txns}
                planNameById={planNameById}
                onInvoice={onInvoice}
              />
            </div>
          </DashCard>
        )}

        {/* ============ FULL LEDGER (collapsible) ============ */}
        {sec === "activity" && (
          <details className="group rounded-xl border border-border/60 bg-card/40">
            <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm font-medium">
              <span className="flex items-center gap-2">
                <FileText className="h-4 w-4" /> Full wallet ledger &amp; code redemptions
              </span>
              <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
            </summary>
            <div className="space-y-3 border-t border-border/60 p-3">
              <div className="grid gap-3 md:grid-cols-2">
                <RedList
                  title="Coupons & plan discounts"
                  icon={<TicketPercent className="h-3.5 w-3.5" />}
                  items={red.coupons}
                  planNameById={planNameById}
                />
                <RedList
                  title="Gift codes redeemed"
                  icon={<Sparkles className="h-3.5 w-3.5" />}
                  items={red.giftPoints}
                  planNameById={planNameById}
                />
              </div>
              {w.txns.length > 0 && (
                <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
                  {w.txns.slice(0, 100).map((t) => (
                    <LedgerRow
                      key={t.id}
                      tx={t}
                      planName={planNameById.get(t.ref) || t.ref}
                      onInvoice={onInvoice}
                    />
                  ))}
                  {w.txns.length > 100 && (
                    <div className="text-xs text-muted-foreground">
                      +{w.txns.length - 100} more…
                    </div>
                  )}
                </div>
              )}
              <div className="mt-2 text-[10px] text-muted-foreground italic">
                Extended ledger details above.
              </div>
            </div>
          </details>
        )}
      </div>

      <DrilldownDialog
        open={!!drill}
        onClose={() => setDrill(null)}
        title={drill?.title || ""}
        sub={drill?.sub}
        rows={drill?.rows || []}
        planNameById={planNameById}
        user={u}
      />
      <AccountsTableDialog
        open={!!acctDrill}
        onClose={() => setAcctDrill(null)}
        title={acctDrill?.title || ""}
        rows={acctDrill?.rows || []}
        planNameById={planNameById}
      />
      <Dialog open={referredOpen} onOpenChange={setReferredOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Referred users ({referred.length})</DialogTitle>
            <DialogDescription>
              Every user who signed up via {u.telegramName || u.telegramId}'s referral link.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            {referred.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                No referred users tracked.
              </div>
            ) : (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {referred.map((r) => (
                  <button
                    key={r.telegramId}
                    type="button"
                    onClick={() => {
                      setReferredOpen(false);
                      onOpenUser(r.telegramId);
                    }}
                    className="group flex items-center gap-2 rounded-lg border border-border/40 bg-background/40 px-2.5 py-2 text-left text-xs transition hover:border-primary/50 hover:bg-primary/[0.04]"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 font-display text-xs font-semibold text-primary ring-1 ring-primary/20">
                      {initials(r.telegramName || r.telegramId)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">
                        {r.telegramName || `User ${r.telegramId}`}
                      </div>
                      <div className="mono truncate text-xs text-muted-foreground">
                        {r.telegramId} · {(r.points ?? 0).toLocaleString()} pts
                      </div>
                    </div>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ---------- Small primitives ---------- */

export function KpiGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/50 bg-background/30 p-2.5">
      <div className="px-0.5 text-[9.5px] text-muted-foreground">
        {title}
      </div>
      <div className="grid gap-2">{children}</div>
    </div>
  );
}

export function Kpi({
  icon,
  label,
  value,
  sub,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: React.ReactNode;
  tone?: "primary" | "emerald" | "rose";
}) {
  const t =
    tone === "emerald"
      ? "text-success"
      : tone === "rose"
        ? "text-destructive"
        : tone === "primary"
          ? "text-primary"
          : "";
  return (
    <div className="rounded-lg border border-border/50 bg-background/40 px-4 py-3">
      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className={`mt-1 font-display text-xl font-semibold tabular-nums ${t}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  sub,
  tone,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  tone?: "primary" | "emerald" | "rose";
  onClick?: () => void;
}) {
  const t =
    tone === "emerald"
      ? "text-success"
      : tone === "rose"
        ? "text-destructive"
        : tone === "primary"
          ? "text-primary"
          : "";
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="group text-left rounded-md border border-border/40 bg-background/30 px-3 py-2 transition hover:border-primary/50 hover:bg-primary/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
          {icon}
          {label}
          <span className="ml-auto text-[10px] text-muted-foreground/70 opacity-0 transition group-hover:opacity-100">
            view →
          </span>
        </div>
        <div className={`mt-0.5 font-display text-sm font-semibold tabular-nums ${t}`}>{value}</div>
        {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
      </button>
    );
  }
  return (
    <div className="rounded-md border border-border/40 bg-background/30 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className={`mt-0.5 font-display text-sm font-semibold tabular-nums ${t}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/* ---------- Drilldown dialog: full audit view for one card ---------- */
function DrilldownDialog({
  open,
  onClose,
  title,
  sub,
  rows,
  planNameById,
  user,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  sub?: string;
  rows: WalletTxn[];
  planNameById: Map<string, string>;
  user: BotUser;
}) {
  const sorted = useMemo(() => [...rows].sort((a, b) => (a.ts < b.ts ? 1 : -1)), [rows]);
  const total = sorted.reduce((s, t) => s + t.delta, 0);
  const hasMoney = sorted.some((t) => t.track === "money");
  function exportCsv() {
    const header = [
      "ts",
      "track",
      "kind",
      "delta",
      "balance_before",
      "balance_after",
      "admin",
      "ref",
      "note",
    ];
    const lines = [header.join(",")];
    for (const t of sorted) {
      const before = t.balance_after - t.delta;
      lines.push(
        [
          t.ts,
          t.track,
          t.kind,
          t.delta,
          before,
          t.balance_after,
          t.admin_actor || "",
          t.ref || "",
          (t.note || "").replace(/[\n,]/g, " "),
        ].join(","),
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${user.telegramId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {title}
            <Badge variant="outline" className="text-xs">
              {sorted.length} record{sorted.length === 1 ? "" : "s"}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {sub || "Full audit trail — nothing is ever overwritten."} · User{" "}
            {user.telegramName || user.telegramId}
          </DialogDescription>
        </DialogHeader>

        {sorted.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-border/40 bg-muted/20 px-3 py-2 text-xs">
            <span className="text-[10px] text-muted-foreground">
              Net movement
            </span>
            <span
              className={`mono font-semibold tabular-nums ${total >= 0 ? "text-success" : "text-destructive"}`}
            >
              {total >= 0 ? "+" : "−"}
              {hasMoney ? formatMoney(Math.abs(total)) : Math.abs(total).toLocaleString()}
            </span>
            <span className="ml-auto text-xs text-muted-foreground">
              Newest first · balance shown is post-transaction on that track
            </span>
          </div>
        )}

        <div className="max-h-[60vh] overflow-y-auto rounded-md border border-border/40 bg-background/40">
          {sorted.length === 0 ? (
            <div className="p-4">
              <EmptyState inset icon={Inbox} title="No records in this bucket" description="Pick another bucket, or wait for the next heartbeat to land." className="border-0 bg-transparent" />
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-muted/40 backdrop-blur">
                <tr className="text-[10px] text-muted-foreground">
                  <th className="px-3 py-2 text-left">When</th>
                  <th className="px-3 py-2 text-left">Track</th>
                  <th className="px-3 py-2 text-left">Source</th>
                  <th className="px-3 py-2 text-right">Before</th>
                  <th className="px-3 py-2 text-right">Δ</th>
                  <th className="px-3 py-2 text-right">After</th>
                  <th className="px-3 py-2 text-left">Actor / Ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30">
                {sorted.map((t) => {
                  const before = t.balance_after - t.delta;
                  const fmt = (n: number) =>
                    t.track === "money" ? formatMoney(n) : n.toLocaleString();
                  const orderMatch = /order:([A-Za-z0-9_-]+)/i.exec(t.ref || "");
                  return (
                    <tr key={t.id} className="align-top hover:bg-primary/[0.03]">
                      <td className="px-3 py-2 mono tabular-nums text-muted-foreground whitespace-nowrap">
                        {formatDateTime(t.ts)}
                      </td>
                      <td className="px-3 py-2">
                        <Badge
                          variant="outline"
                          className={`text-xs ${
                            t.track === "money"
                              ? "border-success/40 text-success"
                              : t.track === "prepaid"
                                ? "border-primary/40 text-primary"
                                : "border-primary/40 text-primary"
                          }`}
                        >
                          {t.track}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium">{t.kind || "update"}</div>
                        {t.note && (
                          <div className="text-[10.5px] text-muted-foreground">{t.note}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 mono tabular-nums text-right text-muted-foreground">
                        {fmt(before)}
                      </td>
                      <td
                        className={`px-3 py-2 mono tabular-nums text-right font-semibold ${t.delta >= 0 ? "text-success" : "text-destructive"}`}
                      >
                        {t.delta >= 0 ? "+" : "−"}
                        {fmt(Math.abs(t.delta))}
                      </td>
                      <td className="px-3 py-2 mono tabular-nums text-right font-medium">
                        {fmt(t.balance_after)}
                      </td>
                      <td className="px-3 py-2 text-[10.5px] text-muted-foreground">
                        {t.admin_actor && (
                          <div>
                            admin: <span className="text-warning">{t.admin_actor}</span>
                          </div>
                        )}
                        {t.ref && (
                          <div className="mono truncate max-w-[180px]" title={t.ref}>
                            {t.ref}
                          </div>
                        )}
                        {orderMatch && (
                          <span className="mono text-muted-foreground/60">INV-{orderMatch[1]}</span>
                        )}
                        {t.track === "prepaid" && t.ref && planNameById.get(t.ref) && (
                          <div className="italic">{planNameById.get(t.ref)}</div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={sorted.length === 0}>
            <Download className="mr-1 h-3.5 w-3.5" /> Export CSV
          </Button>
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Chip({ label, tone }: { label: string; tone?: "primary" | "emerald" | "violet" }) {
  const cls =
    tone === "emerald"
      ? "bg-success/15 text-success"
      : tone === "violet"
        ? "bg-primary/15 text-primary"
        : tone === "primary"
          ? "bg-primary/15 text-primary"
          : "bg-muted/60 text-muted-foreground";
  return (
    <span
      className={`mono inline-flex items-center rounded-full ${cls} px-2.5 py-1 text-[11px] font-semibold leading-none tabular-nums`}
    >
      {label}
    </span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <EmptyState inset icon={Inbox} title={typeof children === "string" ? children : "Nothing here yet"} />
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[10px] text-muted-foreground">
        {title}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
    </div>
  );
}

function CommandBar({
  icon,
  label,
  balance,
  tone,
  unit,
  presets,
  defaultAmount,
  decimal,
  disabled,
  dialogOnly,
  onAdd,
  onDeduct,
  onEditor,
  addLabel = "Add",
  deductLabel = "Deduct",
}: {
  icon: React.ReactNode;
  label: string;
  balance: string;
  tone: "primary" | "emerald" | "violet";
  unit: string;
  presets: number[];
  defaultAmount: number;
  decimal?: boolean;
  disabled?: boolean;
  dialogOnly?: boolean;
  onAdd: (n: number) => void;
  onDeduct: (n: number) => void;
  onEditor: (mode: "add" | "deduct") => void;
  addLabel?: string;
  deductLabel?: string;
}) {
  const [val, setVal] = useState<string>(String(defaultAmount));
  const tokens =
    tone === "emerald"
      ? {
          chip: "border-success/30 bg-success/5 text-success",
          accent: "text-success",
          ring: "focus-visible:ring-success/40",
        }
      : tone === "violet"
        ? {
            chip: "border-primary/30 bg-primary/5 text-primary",
            accent: "text-primary",
            ring: "focus-visible:ring-primary/40",
          }
        : {
            chip: "border-primary/30 bg-primary/5 text-primary",
            accent: "text-primary",
            ring: "focus-visible:ring-primary/40",
          };
  const num = () => {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-border/40 bg-background/40 px-2.5 py-2 sm:grid-cols-[minmax(180px,240px)_minmax(0,1fr)_auto]">
      {/* Track chip + balance */}
      <div
        className={`inline-flex min-w-0 items-center gap-2 rounded-md border ${tokens.chip} px-2 py-1`}
      >
        <span className="shrink-0">{icon}</span>
        <div className="min-w-0">
          <div className="text-[9.5px] opacity-80">{label}</div>
          <div className="mono truncate text-[11px] font-semibold tabular-nums">{balance}</div>
        </div>
      </div>

      {/* Amount + presets (hidden for prepaid) */}
      {!dialogOnly ? (
        <div className="col-span-2 flex min-w-0 items-center gap-1.5 sm:col-span-1">
          <div className="relative flex-1 min-w-0">
            <span
              className={`pointer-events-none absolute inset-y-0 left-2 flex items-center text-xs font-medium ${tokens.accent}`}
            >
              {unit}
            </span>
            <NumberField
              min={0}
              step={decimal ? "0.01" : "1"}
              value={val}
              onChange={(e) => setVal(e.target.value)}
              className={`h-8 pl-7 pr-2 text-right tabular-nums mono text-[11px] ${tokens.ring}`}
              disabled={disabled}
            />
          </div>
          <div className="hidden md:flex items-center gap-1">
            {presets.slice(0, 4).map((p) => (
              <button
                key={p}
                type="button"
                disabled={disabled}
                onClick={() => setVal(String(p))}
                className="mono h-6 rounded border border-border/40 bg-background/60 px-1.5 text-[10.5px] text-muted-foreground transition hover:border-primary/40 hover:text-foreground disabled:opacity-40"
              >
                {decimal ? p.toFixed(0) : p}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="hidden sm:block" />
      )}

      {/* Actions */}
      <div className="col-span-2 flex shrink-0 items-center justify-end gap-1 sm:col-span-1">
        {dialogOnly ? (
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-8 px-2.5 text-[11.5px]"
              disabled={disabled}
              onClick={() => onEditor("deduct")}
            >
              <Minus className="mr-1 h-3.5 w-3.5" /> {deductLabel}
            </Button>
            <Button
              size="sm"
              className="h-8 px-2.5 text-[11.5px]"
              disabled={disabled}
              onClick={() => onEditor("add")}
            >
              <Plus className="mr-1 h-3.5 w-3.5" /> {addLabel}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="icon"
              variant="outline"
              className="h-8 w-8"
              disabled={disabled || num() <= 0}
              onClick={() => onDeduct(num())}
              title={`${deductLabel} ${val} ${unit}`}
            >
              <Minus className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              className="h-8 w-8"
              disabled={disabled || num() <= 0}
              onClick={() => onAdd(num())}
              title={`${addLabel} ${val} ${unit}`}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="hidden h-8 px-2 text-xs text-muted-foreground md:inline-flex"
              disabled={disabled}
              onClick={() => onEditor("add")}
              title="Advanced (notes, audit)"
            >
              …
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function LedgerRow({
  tx,
  planName,
  onInvoice,
}: {
  tx: WalletTxn;
  planName?: string;
  onInvoice?: (id: string) => void;
}) {
  const trackIcon =
    tx.track === "money" ? (
      <Banknote className="h-3 w-3" />
    ) : tx.track === "prepaid" ? (
      <Ticket className="h-3 w-3" />
    ) : (
      <Coins className="h-3 w-3" />
    );
  const positive = tx.delta > 0;
  const isGift = (tx.kind || "").toLowerCase() === "gift" || !!tx.admin_actor;
  const amount =
    tx.track === "money"
      ? formatMoney(Math.abs(tx.delta))
      : `${Math.abs(tx.delta)} ${tx.track === "points" ? "pts" : "credit(s)"}`;
  const trackTone =
    tx.track === "money"
      ? "border-success/30 text-success"
      : tx.track === "prepaid"
        ? "border-primary/30 text-primary"
        : "border-primary/30 text-primary";
  const orderMatch = /order:([A-Za-z0-9_-]+)/i.exec(tx.ref || "");
  const giftMatch = /^GIFT-/i.test(tx.ref || "");
  const topupMatch = /^topup#/i.test(tx.ref || "");
  const invoiceNo = orderMatch ? `INV-${orderMatch[1]}` : giftMatch || topupMatch ? tx.ref : "";
  return (
    <div className="flex items-center justify-between gap-2 rounded border border-border/30 bg-background/30 px-2 py-1 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 rounded border px-1 py-0.5 text-[10px] ${trackTone}`}
        >
          {trackIcon}
          {tx.track}
        </span>
        {isGift && (
          <Badge
            variant="outline"
            className="border-warning/40 text-warning text-[10px] py-0 px-1"
          >
            gift
          </Badge>
        )}
        <span className="truncate">{tx.note || tx.kind || "wallet update"}</span>
        {tx.ref && tx.track === "prepaid" && planName && (
          <span className="text-muted-foreground">· {planName}</span>
        )}
        {invoiceNo && (
          <button
            type="button"
            onClick={() => (orderMatch ? onInvoice?.(orderMatch[1]) : onInvoice?.(tx.ref!))}
            className="mono shrink-0 rounded border border-primary/30 bg-primary/5 px-1 py-0.5 text-[10px] text-primary/60 transition hover:border-primary/60 hover:bg-primary/10"
          >
            {invoiceNo}
          </button>
        )}
      </div>
      <div className="shrink-0 flex items-center gap-2">
        <span
          className={`mono tabular-nums font-medium ${positive ? "text-success" : "text-destructive"}`}
        >
          {positive ? "+" : "−"}
          {amount}
        </span>
        <span className="mono text-muted-foreground">{formatDateTime(tx.ts)}</span>
      </div>
    </div>
  );
}

function RedList({
  title,
  icon,
  items,
  planNameById,
}: {
  title: string;
  icon: React.ReactNode;
  items: GiftRedemption[];
  planNameById: Map<string, string>;
}) {
  return (
    <div className="rounded-md border border-border/40 bg-background/40 p-3">
      <div className="mb-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
        {icon}
        {title} ({items.length})
      </div>
      {items.length === 0 ? (
        <div className="text-xs text-muted-foreground">Nothing redeemed yet.</div>
      ) : (
        <div className="space-y-1">
          {items.slice(0, 20).map((r, i) => (
            <div key={`${r.code}-${i}`} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate">
                <code className="mono">{r.code}</code>
                {r.planId && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {planNameById.get(r.planId) || r.planId}
                  </span>
                )}
                {r.rewardType === "points" && r.points > 0 && (
                  <span className="text-primary"> · +{r.points} pts</span>
                )}
              </span>
              <span className="shrink-0 mono text-muted-foreground">{formatDate(r.at)}</span>
            </div>
          ))}
          {items.length > 20 && (
            <div className="text-xs text-muted-foreground">+{items.length - 20} more…</div>
          )}
        </div>
      )}
    </div>
  );
}

function UserActivityHistory({
  telegramId,
  walletTxns = [],
  planNameById,
  onInvoice,
}: {
  telegramId: string;
  walletTxns?: WalletTxn[];
  planNameById?: Map<string, string>;
  onInvoice?: (orderId: string) => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["user-activity", telegramId],
    queryFn: () => api.users.activity(telegramId),
    enabled: !!telegramId,
    retry: 1,
  });
  if (isLoading)
    return <div className="text-xs text-muted-foreground">Loading complete history…</div>;

  const safe: any = data ?? {};
  const trialAccounts: any[] = safe.trialAccounts ?? [];
  const referrals: any[] = safe.referrals ?? [];
  const gifts: any[] = safe.gifts ?? [];
  const points: any[] = safe.points ?? [];
  const deletedAccounts: any[] = safe.deletedAccounts ?? [];
  const trialCount: number = safe.trialCount ?? trialAccounts.length;
  const referrer: any = safe.referrer ?? null;

  const adminEvents = walletTxns.filter((t) => !!t.admin_actor);
  const nothing =
    !isError &&
    trialCount === 0 &&
    referrals.length === 0 &&
    gifts.length === 0 &&
    points.length === 0 &&
    !referrer &&
    adminEvents.length === 0 &&
    deletedAccounts.length === 0;
  if (isError || nothing) {
    return (
      <div className="rounded-md border border-dashed border-border/60 bg-background/40 p-4 text-center">
        <div className="text-sm font-medium">No user info yet</div>
        <div className="mt-1 text-xs text-muted-foreground">
          History unlocks once they buy points, take a trial, redeem a code, or refer someone.
        </div>
      </div>
    );
  }

  const date = (v: unknown) => formatDateTime(v ? String(v) : "");
  const field = (row: Record<string, unknown>, key: string) => String(row[key] ?? "");

  return (
    <div className="grid gap-3 lg:grid-cols-4">
      <Stat
        icon={<Gift className="h-3.5 w-3.5" />}
        label="Trials"
        value={String(trialCount)}
        sub={trialCount ? `Last: ${date(trialAccounts[0]?.created_at)}` : "no trial"}
        tone="primary"
      />
      <Stat
        icon={<UsersIcon className="h-3.5 w-3.5" />}
        label="Referred"
        value={String(referrals.length)}
        sub={
          referrer
            ? `by ${field(referrer, "telegram_name") || field(referrer, "telegram_id")}`
            : "direct"
        }
      />
      <Stat
        icon={<Gift className="h-3.5 w-3.5" />}
        label="Codes"
        value={String(gifts.length)}
        sub={`${gifts.reduce((s, i: any) => s + Number(i.points || 0), 0)} pts claimed`}
        tone="emerald"
      />
      <Stat
        icon={<Sparkles className="h-3.5 w-3.5" />}
        label="Admin actions"
        value={String(adminEvents.length)}
        sub={adminEvents.length ? `Last: ${date(adminEvents[0]?.ts)}` : "no admin changes"}
        tone="emerald"
      />

      {adminEvents.length > 0 && (
        <div className="lg:col-span-4 rounded-md border border-warning/30 bg-warning/[0.03] p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[10px] text-warning/90">
            <Sparkles className="h-3 w-3" /> Admin wallet actions (gifts, deductions, revokes)
          </div>
          <div className="grid gap-1.5 md:grid-cols-2">
            {adminEvents.slice(0, 20).map((t) => (
              <LedgerRow key={`adm-${t.id}`} tx={t} planName={planNameById?.get(t.ref) || t.ref} />
            ))}
          </div>
        </div>
      )}

      {deletedAccounts.length > 0 && (
        <div className="lg:col-span-4 rounded-md border border-destructive/30 bg-destructive/[0.03] p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[10px] text-destructive/90">
            <Sparkles className="h-3 w-3" /> Deleted accounts ({deletedAccounts.length}) — removed
            by admin
          </div>
          <div className="grid gap-1.5 md:grid-cols-2">
            {deletedAccounts.slice(0, 30).map((r: any) => (
              <div
                key={`del-${r.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/40 bg-background/40 px-2 py-1.5 text-xs"
              >
                <span className="flex items-center gap-2">
                  <code className="rounded bg-muted/60 px-1">
                    {String(r.protocol || "").toUpperCase()}
                  </code>
                  <span className="font-medium">{r.username}</span>
                </span>
                <span className="text-muted-foreground">
                  {date(r.deleted_at)} · by {r.deleted_by || "admin"}
                  {r.reason ? ` · ${r.reason}` : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="lg:col-span-2 rounded-md border border-border/40 bg-background/40 p-3">
        <div className="mb-2 text-[10px] text-muted-foreground">
          Gift redemption history
        </div>
        <div className="space-y-1.5">
          {gifts.length === 0 && (
            <div className="text-xs text-muted-foreground">No gift codes redeemed.</div>
          )}
          {gifts.slice(0, 10).map((item: any, i: number) => {
            const expired =
              !!item.expires_at && new Date(String(item.expires_at)).getTime() < Date.now();
            return (
              <div
                key={`${field(item, "code")}-${i}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span>
                  <code>{field(item, "code")}</code> · ⭐{Number(item.points || 0)}
                </span>
                <span className="text-muted-foreground">
                  {date(item.at)} · {expired ? "expired" : "claimed"}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="lg:col-span-2 rounded-md border border-border/40 bg-background/40 p-3">
        <div className="mb-2 text-[10px] text-muted-foreground">
          Referral history
        </div>
        <div className="space-y-1.5">
          {referrals.length === 0 && (
            <div className="text-xs text-muted-foreground">No referred users yet.</div>
          )}
          {referrals.slice(0, 10).map((item: any, i: number) => (
            <div
              key={`${field(item, "telegram_id")}-${i}`}
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span>{field(item, "telegram_name") || field(item, "telegram_id")}</span>
              <span className="text-muted-foreground">
                {date(item.joined_at)} ·{" "}
                {item.first_purchase_at
                  ? "purchased"
                  : item.trial_used_at
                    ? "trial used"
                    : "registered"}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="lg:col-span-4 rounded-md border border-border/40 bg-background/40 p-3">
        <div className="mb-2 text-[10px] text-muted-foreground">
          Points & reward ledger
        </div>
        <div className="grid gap-1.5 md:grid-cols-2">
          {points.length === 0 && (
            <div className="text-xs text-muted-foreground">No point events yet.</div>
          )}
          {points.slice(0, 20).map((item: any, i: number) => (
            <div
              key={`${field(item, "ts")}-${i}`}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <span className="truncate">{field(item, "reason") || "Points update"}</span>
              <span className="shrink-0 text-muted-foreground">
                {Number(item.points || 0) >= 0 ? "+" : ""}
                {Number(item.points || 0)} · {date(item.ts)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ================= NEW DASHBOARD HELPERS =================

type FeedEvent =
  | { ts: string; kind: "wallet"; tx: WalletTxn }
  | { ts: string; kind: "payment"; payment: any }
  | { ts: string; kind: "account"; account: Account }
  | { ts: string; kind: "coupon"; redemption: GiftRedemption }
  | { ts: string; kind: "code"; redemption: GiftRedemption };

function monthlyBuckets(
  dates: (string | undefined | null)[],
  months = 6,
): { label: string; value: number }[] {
  const now = new Date();
  const buckets: { label: string; value: number; key: string }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    buckets.push({ key, label: d.toLocaleDateString(undefined, { month: "short" }), value: 0 });
  }
  const idx = new Map(buckets.map((b, i) => [b.key, i]));
  for (const raw of dates) {
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const i = idx.get(key);
    if (i != null) buckets[i].value++;
  }
  return buckets.map(({ label, value }) => ({ label, value }));
}

function BalancePill({
  icon,
  label,
  value,
  sub,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  tone?: "primary" | "emerald" | "violet";
}) {
  const toneMap = {
    primary: "border-primary/30 bg-primary/[0.06] text-primary",
    emerald: "border-success/30 bg-success/[0.06] text-success",
    violet: "border-primary/30 bg-primary/[0.06] text-primary",
  } as const;
  const t = toneMap[tone || "primary"];
  return (
    <div className="flex items-center gap-2 rounded-xl border border-border/50 bg-background/40 px-3 py-2">
      <span className={`grid h-8 w-8 place-items-center rounded-lg border ${t}`}>{icon}</span>
      <div className="min-w-0">
        <div className="text-[9.5px] text-muted-foreground">
          {label}
        </div>
        <div className="mono truncate text-sm font-semibold tabular-nums">{value}</div>
        {sub && <div className="mono truncate text-xs text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

function DashCard({
  title,
  icon,
  meta,
  children,
  defaultOpen = false,
}: {
  title: string;
  icon?: React.ReactNode;
  meta?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-2xl border border-border/60 bg-card/50 p-4 elev-1 backdrop-blur-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-3 rounded-lg text-left transition ${open ? "mb-4 border-b border-border/40 pb-3" : ""}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {icon && (
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
              {icon}
            </span>
          )}
          <h3 className="truncate font-display text-sm font-semibold text-foreground/90">
            {title}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {meta && (
            <span className="mono hidden text-[10.5px] text-muted-foreground sm:inline">
              {meta}
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 text-muted-foreground transition ${open ? "rotate-180" : ""}`}
          />
        </div>
      </button>
      {open && children}
    </section>
  );
}

function BigStat({
  label,
  value,
  sub,
  tone,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
  tone?: "emerald" | "rose" | "primary" | "amber";
  onClick?: () => void;
}) {
  const toneMap = {
    emerald: "text-success",
    rose: "text-destructive",
    primary: "text-primary-foreground",
    amber: "text-warning",
  } as const;
  const valueColor = tone ? toneMap[tone] : "text-foreground";
  const clickable = !!onClick;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!clickable}
      className={`group flex flex-col gap-1 rounded-xl border border-border/60 bg-background/50 p-3 text-left transition ${clickable ? "cursor-pointer hover:border-primary/50 hover:bg-primary/[0.06]" : "cursor-default"}`}
    >
      <span className="text-[9.5px] text-foreground/60">
        {label}
      </span>
      <span className={`mono text-2xl font-bold tabular-nums leading-none ${valueColor}`}>
        {value}
      </span>
      {sub && <span className="mono text-[10.5px] text-foreground/70">{sub}</span>}
      {clickable && (
        <span className="mt-0.5 text-[9.5px] text-primary/60 opacity-0 transition group-hover:opacity-100">
          view →
        </span>
      )}
    </button>
  );
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border/50 bg-background/40 p-3">
      <div className="mb-2 text-[10px] text-muted-foreground">
        {title}
      </div>
      {children}
    </div>
  );
}

function MiniLine({ data }: { data: { label: string; value: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const W = 100,
    H = 40;
  const step = data.length > 1 ? W / (data.length - 1) : 0;
  const pts = data
    .map((d, i) => `${(i * step).toFixed(2)},${(H - (d.value / max) * H).toFixed(2)}`)
    .join(" ");
  const area = `M0,${H} L${pts.split(" ").join(" L")} L${W},${H} Z`;
  return (
    <div className="space-y-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" preserveAspectRatio="none">
        <defs>
          <linearGradient id="mln" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity="0.35" />
            <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#mln)" />
        <polyline
          points={pts}
          fill="none"
          stroke="hsl(var(--primary))"
          strokeWidth="1.2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="mono flex justify-between text-[10px] text-muted-foreground">
        {data.map((d, i) => (
          <span key={i}>{d.label}</span>
        ))}
      </div>
    </div>
  );
}

function MiniBars({
  data,
  formatter,
}: {
  data: { label: string; value: number; color: string }[];
  formatter?: (v: number) => string;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((s, d) => s + d.value, 0);
  const fmt = formatter || ((v: number) => v.toLocaleString());
  return (
    <div className="space-y-2">
      {data.map((d, i) => {
        const pct = total === 0 ? 0 : (d.value / max) * 100;
        return (
          <div key={i} className="space-y-1">
            <div className="mono flex justify-between text-xs">
              <span className="text-muted-foreground/90">{d.label}</span>
              <span className="tabular-nums text-foreground">{fmt(d.value)}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-foreground/10 ring-1 ring-inset ring-foreground/5">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${d.value > 0 ? Math.max(4, pct) : 0}%`,
                  background: d.color,
                  boxShadow: d.value > 0 ? `0 0 8px ${d.color}55` : undefined,
                }}
              />
            </div>
          </div>
        );
      })}
      {total === 0 && (
        <div className="pt-1 text-center text-[10px] text-muted-foreground/60">
          no data yet
        </div>
      )}
    </div>
  );
}

function MiniDonut({ slices }: { slices: { label: string; value: number; color: string }[] }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const safeTotal = Math.max(1, total);
  const r = 28,
    C = 2 * Math.PI * r;
  // Small visual gap between slices so adjacent colours stay readable.
  const gap = total > 0 ? Math.min(3, C / (slices.filter((s) => s.value > 0).length * 6 || 1)) : 0;
  let offset = 0;
  return (
    <div className="flex items-center gap-4">
      <div className="relative shrink-0">
        <svg viewBox="0 0 80 80" className="h-24 w-24 -rotate-90 overflow-visible">
          {/* Track: uses the real token (the old hsl(var(--muted)) was invalid
              here because this design system stores colours as oklch). */}
          <circle
            cx="40"
            cy="40"
            r={r}
            fill="none"
            stroke="var(--muted)"
            strokeWidth="9"
            opacity="0.5"
          />
          {slices.map((s, i) => {
            if (s.value <= 0) return null;
            const len = Math.max(0.001, (s.value / safeTotal) * C - gap);
            const el = (
              <circle
                key={i}
                cx="40"
                cy="40"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={`${len} ${C - len}`}
                strokeDashoffset={-offset}
                className="transition-[stroke-dasharray] duration-500 ease-out"
              />
            );
            offset += len + gap;
            return el;
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="text-center leading-none">
            <div className="font-display text-base font-semibold tabular-nums">
              {total.toLocaleString()}
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              total
            </div>
          </div>
        </div>
      </div>
      <div className="flex-1 space-y-1">
        {slices.map((s, i) => {
          const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
          return (
            <div
              key={i}
              className="group rounded-md px-1.5 py-1 transition-colors hover:bg-muted/40"
            >
              <div className="mono flex items-center justify-between gap-2 text-[10.5px]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full ring-2 ring-inset ring-background"
                    style={{ background: s.color }}
                  />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className="shrink-0 tabular-nums">
                  {(s.value ?? 0).toLocaleString()}
                  <span className="ml-1 text-muted-foreground">{pct}%</span>
                </span>
              </div>
              <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-muted/50">
                <div
                  className="h-full rounded-full transition-[width] duration-500 ease-out"
                  style={{ width: `${pct}%`, background: s.color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LiveFeed({
  items,
  planNameById,
  onInvoice,
  onCancelAccount,
}: {
  items: FeedEvent[];
  planNameById: Map<string, string>;
  onInvoice?: (orderId: string) => void;
  onCancelAccount?: (accountId: string) => void;
}) {
  if (items.length === 0)
    return (
      <EmptyState inset icon={Activity} title="No activity yet" description="Sessions and usage events show up here as they arrive." />
    );
  return (
    <div className="max-h-[420px] space-y-1 overflow-y-auto pr-1">
      {items.map((e, i) => {
        let icon: React.ReactNode = <Clock className="h-3 w-3" />;
        let title = "";
        let sub = "";
        let tone = "text-muted-foreground";
        let orderRef: string | undefined;
        if (e.kind === "payment") {
          icon = <Package className="h-3 w-3" />;
          title = `Bought ${e.payment.planName || "plan"}`;
          sub = `${formatMoney(e.payment.amountCents)} · ${e.payment.paidWith || "cash"} · ${e.payment.status}`;
          tone = "text-success";
          orderRef = e.payment.id;
        } else if (e.kind === "account") {
          icon = <ShieldCheck className="h-3 w-3" />;
          title = `Account activated`;
          sub = `${e.account.username || e.account.id} · ${e.account.status}`;
          tone = "text-primary";
        } else if (e.kind === "wallet") {
          const t = e.tx;
          const isMoney = t.track === "money";
          const isPoints = t.track === "points";
          icon = isMoney ? (
            <Banknote className="h-3 w-3" />
          ) : isPoints ? (
            <Coins className="h-3 w-3" />
          ) : (
            <Ticket className="h-3 w-3" />
          );
          title = `${t.delta > 0 ? "Credit" : "Debit"} · ${t.kind}`;
          const amt = isMoney ? formatMoney(Math.abs(t.delta)) : Math.abs(t.delta).toLocaleString();
          sub = `${t.delta > 0 ? "+" : "−"}${amt} · ${t.note || t.ref || "—"}`;
          tone = t.delta > 0 ? "text-success" : "text-destructive";
          if (t.ref?.startsWith("order:")) orderRef = t.ref.replace(/^order:/, "");
          if (t.ref?.startsWith("topup#")) orderRef = t.ref;
          if (t.ref?.startsWith("GIFT-")) orderRef = t.ref;
        } else if (e.kind === "coupon") {
          icon = <TicketPercent className="h-3 w-3" />;
          title = `Coupon ${e.redemption.code}`;
          sub = planNameById.get(e.redemption.planId || "") || e.redemption.planId || "—";
          tone = "text-primary";
        } else if (e.kind === "code") {
          icon = <Sparkles className="h-3 w-3" />;
          title = `Redeemed ${e.redemption.code}`;
          sub = `+${e.redemption.points || 0} pts`;
          tone = "text-success";
        }
        return (
          <div
            key={i}
            className="flex items-start gap-2 rounded-md border border-border/30 bg-background/30 px-2.5 py-2 text-xs"
          >
            <span
              className={`grid h-6 w-6 shrink-0 place-items-center rounded-md bg-muted/40 ${tone}`}
            >
              {icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{title}</span>
                <span className="mono shrink-0 text-xs text-muted-foreground">
                  {formatDateTime(e.ts)}
                </span>
              </div>
              <div className="mono truncate text-[10.5px] text-muted-foreground">{sub}</div>
            </div>
            {orderRef && onInvoice && (
              <button
                type="button"
                onClick={() => onInvoice(orderRef!)}
                className="shrink-0 rounded-md border border-border/40 px-1.5 py-0.5 text-[9.5px] text-muted-foreground transition hover:border-primary/50 hover:text-primary"
              >
                invoice
              </button>
            )}
            {e.kind === "account" && e.account.status !== "expired" && onCancelAccount && (
              <button
                type="button"
                onClick={() => {
                  if (confirm(`Cancel ${e.account.username}? (Refunds 1 prepaid credit)`))
                    onCancelAccount(e.account.id);
                }}
                className="shrink-0 rounded-md border border-destructive/40 px-1.5 py-0.5 text-[9.5px] text-destructive transition hover:bg-destructive/10"
              >
                cancel
              </button>
            )}
            {e.kind === "account" && (
              <Link
                to="/accounts/$id"
                params={{ id: e.account.uuid || e.account.id }}
                className="shrink-0 rounded-md border border-border/40 px-1.5 py-0.5 text-[9.5px] text-muted-foreground transition hover:border-primary/50 hover:text-primary"
              >
                open
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

function AccountsTableDialog({
  open,
  onClose,
  title,
  rows,
  planNameById,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  rows: Account[];
  planNameById: Map<string, string>;
}) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [rows],
  );
  const paysByAcct = useMemo(() => new Map<string, any>(), []);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {title}
            <Badge variant="outline" className="text-xs">
              {sorted.length}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            Complete account inventory with plan, traffic, expiry and invoice links.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[65vh] overflow-y-auto rounded-md border border-border/40 bg-background/40">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-muted/40 backdrop-blur">
              <tr className="text-[10px] text-muted-foreground">
                <th className="px-3 py-2 text-left">Account</th>
                <th className="px-3 py-2 text-left">Plan</th>
                <th className="px-3 py-2 text-left">Status</th>
                <th className="px-3 py-2 text-right">Used</th>
                <th className="px-3 py-2 text-left">Created</th>
                <th className="px-3 py-2 text-left">Expires</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30">
              {sorted.map((a) => {
                const p = paysByAcct.get(a.id);
                const planName = planNameById.get(a.planId || "") || a.planId || "—";
                return (
                  <tr key={a.id} className="hover:bg-muted/20">
                    <td className="mono px-3 py-2 truncate max-w-[200px]">
                      <Link
                        to="/accounts/$id"
                        params={{ id: a.uuid || a.id }}
                        className="flex items-center gap-1.5 text-primary hover:underline"
                      >
                        <CountryFlag
                          code={nodeForKey(a.id)?.country}
                          className="h-2.5 rounded-[1px]"
                        />
                        {a.username || a.id}
                      </Link>
                    </td>
                    <td className="px-3 py-2 truncate">{planName}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={
                          a.status === "active"
                            ? "border-success/40 text-success"
                            : "border-destructive/40 text-destructive"
                        }
                      >
                        {a.status}
                      </Badge>
                    </td>
                    <td className="mono px-3 py-2 text-right tabular-nums">
                      {formatBytes(a.usedBytes || 0)}
                    </td>
                    <td className="mono px-3 py-2 text-[10.5px] text-muted-foreground">
                      {formatDate(a.createdAt)}
                    </td>
                    <td className="mono px-3 py-2 text-[10.5px] text-muted-foreground">
                      {a.expiresAt ? formatDate(a.expiresAt) : "—"}
                    </td>
                  </tr>
                );
              })}
              {sorted.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                    No accounts
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AdminDeductionsCard({
  u,
  accts,
  w,
  onGrant,
}: {
  u: BotUser;
  accts: Account[];
  w: PerUserWallet;
  onGrant: (
    u: BotUser,
    t: "points" | "money" | "prepaid",
    mode?: "add" | "deduct",
    moneyScope?: "any" | "real" | "gifted",
    reasonOverride?: string,
  ) => void;
}) {
  const qc = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelId, setCancelId] = useState<string>("");
  const [cancelReason, setCancelReason] = useState("Admin cancellation");
  const [cancelRefund, setCancelRefund] = useState(true);

  const isAdminGift = (t: WalletTxn) => (t.kind || "").toLowerCase() === "gift" || !!t.admin_actor;

  const admDedMoney = w.txns.filter((t) => t.track === "money" && t.delta < 0 && isAdminGift(t));
  const admDedPrepaid = w.txns.filter(
    (t) => t.track === "prepaid" && t.delta < 0 && isAdminGift(t),
  );
  const admDedPoints = w.txns.filter((t) => t.track === "points" && t.delta < 0 && isAdminGift(t));

  // Split money deductions by scope tag ([scope=real] | [scope=gifted]);
  // untagged fall back to a 50/50 marker so counts still balance the events.
  let realDed = 0,
    giftDed = 0,
    realDedCount = 0,
    giftDedCount = 0,
    untaggedDed = 0,
    untaggedCount = 0;
  for (const t of admDedMoney) {
    const n = `${t.note || ""} ${t.ref || ""}`;
    const abs = -t.delta;
    if (/\[scope=real\]/i.test(n)) {
      realDed += abs;
      realDedCount++;
    } else if (/\[scope=gifted\]/i.test(n)) {
      giftDed += abs;
      giftDedCount++;
    } else {
      untaggedDed += abs;
      untaggedCount++;
    }
  }
  // Attribute legacy untagged deductions proportionally so history still shows up.
  const giftCr = Math.max(w.giftedMoneyCents, w.adminTopupCents);
  const realCr = w.topupTotalCents;
  const totalCr = realCr + giftCr;
  const realShare = totalCr > 0 ? realCr / totalCr : 1;
  const legacyReal = Math.round(untaggedDed * realShare);
  realDed += legacyReal;
  giftDed += Math.max(0, untaggedDed - legacyReal);

  // Cancellations: prepaid refund with ref=cancel-account:<username>
  const cancelTxns = w.txns.filter(
    (t) =>
      t.track === "prepaid" &&
      t.delta > 0 &&
      (t.kind || "").toLowerCase() === "refund" &&
      (t.ref || "").startsWith("cancel-account:"),
  );
  const cancelCount = cancelTxns.length;
  const refundedCredits = cancelTxns.reduce((s, t) => s + t.delta, 0);

  const totalDedCount =
    admDedMoney.length + admDedPrepaid.length + admDedPoints.length + cancelCount;
  const cancellableAccts = accts.filter((a) => a.status !== "expired");

  const cancelMut = useMutation({
    mutationFn: async () => {
      if (!cancelId) throw new Error("Pick an account to cancel");
      return (api.accounts as any).cancelPrepaid(cancelId, {
        refund: cancelRefund,
        reason: cancelReason || "Admin cancellation",
      });
    },
    onSuccess: (res: any) => {
      toast.success(
        res.refunded
          ? "Subscription cancelled — 1 prepaid credit refunded"
          : "Subscription cancelled",
      );

      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["wallet-txns-all"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      qc.invalidateQueries({ queryKey: ["user-activity", u.telegramId] });
      setCancelOpen(false);
      setCancelId("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <>
      <DashCard
        title="Admin deductions & cancellations"
        icon={<Minus className="h-4 w-4" />}
        meta={`${totalDedCount} events · reasons kept in audit log & sent to user`}
      >
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <BigStat
            tone="rose"
            label="Reduced · real top-up"
            value={formatMoney(realDed)}
            sub={`${realDedCount + Math.round(untaggedCount * realShare)} events`}
          />
          <BigStat
            tone="primary"
            label="Reduced · gifted top-up"
            value={formatMoney(giftDed)}
            sub={`${giftDedCount + Math.max(0, untaggedCount - Math.round(untaggedCount * realShare))} events`}
          />
          <BigStat
            tone="primary"
            label="Reduced · prepaid credits"
            value={admDedPrepaid.reduce((s, t) => s + -t.delta, 0)}
            sub={`${admDedPrepaid.length} events`}
          />
          <BigStat
            tone="rose"
            label="Reduced · points"
            value={admDedPoints.reduce((s, t) => s + -t.delta, 0).toLocaleString()}
            sub={`${admDedPoints.length} events`}
          />
          <BigStat
            tone="primary"
            label="Cancelled subscriptions"
            value={cancelCount}
            sub={refundedCredits ? `${refundedCredits} credits refunded` : "no refunds issued"}
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" onClick={() => onGrant(u, "money", "deduct", "real")}>
            <Minus className="mr-1 h-3.5 w-3.5" /> Reduce real top-up
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onGrant(u, "money", "deduct", "gifted")}
          >
            <Minus className="mr-1 h-3.5 w-3.5" /> Reduce gifted top-up
          </Button>
          <Button size="sm" variant="outline" onClick={() => onGrant(u, "prepaid", "deduct")}>
            <Minus className="mr-1 h-3.5 w-3.5" /> Reduce prepaid
          </Button>
          <Button size="sm" variant="outline" onClick={() => onGrant(u, "points", "deduct")}>
            <Minus className="mr-1 h-3.5 w-3.5" /> Reduce points
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={cancellableAccts.length === 0}
            onClick={() => {
              setCancelId(cancellableAccts[0]?.id ?? "");
              setCancelReason("Admin cancellation");
              setCancelRefund(true);
              setCancelOpen(true);
            }}
          >
            <Minus className="mr-1 h-3.5 w-3.5" /> Cancel subscription
          </Button>
        </div>
      </DashCard>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Cancel a subscription</DialogTitle>
            <DialogDescription>
              Revoke a live account for {u.telegramName || u.telegramId}. Optionally refund 1
              prepaid credit — perfect for prepaid-funded subscriptions the user wants to swap out.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <div className="mono mb-1 text-xs text-muted-foreground">Account to cancel</div>
              <select
                className="w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
                value={cancelId}
                onChange={(e) => setCancelId(e.target.value)}
              >
                {cancellableAccts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.username} · {a.protocol.toUpperCase()} · {a.status}
                    {a.expiresAt ? ` · exp ${formatDate(a.expiresAt)}` : ""}
                  </option>
                ))}
                {cancellableAccts.length === 0 && <option value="">No active accounts</option>}
              </select>
            </div>
            <div>
              <div className="mono mb-1 text-xs text-muted-foreground">
                Reason (shown to user & audit log)
              </div>
              <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/20 p-3 text-sm">
              <input
                type="checkbox"
                checked={cancelRefund}
                onChange={(e) => setCancelRefund(e.target.checked)}
              />
              <span>Refund 1 prepaid credit (leave off for topup / points / manual accounts)</span>
            </label>
            <div className="rounded-md border border-primary/20 bg-primary/5 p-3 text-xs text-muted-foreground">
              Currently <span className="mono text-foreground">{cancelCount}</span> subscription(s)
              cancelled for this user, refunding{" "}
              <span className="mono text-foreground">{refundedCredits}</span> prepaid credit(s).
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              Close
            </Button>
            <Button
              variant="destructive"
              disabled={cancelMut.isPending || !cancelId}
              onClick={() => cancelMut.mutate()}
            >
              <Minus className="mr-1 h-4 w-4" /> Cancel subscription
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SupportMuteControl({ telegramId }: { telegramId: string }) {
  const qc = useQueryClient();
  const key = ["support-mute", telegramId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api.support.getMute(telegramId),
    staleTime: 30_000,
  });
  const mute = (data as any)?.muted ?? (data as any)?.mute ?? null;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [customMins, setCustomMins] = useState<number>(60);

  const setMute = useMutation({
    mutationFn: (mins: number) => (api.support as any).setMute(telegramId, mins, reason),
    onSuccess: (res: any) => {
      toast.success(res.muted ? "Support muted" : "Support unmuted");

      qc.invalidateQueries({ queryKey: key });
      setOpen(false);
      setReason("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const isMuted = !!mute;
  const remaining = mute?.until ? new Date(mute.until).getTime() - Date.now() : 0;
  const label =
    isMuted && remaining > 0
      ? `Muted · ${remaining > 86400000 ? `${Math.ceil(remaining / 86400000)}d` : remaining > 3600000 ? `${Math.ceil(remaining / 3600000)}h` : `${Math.max(1, Math.ceil(remaining / 60000))}m`}`
      : "Mute support";

  return (
    <>
      <Button
        size="sm"
        variant={isMuted ? "default" : "outline"}
        className={isMuted ? "bg-warning text-black hover:bg-warning/90" : ""}
        onClick={() => setOpen(true)}
      >
        <ShieldCheck className="mr-1 h-3.5 w-3.5" /> {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Support mute</DialogTitle>
            <DialogDescription>
              While muted, this user's DMs to the support bot are dropped and they see a notice with
              the remaining time and your reason.
              {isMuted && mute?.until && (
                <div className="mt-1 text-warning">
                  Currently muted until {new Date(mute.until).toLocaleString()}
                  {mute.reason ? ` — “${mute.reason}”` : ""}
                </div>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <label className="text-xs font-medium">Reason (shown to user)</label>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Please wait for our reply"
              />
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {[
                { m: 60, label: "1 hour" },
                { m: 60 * 24, label: "1 day" },
                { m: 60 * 24 * 7, label: "1 week" },
                { m: 60 * 24 * 30, label: "1 month" },
              ].map((p) => (
                <Button
                  key={p.m}
                  size="sm"
                  variant="outline"
                  disabled={setMute.isPending}
                  onClick={() => setMute.mutate(p.m)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="text-xs font-medium">Custom (minutes)</label>
                <NumberField
                  min={1}
                  value={customMins}
                  onChange={(e) => setCustomMins(Math.max(1, +e.target.value || 1))}
                />
              </div>
              <Button
                size="sm"
                disabled={setMute.isPending}
                onClick={() => setMute.mutate(customMins)}
              >
                Mute
              </Button>
            </div>
          </div>
          <DialogFooter>
            {isMuted && (
              <Button
                variant="outline"
                disabled={setMute.isPending}
                onClick={() => setMute.mutate(0)}
              >
                Unmute now
              </Button>
            )}
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
