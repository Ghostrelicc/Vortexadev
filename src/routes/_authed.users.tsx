import { GiveawayDialog } from "@/components/accounts/giveaway-dialog";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, Suspense } from "react";
import type { ReactNode } from "react";
import { CountryFlag } from "@/components/ui/country-flag";
import { toast } from "@/lib/toast";
import { api, formatBytes, formatDate, formatDateTime, formatMoney } from "@/lib/api";
import { exportBusinessWorkbook } from "@/lib/business-export";
import { accountUsedBytes, useNodeUserTotals } from "@/lib/node-user-usage-store";
import { Card } from "@/components/ui/card";
import { UserAutomationCard } from "@/components/user-automation-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Badge, StatusChip } from "@/components/ui/badge";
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
  MoreHorizontal,
  Minus,
  Plus,
  FileText,
  Mail,
  ExternalLink,
  MessageSquare,
  UserPlus,
  ShieldCheck,
  ShoppingBag,
} from "lucide-react";
import { Activity, Inbox } from "lucide-react";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { CardHeaderRow, CardHeaderHint } from "@/components/patterns/card-header";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/patterns/empty-state";
import type { BotUser, Account, Plan, GiftRedemption } from "@/lib/api";
import { nodeForKey, countryName } from "@/lib/nodes-store";

import { UsersSkeleton } from "@/components/skeletons";
import { ExpandedUser } from "@/components/users/detail-drawer";

import { EMPTY_WALLET, tgHref, tgUsername, initials } from "@/components/users/shared";
import type { WalletTxn, PerUserWallet } from "@/components/users/shared";

/* Per-user funding tags moved to VPN accounts page — each account carries
 * its own activation-source tag there. Wallet page keeps the full
 * per-track breakdown. */

export const Route = createFileRoute("/_authed/users")({
  head: () => ({
    meta: [
      { title: "Telegram Users — ReignovaX VPN" },
      { name: "description", content: "Manage Telegram customers in ReignovaX VPN." },
      { property: "og:title", content: "Telegram Users — ReignovaX VPN" },
      { property: "og:description", content: "Manage Telegram customers in ReignovaX VPN." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => ({
    tg: typeof s.tg === "string" ? s.tg : undefined,
  }),
  component: UsersPage,
});

function UsersPage() {
  const qc = useQueryClient();
  const { data: users = [], isLoading } = useQuery({
    queryKey: ["users"],
    queryFn: () => api.users.list(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: accounts = [] } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accounts.list(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["payments-approved"],
    queryFn: () => api.payments.list("approved"),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: plans = [] } = useQuery({
    queryKey: ["plans"],
    queryFn: () => api.plans.list(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: walletTxns = [] } = useQuery({
    queryKey: ["wallet-txns-all"],
    queryFn: () => api.invoices.txns(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: walletSummary } = useQuery({
    queryKey: ["wallet-summary"],
    queryFn: () => api.wallet.summary(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: invoices = [] } = useQuery({
    queryKey: ["invoices"],
    queryFn: () => api.invoices.list(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const { data: giftData } = useQuery({
    queryKey: ["gift-codes"],
    queryFn: () => api.gifts.list(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const { data: auditLogs = [] } = useQuery({
    queryKey: ["logs", "business-export"],
    queryFn: () => api.logs.list(undefined, 5000),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  // Authoritative per-account usage (the measured node ledger), so the
  // spreadsheet matches the panel instead of the lagging DB column.
  const exportUserTotals = useNodeUserTotals();
  const exportUsedBytes = useMemo(() => {
    const out: Record<string, number> = {};
    for (const a of accounts) out[String(a.id)] = accountUsedBytes(a, exportUserTotals);
    return out;
  }, [accounts, exportUserTotals]);

  const pointsPerUnit = settings?.pointsPerUnit ?? 1;

  const [q, setQ] = useState("");
  const { tg: tgParam } = Route.useSearch();
  const [openId, setOpenId] = useState<string | null>(tgParam ?? null);
  // Follow deep-links from other pages (wallet ledger → user profile).
  useEffect(() => {
    if (tgParam) setOpenId(tgParam);
  }, [tgParam]);
  const [grantOpen, setGrantOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<BotUser | null>(null);
  const [dmOpen, setDmOpen] = useState(false);
  const [dmTarget, setDmTarget] = useState<BotUser | null>(null);
  const [dmText, setDmText] = useState("");
  const [invoiceOpen, setInvoiceOpen] = useState<any | null>(null);
  const [giveawayOpen, setGiveawayOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkTarget, setBulkTarget] = useState<"filtered" | "all">("filtered");
  const [bulkAction, setBulkAction] = useState<
    "message" | "reset_traffic" | "gift_points" | "gift_topup" | "gift_prepaid"
  >("message");
  const [bulkText, setBulkText] = useState("");
  const [bulkAmount, setBulkAmount] = useState<number>(0);
  const [bulkPlanId, setBulkPlanId] = useState<string>("");
  const [bulkQty, setBulkQty] = useState<number>(1);
  const [bulkReason, setBulkReason] = useState("Bulk action");
  const [tab, setTab] = useState<"active" | "blocked">("active");
  const [blockDialog, setBlockDialog] = useState<BotUser | null>(null);
  const [blockReasonInput, setBlockReasonInput] = useState("");

  // Fuzzy invoice lookup: ref is "order:XXX" — try direct id, endsWith, or number.
  function findInvoice(orderId: string): any | null {
    if (!orderId) return null;
    const list = invoices as any[];
    return (
      list.find((i) => i.id === orderId) ||
      list.find((i) => i.id.endsWith(orderId)) ||
      list.find((i) => i.number.includes(orderId)) ||
      null
    );
  }
  function openInvoice(orderId: string) {
    const found = findInvoice(orderId);
    if (found) setInvoiceOpen(found);
    else toast.error(`Invoice ${orderId} not indexed yet`);
  }
  const [grant, setGrant] = useState<{
    track: "points" | "money" | "prepaid";
    mode: "add" | "deduct";
    amount: number;
    reason: string;
    planId: string;
    customMessage: string;
    invoiceRef: string;
    moneyScope: "any" | "real" | "gifted";
  }>({
    track: "points",
    mode: "add",
    amount: 300,
    reason: "Admin credit",
    planId: "",
    customMessage: "",
    invoiceRef: "",
    moneyScope: "any",
  });

  const redemptions: GiftRedemption[] = giftData?.redemptions ?? [];
  const planNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of plans as Plan[]) m.set(p.id, p.name || p.id);
    return m;
  }, [plans]);

  const byTg = useMemo(() => {
    const accMap = new Map<string, Account[]>();
    for (const a of accounts) {
      if (!a.telegramId) continue;
      const arr = accMap.get(a.telegramId) ?? [];
      arr.push(a);
      accMap.set(a.telegramId, arr);
    }
    const payMap = new Map<string, any[]>();
    for (const p of payments) {
      const arr = payMap.get(p.telegramId) ?? [];
      arr.push(p);
      payMap.set(p.telegramId, arr);
    }
    const walletMap = new Map<string, PerUserWallet>();
    const ensure = (tg: string) => {
      let w = walletMap.get(tg);
      if (!w) {
        w = { ...EMPTY_WALLET, txns: [] };
        walletMap.set(tg, w);
      }
      return w;
    };
    for (const t of walletTxns as WalletTxn[]) {
      if (!t.telegram_id) continue;
      const w = ensure(t.telegram_id);
      w.txns.push(t);
      const kind = (t.kind || "").toLowerCase();
      const isGift = kind === "gift";
      const isTopup = kind === "topup";
      const noteRef = ((t.note || "") + " " + (t.ref || "") + " " + kind).toLowerCase();
      const isDiscount = /discount|coupon|promo/.test(noteRef);
      // Broadened to catch "referee-bonus", "referrer-bonus", "refer", "invite", …
      const isReferral = /refer(r|ee|ral|rer)?|invit/.test(noteRef);
      const isGiftCode = /gift.?code|redeem|claim/.test(noteRef);
      const hasAdmin = !!t.admin_actor;
      if (t.track === "points") {
        if (t.delta < 0) w.spentPoints += -t.delta;
        // Referral rewards live in their own bucket — do NOT double-count as gift/admin.
        if (t.delta > 0 && isGift && !isReferral) w.giftedPoints += t.delta;
        if (t.delta > 0 && isTopup) w.purchasedPoints += t.delta;
        if (t.delta > 0 && hasAdmin && !isReferral) w.adminPoints += t.delta;
        if (t.delta > 0 && isReferral) {
          w.referralPoints += t.delta;
          w.referralCount += 1;
        }
        if (t.delta > 0 && isGiftCode && !hasAdmin) {
          w.giftCodePoints += t.delta;
          w.giftCodeCount += 1;
        }
        if (t.delta > 0 && isDiscount) w.couponPointsSaved += t.delta;
        // Account/plan purchases with points: kind='spend' + ref='order:...'
        if (t.delta < 0 && (kind === "spend" || /^order:/i.test(t.ref || ""))) {
          w.pointsSpentOnAccounts += -t.delta;
          w.pointsAccountsCount += 1;
        }
      } else if (t.track === "money") {
        if (t.delta < 0) w.spentMoneyCents += -t.delta;
        if (t.delta > 0 && isGift) w.giftedMoneyCents += t.delta;
        if (t.delta > 0 && isTopup) {
          w.topupTotalCents += t.delta;
          w.topupCount += 1;
          if (isDiscount) w.discountTopupCents += t.delta;
        }
        if (t.delta > 0 && hasAdmin && isGift) w.adminTopupCents += t.delta;
      } else if (t.track === "prepaid") {
        if (t.delta < 0) w.spentPrepaid += -t.delta;
        if (t.delta > 0 && isGift) w.giftedPrepaid += t.delta;
        if (t.delta > 0 && isTopup) {
          w.purchasedPrepaid += t.delta;
          if (isDiscount) w.discountPrepaid += t.delta;
        }
        if (t.delta > 0 && hasAdmin) w.adminPrepaid += t.delta;
      }
    }
    const redMap = new Map<string, { coupons: GiftRedemption[]; giftPoints: GiftRedemption[] }>();
    for (const r of redemptions) {
      if (!r.telegramId) continue;
      const bucket = redMap.get(r.telegramId) ?? { coupons: [], giftPoints: [] };
      const type = r.rewardType || "points";
      if (type === "points") bucket.giftPoints.push(r);
      else bucket.coupons.push(r);
      redMap.set(r.telegramId, bucket);
    }
    // Referrals: `bot_users.referred_by` stores the referrer's telegram_id
    // (see backend _bot_user_upsert). Historically some rows may still hold
    // a referral code, so we accept both by keying maps on tg-id AND code.
    const refMap = new Map<string, BotUser[]>(); // key = referrer tg-id
    const codeToUser = new Map<string, BotUser>(); // referral code → owner
    const tgToUser = new Map<string, BotUser>(); // telegram id → user
    for (const usr of users) {
      if (usr.referralCode) codeToUser.set(usr.referralCode, usr);
      if (usr.telegramId) tgToUser.set(usr.telegramId, usr);
    }
    for (const usr of users) {
      if (!usr.referredBy) continue;
      // Index by every value the referrer could plausibly be looked up under:
      // (a) the raw stored value, (b) the resolved owner's telegram_id, and
      // (c) the resolved owner's referral_code. This makes refMap.get() work
      // whether we query with a tg-id or a legacy referral code.
      const owner = tgToUser.get(usr.referredBy) ?? codeToUser.get(usr.referredBy);
      const keys = new Set<string>([usr.referredBy]);
      if (owner?.telegramId) keys.add(owner.telegramId);
      if (owner?.referralCode) keys.add(owner.referralCode);
      for (const key of keys) {
        const arr = refMap.get(key) ?? [];
        if (!arr.some((x) => x.telegramId === usr.telegramId)) arr.push(usr);
        refMap.set(key, arr);
      }
    }
    return { accMap, payMap, walletMap, redMap, refMap, codeToUser, tgToUser };
  }, [accounts, payments, walletTxns, walletSummary, redemptions, users]);

  const activeUsers = useMemo(() => users.filter((u: any) => !u.blocked), [users]);
  const blockedUsers = useMemo(() => users.filter((u: any) => !!u.blocked), [users]);
  const source = tab === "blocked" ? blockedUsers : activeUsers;
  const filtered = useMemo(
    () =>
      source.filter(
        (u: any) =>
          !q.trim() ||
          u.telegramId.includes(q) ||
          (u.telegramName || "").toLowerCase().includes(q.toLowerCase()) ||
          (u.referralCode || "").toLowerCase().includes(q.toLowerCase()),
      ),
    [source, q],
  );

  const totals = useMemo(() => {
    let pts = 0,
      spent = 0,
      money = 0,
      prepaid = 0;
    let realTopup = 0,
      giftedTopup = 0,
      realPrepaid = 0,
      giftedPrepaid = 0;
    let couponTopup = 0,
      couponPrepaid = 0,
      giftCodePoints = 0;
    for (const u of users) pts += u.points;
    let paidTopupSpent = 0,
      giftedTopupSpent = 0,
      directPayments = 0,
      planSales = 0;
    for (const p of payments) {
      const src = (p.paidWith || "").toLowerCase();
      const cash = p.funding?.cashCents ?? (src === "manual" || !src ? p.amountCents : 0);
      spent += cash;
      if (cash > 0) directPayments += 1;
      planSales += p.amountCents;
      paidTopupSpent += p.funding?.paidTopupCents ?? (src === "topup" ? p.amountCents : 0);
      giftedTopupSpent += p.funding?.giftedTopupCents ?? (src === "gift" ? p.amountCents : 0);
    }

    for (const w of byTg.walletMap.values()) {
      realTopup += w.topupTotalCents;
      giftedTopup += w.adminTopupCents + Math.max(0, w.giftedMoneyCents - w.adminTopupCents);
      realPrepaid += w.purchasedPrepaid;
      giftedPrepaid += w.adminPrepaid + Math.max(0, w.giftedPrepaid - w.adminPrepaid);
      couponTopup += w.discountTopupCents;
      couponPrepaid += w.discountPrepaid;
      giftCodePoints += w.giftCodePoints;
    }
    return {
      pts,
      spent,
      directPayments,
      planSales,
      paidTopupSpent,
      giftedTopupSpent,
      money,
      prepaid,
      realTopup,
      giftedTopup,
      realPrepaid,
      giftedPrepaid,
      couponTopup,
      couponPrepaid,
      giftCodePoints,
    };
  }, [users, payments, walletSummary, byTg]);

  const walletFunding = walletSummary?.funding ?? [];
  const formatFunding = (key: "paidCents" | "giftedCents") =>
    walletFunding
      .filter((bucket) => bucket[key] > 0)
      .map((bucket) =>
        new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: bucket.currency === "PKR" ? "PKR" : "USD",
        }).format(bucket[key] / 100),
      )
      .join(" · ");

  const resetTrial = useMutation({
    mutationFn: (id: string) => api.users.resetTrial(id),
    onSuccess: () => {
      toast.success("Trial reset allowed", { important: true });
      qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const blockMut = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      (api.users as any).block(id, reason),
    onSuccess: () => {
      toast.success("User blocked from bot", { important: true });
      qc.invalidateQueries({ queryKey: ["users"] });
      setBlockDialog(null);
      setBlockReasonInput("");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const unblockMut = useMutation({
    mutationFn: (id: string) => api.users.unblock(id),
    onSuccess: () => {
      toast.success("User unblocked", { important: true });
      qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function openGrant(
    u: BotUser,
    track: "points" | "money" | "prepaid" = "points",
    mode: "add" | "deduct" = "add",
    moneyScope: "any" | "real" | "gifted" = "any",
    reasonOverride?: string,
  ) {
    setGrantTarget(u);
    const planList = plans as Plan[];
    const firstPlan = (planList.find((p) => p.active !== false) ?? planList[0])?.id ?? "";
    setGrant({
      track,
      mode,
      amount: track === "money" ? 5 : track === "prepaid" ? 1 : 300,
      reason:
        reasonOverride ??
        (mode === "deduct"
          ? track === "money"
            ? moneyScope === "real"
              ? "Admin deduction · real top-up"
              : moneyScope === "gifted"
                ? "Admin deduction · gifted top-up"
                : "Admin deduction"
            : track === "prepaid"
              ? "Admin plan revoke"
              : "Admin deduction"
          : track === "money"
            ? "Admin top-up"
            : track === "prepaid"
              ? "Admin plan credit"
              : "Admin credit"),
      planId: firstPlan,
      customMessage: "",
      invoiceRef: "",
      moneyScope,
    });

    setGrantOpen(true);
  }

  const doGrant = useMutation({
    mutationFn: async () => {
      if (!grantTarget) return;
      const amt = Number(grant.amount) || 0;
      const abs = Math.abs(amt);
      const nativeAbs = grant.track === "money" ? Math.round(abs * 100) : Math.round(abs);
      const native = grant.mode === "deduct" ? -nativeAbs : nativeAbs;
      if (!native) throw new Error("Amount must be non-zero");
      if (grant.track === "prepaid" && !grant.planId) throw new Error("Pick a plan first");
      return (api.wallet as any).gift(
        grantTarget.telegramId,
        grant.track,
        native,
        grant.reason || "Admin credit",
        grant.track === "prepaid" ? grant.planId : undefined,
        {
          customMessage: grant.customMessage,
          invoiceRef: grant.invoiceRef,
          moneyScope: grant.moneyScope,
        },
      );
    },
    onSuccess: () => {
      toast.success(
        `${grant.mode === "deduct" ? "Deducted" : "Credited"} ${grant.track} for ${grantTarget?.telegramName || grantTarget?.telegramId}`,
        { important: true },
      );
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      qc.invalidateQueries({ queryKey: ["wallet-txns-all"] });
      if (grantTarget)
        qc.invalidateQueries({ queryKey: ["user-activity", grantTarget.telegramId] });
      setGrantOpen(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const sendDm = useMutation({
    mutationFn: async () => {
      if (!dmTarget) throw new Error("No user selected");
      const text = dmText.trim();
      if (!text) throw new Error("Message is empty");
      return api.support.reply(dmTarget.telegramId, text);
    },
    onSuccess: () => {
      toast.success(
        `Message sent to ${dmTarget?.telegramName || dmTarget?.telegramId} — reply lands in the ticket queue.`,
        { important: true },
      );
      setDmOpen(false);
      setDmText("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function openDm(u: BotUser) {
    setDmTarget(u);
    setDmText("");
    setDmOpen(true);
  }

  // Inline command-bar action: fires immediately without opening the dialog.
  // Prepaid still needs the dialog because it requires a planId.
  const quickGrant = useMutation({
    mutationFn: async (input: {
      user: BotUser;
      track: "points" | "money";
      mode: "add" | "deduct";
      amount: number;
    }) => {
      const abs = Math.abs(Number(input.amount) || 0);
      if (!abs) throw new Error("Enter an amount");
      const nativeAbs = input.track === "money" ? Math.round(abs * 100) : Math.round(abs);
      const native = input.mode === "deduct" ? -nativeAbs : nativeAbs;
      const reason =
        input.mode === "deduct"
          ? input.track === "money"
            ? "Admin deduction"
            : "Admin deduction"
          : input.track === "money"
            ? "Admin top-up"
            : "Admin credit";
      await api.wallet.gift(input.user.telegramId, input.track, native, reason);
      return input;
    },
    onSuccess: (input) => {
      const label = input.track === "money" ? "top-up" : "points";
      toast.success(`${input.mode === "deduct" ? "Deducted" : "Added"} ${input.amount} ${label}`, {
        important: true,
      });
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      qc.invalidateQueries({ queryKey: ["wallet-txns-all"] });
      qc.invalidateQueries({ queryKey: ["user-activity", input.user.telegramId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function copy(text: string, label = "Copied") {
    navigator.clipboard.writeText(text).then(() => toast.success(label, { important: true }));
  }

  if (isLoading && !users.length) return <UsersSkeleton />;
  return (
    <PageBody>
      <PageHeader
        icon={UsersIcon}
        eyebrow={`Telegram users · ${users.length.toLocaleString()} registered`}
        title="Bot clients"
        description="Click a row to expand full history."
        actions={
          <>
            <div className="relative min-w-0 flex-1 sm:w-72">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-9 pl-8"
                placeholder="Search name, ID, ref code…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <Button variant="outline" size="sm" onClick={() => setGiveawayOpen(true)}>
              Giveaway
            </Button>
            <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)}>
              <Sparkles className="mr-1 h-3.5 w-3.5" /> Bulk actions
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                exportBusinessWorkbook({
                  users,
                  accounts,
                  payments,
                  wallet: walletTxns.map((t) => ({
                    ...t,
                    amountCents: t.delta,
                    balanceAfterCents: t.balance_after,
                    telegramId: t.telegram_id,
                  })),

                  logs: auditLogs,
                  // Same authoritative usage figure the panel shows on screen.
                  usedBytesByAccount: exportUsedBytes,
                  pointsPerUnit,
                })
              }
            >
              <Download className="mr-1 h-3.5 w-3.5" /> Export XLS
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <StatCard
          label="Users shown"
          value={filtered.length.toLocaleString()}
          icon={UsersIcon}
          tone="primary"
          hint={
            filtered.length === users.length
              ? `all ${users.length.toLocaleString()} · no filter`
              : `of ${users.length.toLocaleString()} total`
          }
        />
        <StatCard
          label="Points in circulation"
          value={totals.pts.toLocaleString()}
          icon={Coins}
          tone="warning"
          hint={
            <>
              ≈{" "}
              {(totals.pts / pointsPerUnit).toLocaleString(undefined, { maximumFractionDigits: 2 })}{" "}
              PKR · {(totals.giftCodePoints ?? 0).toLocaleString()} from codes
            </>
          }
        />
        <StatCard
          label="Paid wallet deposits"
          value={walletSummary ? formatFunding("paidCents") || "None" : "—"}
          icon={Banknote}
          trend="up"
          tone="success"
          hint={
            <>
              <Link
                to="/wallet-tracks"
                search={{ tab: "approvals" }}
                className="underline decoration-dotted underline-offset-2 hover:text-primary"
              >
                {walletSummary?.pending?.topup ?? 0} pending
              </Link>
              {formatFunding("giftedCents") ? ` · ${formatFunding("giftedCents")} gifted` : ""}
            </>
          }
        />
        <StatCard
          label="Prepaid bundles"
          value={(totals.realPrepaid ?? 0).toLocaleString()}
          icon={Package}
          tone="info"
          hint={
            <>
              {(totals.giftedPrepaid ?? 0).toLocaleString()} gifted ·{" "}
              {(totals.couponPrepaid ?? 0).toLocaleString()} coupon
            </>
          }
        />
        <StatCard
          label="Direct payments received"
          value={formatMoney(totals.spent)}
          icon={TrendingUp}
          trend="up"
          tone="success"
          hint={`${totals.directPayments} approved payments`}
        />
        <StatCard
          label="Plan purchases"
          value={formatMoney(totals.planSales)}
          icon={ShoppingBag}
          tone="primary"
          hint={`${formatMoney(totals.paidTopupSpent)} paid top-up · ${formatMoney(totals.giftedTopupSpent)} gifted top-up`}
        />
      </div>

      {/* User directory */}
      <Card className="overflow-hidden">
        <CardHeaderRow
          icon={UsersIcon}
          title="User directory"
          subtitle={
            <CardHeaderHint>
              {filtered.length.toLocaleString()} shown · {source.length.toLocaleString()} {tab}
            </CardHeaderHint>
          }
          meta={
            <div className="flex items-center gap-0.5 rounded-lg border border-border/60 bg-muted/20 p-0.5">
              {[
                { k: "active" as const, label: "Active", n: activeUsers.length },
                { k: "blocked" as const, label: "Blocked", n: blockedUsers.length },
              ].map((t) => (
                <button
                  key={t.k}
                  onClick={() => setTab(t.k)}
                  className={cn(
                    "focus-ring rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                    tab === t.k
                      ? "bg-background text-foreground elev-1"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.label}
                  <span className="mono ml-1.5 tabular-nums text-caption opacity-70">{t.n}</span>
                </button>
              ))}
            </div>
          }
        />

        <ul className="divide-y divide-border/50">
          {filtered.map((u: any) => {
            const accts = byTg.accMap.get(u.telegramId) ?? [];
            const pays = (byTg.payMap.get(u.telegramId) ?? []).filter(
              (p) => !/admin prepaid gift/i.test(p.note || ""),
            );
            const w = byTg.walletMap.get(u.telegramId) ?? EMPTY_WALLET;
            const red = byTg.redMap.get(u.telegramId) ?? { coupons: [], giftPoints: [] };
            const online = accts.reduce((s, a) => s + (a.online || 0), 0);
            const active = accts.filter(
              (a) => a.status === "active" || a.status === "trial",
            ).length;
            const isOpen = openId === u.telegramId;
            const username = tgUsername(u.telegramName);
            // Last connected node — deterministic assignment until Phase-2 fan-out lands.
            const lastActiveAcct = accts
              .slice()
              .sort(
                (a, b) =>
                  (b.online || 0) - (a.online || 0) || (b.usedBytes || 0) - (a.usedBytes || 0),
              )[0];
            const lastNode = lastActiveAcct ? nodeForKey(lastActiveAcct.id) : null;
            const nodeIsLive = (lastActiveAcct?.online || 0) > 0;

            return (
              <li
                key={u.telegramId}
                className={cn(
                  "rail transition-colors",
                  isOpen ? "rail-primary bg-primary/[0.05]" : "hover:bg-muted/20",
                )}
              >
                {/* Compact row. A div, not a button: the "invited by" control
                    inside is its own button, and nested buttons break hydration. */}
                <div
                  onClick={() => setOpenId(isOpen ? null : u.telegramId)}
                  className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left"
                >
                  {/* Identity avatar */}
                  <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 font-display text-xs font-semibold text-primary ring-1 ring-primary/20">
                    {initials(u.telegramName || u.telegramId || "?")}
                    {online > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-success online-dot-glow ring-2 ring-card" />
                    )}
                  </span>

                  {/* Identity text */}
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate font-display text-sm font-semibold">
                        {username
                          ? `@${username}`
                          : u.telegramName ||
                            (u.telegramId ? `User ${u.telegramId}` : "Unlinked user")}
                      </span>
                      {online > 0 && (
                        <StatusChip status="online" label={`${online} online`} size="sm" />
                      )}
                      {lastNode && (
                        <span
                          title={`${nodeIsLive ? "Currently on" : "Last connected via"} ${countryName(lastNode.country)} (${lastNode.id})`}
                          className={cn(
                            "mono inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-micro font-semibold",
                            nodeIsLive
                              ? "border-success/30 bg-success/10 text-success"
                              : "border-border/60 bg-muted/30 text-muted-foreground",
                          )}
                        >
                          <CountryFlag code={lastNode.country} className="h-2.5 rounded-[1px]" />
                          <span className="hidden sm:inline">{countryName(lastNode.country)}</span>
                          <span className="opacity-70">· {lastNode.id}</span>
                        </span>
                      )}
                      {u.botBlockedAt && (
                        <Badge variant="warning" size="xs">
                          Bot blocked
                        </Badge>
                      )}
                      {u.adminBlockedAt && (
                        <Badge variant="destructive" size="xs" title={u.adminBlockReason || ""}>
                          Admin blocked
                        </Badge>
                      )}
                    </div>
                    <div className="mono mt-1 truncate text-caption text-muted-foreground">
                      {u.telegramId} · Ref {u.referralCode || "—"} · {formatDate(u.joinedAt)}
                      {u.referredBy &&
                        (() => {
                          const ref =
                            byTg.tgToUser.get(u.referredBy) ?? byTg.codeToUser.get(u.referredBy);
                          return (
                            <>
                              {" · invited by "}
                              {ref ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpenId(ref.telegramId);
                                  }}
                                  className="text-primary hover:underline"
                                >
                                  {ref.telegramName || `@${ref.telegramId}`}
                                </button>
                              ) : (
                                <span className="text-foreground/80">code {u.referredBy}</span>
                              )}
                            </>
                          );
                        })()}
                    </div>
                  </div>

                  {/* Metric cluster (desktop) */}
                  <div className="hidden shrink-0 items-center gap-5 pr-1 sm:flex">
                    <RowMetric value={(u.points ?? 0).toLocaleString()} label="points" accent />
                    <RowMetric value={`${active}/${accts.length}`} label="accounts" />
                    <RowMetric value={`${pays.length}`} label="buys" />
                  </div>

                  {/* Metric cluster (mobile) */}
                  <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
                    <Badge variant="default" size="sm" className="mono">
                      {(u.points ?? 0).toLocaleString()} pts
                    </Badge>
                    <Badge variant="outline" size="sm" className="mono">
                      {active}/{accts.length}
                    </Badge>
                  </div>

                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-label={isOpen ? "Hide details" : "Show details"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenId(isOpen ? null : u.telegramId);
                    }}
                    className="focus-ring -mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted/40"
                  >
                    <ChevronDown
                      className={cn("h-4 w-4 transition-transform", isOpen && "rotate-180")}
                    />
                  </button>
                </div>

                {isOpen && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border/40 bg-background/30 px-4 py-2 text-xs">
                    {u.adminBlockedAt ? (
                      <>
                        <span className="text-destructive">
                          Admin-blocked {formatDate(u.adminBlockedAt)}
                          {u.adminBlockReason ? ` · ${u.adminBlockReason}` : ""}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7"
                          onClick={() => unblockMut.mutate(u.telegramId)}
                          disabled={unblockMut.isPending}
                        >
                          Unblock
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 border-destructive/40 text-destructive hover:bg-destructive/10"
                        onClick={() => {
                          setBlockDialog(u);
                          setBlockReasonInput("");
                        }}
                      >
                        Block from bot
                      </Button>
                    )}
                    {u.botBlockedAt && (
                      <span className="text-warning">
                        User blocked bot on {formatDate(u.botBlockedAt)}
                      </span>
                    )}
                  </div>
                )}
                {/* Expanded detail */}
                {isOpen && (
                  <ExpandedUser
                    u={u}
                    accts={accts}
                    pays={pays}
                    w={w}
                    red={red}
                    referred={
                      byTg.refMap.get(u.telegramId) ??
                      (u.referralCode ? byTg.refMap.get(u.referralCode) : undefined) ??
                      []
                    }
                    referrer={
                      u.referredBy
                        ? (byTg.tgToUser.get(u.referredBy) ??
                          byTg.codeToUser.get(u.referredBy) ??
                          null)
                        : null
                    }
                    onOpenUser={(id) => setOpenId(id)}
                    planNameById={planNameById}
                    onCopy={copy}
                    onGrant={openGrant}
                    onDm={openDm}
                    onInvoice={openInvoice}
                    onQuickGrant={(user, track, mode, amount) =>
                      quickGrant.mutate({ user, track, mode, amount })
                    }
                    quickPending={quickGrant.isPending}
                    onResetTrial={() => resetTrial.mutate(u.telegramId)}
                    resetting={resetTrial.isPending}
                  />
                )}
              </li>
            );
          })}
          {!isLoading && filtered.length === 0 && (
            <li className="p-4">
              <EmptyState
                inset
                icon={UsersIcon}
                title="No users match"
                description="Try a different search term or switch between the Active and Blocked tabs."
              />
            </li>
          )}
        </ul>
      </Card>

      {/* Grant dialog */}
      <Dialog open={grantOpen} onOpenChange={setGrantOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {grant.mode === "deduct" ? "Deduct " : "Give "}
              {grant.track === "points"
                ? "points"
                : grant.track === "money"
                  ? "top-up balance"
                  : "prepaid plan credit"}
            </DialogTitle>
            <DialogDescription>
              For {grantTarget?.telegramName || grantTarget?.telegramId}. Full audit log kept &amp;
              Telegram user is notified.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            {/* Mode toggle */}
            <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border/60 bg-muted/20 p-1">
              <Button
                type="button"
                size="sm"
                variant={grant.mode === "add" ? "default" : "ghost"}
                onClick={() =>
                  setGrant({
                    ...grant,
                    mode: "add",
                    reason:
                      grant.track === "money"
                        ? "Admin top-up"
                        : grant.track === "prepaid"
                          ? "Admin plan credit"
                          : "Admin credit",
                  })
                }
              >
                <Plus className="mr-1 h-3.5 w-3.5" /> Give
              </Button>
              <Button
                type="button"
                size="sm"
                variant={grant.mode === "deduct" ? "default" : "ghost"}
                onClick={() =>
                  setGrant({
                    ...grant,
                    mode: "deduct",
                    reason:
                      grant.track === "money"
                        ? "Admin deduction"
                        : grant.track === "prepaid"
                          ? "Admin plan revoke"
                          : "Admin deduction",
                  })
                }
              >
                <Minus className="mr-1 h-3.5 w-3.5" /> Deduct
              </Button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={grant.track === "points" ? "default" : "outline"}
                onClick={() => setGrant({ ...grant, track: "points" })}
              >
                <Coins className="mr-1 h-3.5 w-3.5" />
                Points
              </Button>
              <Button
                type="button"
                size="sm"
                variant={grant.track === "money" ? "default" : "outline"}
                onClick={() => setGrant({ ...grant, track: "money" })}
              >
                <Banknote className="mr-1 h-3.5 w-3.5" />
                Top-up
              </Button>
              <Button
                type="button"
                size="sm"
                variant={grant.track === "prepaid" ? "default" : "outline"}
                onClick={() =>
                  setGrant({
                    ...grant,
                    track: "prepaid",
                    planId: grant.planId || (plans as Plan[])[0]?.id || "",
                  })
                }
              >
                <Package className="mr-1 h-3.5 w-3.5" />
                Prepaid
              </Button>
            </div>
            {grant.track === "prepaid" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  Plan <span className="text-muted-foreground">(hidden plans are allowed)</span>
                </label>
                <select
                  aria-label="Plan for this credit"
                  className="h-9 w-full rounded-md border border-input bg-background px-2"
                  value={grant.planId}
                  onChange={(e) => setGrant({ ...grant, planId: e.target.value })}
                >
                  <option value="">Select plan…</option>
                  {(plans as Plan[]).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.active === false ? " (not on sale)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {(() => {
              const w = grantTarget
                ? (byTg.walletMap.get(grantTarget.telegramId) ?? EMPTY_WALLET)
                : EMPTY_WALLET;
              const bal =
                grant.track === "points"
                  ? `${(grantTarget?.points ?? 0).toLocaleString()} pts`
                  : grant.track === "money"
                    ? formatMoney(w.moneyCents)
                    : `${w.prepaidCount} ${w.prepaidCount === 1 ? "plan" : "plans"}`;
              return (
                <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-xs">
                  <div className="mono text-muted-foreground">
                    Current {grant.track === "prepaid" ? "prepaid plans" : `${grant.track} balance`}
                  </div>
                  <div className="font-display text-[1.1rem] font-semibold tabular-nums text-primary">
                    {bal}
                  </div>
                </div>
              );
            })()}

            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {grant.mode === "deduct" ? "Amount to deduct" : "Amount to give"}{" "}
                <span className="text-muted-foreground">
                  ({grant.track === "points" ? "points" : grant.track === "money" ? "USD" : "plans"}
                  )
                </span>
              </label>
              <NumberField
                min={0}
                step="1"
                value={grant.amount}
                onChange={(e) => setGrant({ ...grant, amount: Math.abs(+e.target.value) })}
              />
              <div className="flex flex-wrap gap-1.5">
                {[100, 300, 600, 1500, 3000].map((v) => (
                  <Button
                    key={v}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => setGrant({ ...grant, amount: v })}
                  >
                    {grant.mode === "deduct" ? "−" : "+"}
                    {v}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                Reason{" "}
                <span className="text-muted-foreground">(saved to audit log · shown to user)</span>
              </label>
              <Input
                value={grant.reason}
                onChange={(e) => setGrant({ ...grant, reason: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                Custom message to user{" "}
                <span className="text-muted-foreground">(optional · sent in Telegram)</span>
              </label>
              <textarea
                className="min-h-[70px] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                placeholder="e.g. Thanks for your patience — enjoy this on us."
                value={grant.customMessage}
                onChange={(e) => setGrant({ ...grant, customMessage: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGrantOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => doGrant.mutate()}
              disabled={
                doGrant.isPending || !grant.amount || (grant.track === "prepaid" && !grant.planId)
              }
              variant={grant.mode === "deduct" ? "destructive" : "default"}
            >
              {grant.mode === "deduct" ? (
                <>
                  <Minus className="mr-1 h-4 w-4" /> Deduct now
                </>
              ) : (
                <>
                  <Gift className="mr-1 h-4 w-4" /> Give now
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DM dialog — sends via support system; user replies land in ticket queue */}
      <Dialog open={dmOpen} onOpenChange={setDmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Message {dmTarget?.telegramName || dmTarget?.telegramId}</DialogTitle>
            <DialogDescription>
              Sent via the support bot. Any reply from the user opens/updates their ticket in
              Support.
            </DialogDescription>
          </DialogHeader>
          <textarea
            className="min-h-[120px] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            placeholder="Type your message…"
            value={dmText}
            onChange={(e) => setDmText(e.target.value)}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDmOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => sendDm.mutate()} disabled={sendDm.isPending || !dmText.trim()}>
              <Send className="mr-1 h-4 w-4" /> Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <GiveawayDialog open={giveawayOpen} onOpenChange={setGiveawayOpen} users={users} />
      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Bulk action</DialogTitle>
            <DialogDescription>
              Apply the same action to {bulkTarget === "filtered" ? filtered.length : users.length}{" "}
              users.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <label className="space-y-1">
                <div className="text-xs text-muted-foreground">Target</div>
                <select
                  className="h-9 w-full rounded-md border border-input bg-background px-2"
                  value={bulkTarget}
                  onChange={(e) => setBulkTarget(e.target.value as "filtered" | "all")}
                >
                  <option value="filtered">Filtered ({filtered.length})</option>
                  <option value="all">All users ({users.length})</option>
                </select>
              </label>
              <label className="space-y-1">
                <div className="text-xs text-muted-foreground">Action</div>
                <select
                  className="h-9 w-full rounded-md border border-input bg-background px-2"
                  value={bulkAction}
                  onChange={(e) => setBulkAction(e.target.value as typeof bulkAction)}
                >
                  <option value="message">Send message</option>
                  <option value="reset_traffic">Reset traffic</option>
                  <option value="gift_points">Gift points</option>
                  <option value="gift_topup">Gift top-up</option>
                  <option value="gift_prepaid">Gift prepaid plan</option>
                </select>
              </label>
            </div>

            {bulkAction === "message" && (
              <label className="block space-y-1">
                <div className="text-xs text-muted-foreground">Message</div>
                <textarea
                  className="min-h-[110px] w-full rounded-md border border-input bg-background p-2 text-sm"
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder="Broadcast message…"
                />
              </label>
            )}

            {bulkAction === "gift_points" && (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Points</div>
                  <Input
                    type="number"
                    value={bulkAmount}
                    onChange={(e) => setBulkAmount(Number(e.target.value) || 0)}
                  />
                </label>
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Reason / note</div>
                  <Input value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} />
                </label>
                <label className="col-span-2 space-y-1">
                  <div className="text-xs text-muted-foreground">Custom message (optional)</div>
                  <Input
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    placeholder="Included in the user's gift notification"
                  />
                </label>
              </div>
            )}
            {bulkAction === "gift_topup" && (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Amount (PKR)</div>
                  <Input
                    type="number"
                    value={bulkAmount}
                    onChange={(e) => setBulkAmount(Number(e.target.value) || 0)}
                  />
                </label>
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Reason / note</div>
                  <Input value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} />
                </label>
              </div>
            )}
            {bulkAction === "gift_prepaid" && (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Plan</div>
                  <select
                    className="h-9 w-full rounded-md border border-input bg-background px-2"
                    value={bulkPlanId}
                    onChange={(e) => setBulkPlanId(e.target.value)}
                  >
                    <option value="">Select plan...</option>
                    {plans.map((p: any) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <div className="text-xs text-muted-foreground">Quantity</div>
                  <Input
                    type="number"
                    min={1}
                    value={bulkQty}
                    onChange={(e) => setBulkQty(Number(e.target.value) || 1)}
                  />
                </label>
              </div>
            )}

            {bulkAction === "reset_traffic" && (
              <div className="rounded-md border border-border/60 bg-muted/40 p-3 text-xs text-muted-foreground">
                Resets counters on every VPN account owned by the selected users. Cannot be undone.
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={async () => {
                const targets = (bulkTarget === "filtered" ? filtered : users).map(
                  (u: any) => u.telegramId,
                );
                if (!targets.length) {
                  toast.error("No users selected");
                  return;
                }
                if (bulkAction === "message" && !bulkText.trim()) {
                  toast.error("Message required");
                  return;
                }
                if ((bulkAction === "gift_points" || bulkAction === "gift_topup") && !bulkAmount) {
                  toast.error("Amount required");
                  return;
                }
                if (bulkAction === "gift_prepaid" && !bulkPlanId) {
                  toast.error("Pick a plan");
                  return;
                }
                try {
                  await (api.users as any).bulk({
                    telegramIds: targets,
                    action: bulkAction,
                    text: bulkText,
                    amount: bulkAmount,
                    planId: bulkPlanId,
                    qty: bulkQty,
                    reason: bulkReason,
                  });

                  toast.success(`Applied to ${targets.length} users`, { important: true });
                  setBulkOpen(false);
                  qc.invalidateQueries({ queryKey: ["users"] });
                  qc.invalidateQueries({ queryKey: ["wallet-summary"] });
                  qc.invalidateQueries({ queryKey: ["wallet-txns-all"] });
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Block user dialog */}
      <Dialog
        open={!!blockDialog}
        onOpenChange={(o) => {
          if (!o) {
            setBlockDialog(null);
            setBlockReasonInput("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Block user from bot</DialogTitle>
            <DialogDescription>
              Blocking {blockDialog?.telegramName || blockDialog?.telegramId} prevents them from
              using any bot command. They will still appear here under the <b>Blocked</b> tab.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label className="text-xs text-muted-foreground">Reason (shown to user)</label>
            <Input
              value={blockReasonInput}
              onChange={(e) => setBlockReasonInput(e.target.value)}
              placeholder="e.g. Repeated abuse of trial system"
            />
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setBlockDialog(null);
                setBlockReasonInput("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={blockMut.isPending}
              onClick={() =>
                blockDialog &&
                blockMut.mutate({ id: blockDialog.telegramId, reason: blockReasonInput.trim() })
              }
            >
              {blockMut.isPending ? "Blocking…" : "Block user"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

/** Right-aligned metric in a directory row: mono value + eyebrow label. */
function RowMetric({
  value,
  label,
  accent,
}: {
  value: ReactNode;
  label: string;
  accent?: boolean;
}) {
  return (
    <div className="min-w-14 text-right leading-tight">
      <div
        className={cn(
          "mono text-body-sm font-semibold tabular-nums",
          accent ? "text-primary" : "text-foreground/90",
        )}
      >
        {value}
      </div>
      <div className="mt-0.5 text-micro font-medium uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
    </div>
  );
}
