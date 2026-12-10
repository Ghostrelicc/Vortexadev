// Shared types and helpers used by the Bot Users route and its sub-modules.
// Moved verbatim out of src/routes/_authed.users.tsx during the module split
// (see REDESIGN-AUDIT.md §3) — no behaviour changes.

export type WalletTxn = {
  id: number;
  ts: string;
  telegram_id: string;
  track: "points" | "money" | "prepaid" | string;
  delta: number;
  balance_after: number;
  kind: string;
  ref: string;
  note: string;
  admin_actor: string;
};

export type PerUserWallet = {
  points: number;
  moneyCents: number;
  prepaidCount: number;
  spentPoints: number;
  spentMoneyCents: number;
  spentPrepaid: number;
  giftedPoints: number;
  giftedMoneyCents: number;
  giftedPrepaid: number;
  topupTotalCents: number;
  topupCount: number;
  purchasedPrepaid: number;
  purchasedPoints: number;
  discountTopupCents: number;
  discountPrepaid: number;
  // Fine-grained gift/earn breakdown (all positive numbers)
  adminPoints: number;
  adminTopupCents: number;
  adminPrepaid: number;
  referralPoints: number;
  referralCount: number;
  giftCodePoints: number;
  giftCodeCount: number;
  couponPointsSaved: number; // points-track discounts (rare)
  // Points spent on account/plan purchases (kind='spend' + ref starts with 'order:')
  pointsSpentOnAccounts: number;
  pointsAccountsCount: number;
  txns: WalletTxn[];
};

export const EMPTY_WALLET: PerUserWallet = {
  points: 0,
  moneyCents: 0,
  prepaidCount: 0,
  spentPoints: 0,
  spentMoneyCents: 0,
  spentPrepaid: 0,
  giftedPoints: 0,
  giftedMoneyCents: 0,
  giftedPrepaid: 0,
  topupTotalCents: 0,
  topupCount: 0,
  purchasedPrepaid: 0,
  purchasedPoints: 0,
  discountTopupCents: 0,
  discountPrepaid: 0,
  adminPoints: 0,
  adminTopupCents: 0,
  adminPrepaid: 0,
  referralPoints: 0,
  referralCount: 0,
  giftCodePoints: 0,
  giftCodeCount: 0,
  couponPointsSaved: 0,
  pointsSpentOnAccounts: 0,
  pointsAccountsCount: 0,
  txns: [],
};

export function tgUsername(name: string) {
  const value = (name || "").trim();
  return value.startsWith("@") && /^@[a-zA-Z0-9_]{4,32}$/.test(value) ? value.slice(1) : "";
}
export function tgHref(name: string, id: string) {
  const u = tgUsername(name);
  return u ? `https://t.me/${u}` : `tg://user?id=${id}`;
}
export function initials(s: string) {
  const v = (s || "").replace(/^@/, "").trim();
  return (v.slice(0, 2) || "??").toUpperCase();
}
