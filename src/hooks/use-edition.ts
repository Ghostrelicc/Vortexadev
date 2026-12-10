import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/**
 * Panel edition — one codebase, two editions.
 *
 *  advanced : the complete panel. Every feature stays exactly as it is today
 *             (payments, wallet, invoices, referrals, coupons, reseller tools,
 *             API surface, bot, logs, backups...).
 *  basic    : the same panel with the reseller-only surface hidden. Nothing is
 *             deleted — wallet/payment/transaction/account/API data, logs and
 *             backups all stay on disk and reappear the moment the panel is
 *             switched back to advanced.
 */
export type PanelEdition = "basic" | "advanced";

/** Nav groups that only exist for resellers (advanced edition). */
export const ADVANCED_ONLY_NAV_GROUPS = ["Billing"];

/** Nav routes that only exist for resellers (advanced edition). */
export const ADVANCED_ONLY_ROUTES = [
  "/wallet",
  "/invoices",
  "/payments",
  "/gifts",
  "/redeem-codes",
  "/referrals",
  "/node-analytics",
  "/providers",
];

export function useEdition() {
  const { data } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  // Default to advanced so an older backend (or a slow first load) never hides
  // anything the operator already relies on.
  const edition: PanelEdition = data?.panelEdition === "basic" ? "basic" : "advanced";

  return {
    edition,
    isBasic: edition === "basic",
    isAdvanced: edition !== "basic",
    loaded: Boolean(data),
  };
}
