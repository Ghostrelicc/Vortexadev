// Basic edition = the reseller surface is OFF, everywhere.
//
// Hiding the nav was not enough: pages, widgets and background polls kept
// calling the reseller APIs (wallet, invoices, payments, gifts, redeem codes,
// referrals, coupons, providers), so a Basic panel still fired those requests
// and surfaced their errors/prompts to the admin. The rule now is automatic:
// while the panel is in Basic edition every reseller-only API call is turned
// off client-side and resolves to a neutral empty value — no request, no
// error toast, and never a question for the admin.
//
// Nothing is deleted: switching back to Advanced re-enables the same calls
// against the same untouched server data.

const STORAGE_KEY = "grvpn.panelEdition.v1";

/** API path prefixes (relative to /api) that only exist for resellers. */
const ADVANCED_ONLY_API_PREFIXES = [
  "/wallet",
  "/invoices",
  "/payments",
  "/gifts",
  "/redeem",
  "/coupons",
  "/referrals",
  "/providers",
  "/resellers",
  "/transactions",
];

let edition: "basic" | "advanced" = "advanced";

if (typeof window !== "undefined") {
  try {
    // Read the last known edition synchronously so the very first render
    // already suppresses reseller calls instead of firing them once.
    if (window.localStorage.getItem(STORAGE_KEY) === "basic") edition = "basic";
  } catch {
    /* storage unavailable — stay on advanced */
  }
}

/** Called whenever settings are read, so the guard tracks the live edition. */
export function setPanelEdition(next: "basic" | "advanced"): void {
  edition = next;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
}

export function getPanelEdition(): "basic" | "advanced" {
  return edition;
}

export function isBasicEdition(): boolean {
  return edition === "basic";
}

/** True when this API path belongs to the reseller-only surface. */
export function isAdvancedOnlyApiPath(path: string): boolean {
  const p = path.startsWith("/") ? path : `/${path}`;
  return ADVANCED_ONLY_API_PREFIXES.some(
    (prefix) => p === prefix || p.startsWith(`${prefix}/`) || p.startsWith(`${prefix}?`) || p.startsWith(`${prefix}.`),
  );
}

/** True when this call must be short-circuited right now. */
export function isApiDisabledByEdition(path: string): boolean {
  return isBasicEdition() && isAdvancedOnlyApiPath(path);
}

/**
 * The value a disabled call resolves to. Deliberately shaped like an empty,
 * successful response so callers render their normal empty state instead of
 * an error the admin would have to acknowledge.
 */
export function disabledApiResult<T>(path: string): T {
  const p = path.split("?")[0];
  if (p === "/payments/pending-summary") return { count: 0, latest: [] } as T;
  if (p === "/payments/daily") return [] as T;
  // List endpoints expect an array; everything else gets a benign object.
  if (/(list|txns|codes|redemptions|overview|history|s)$/i.test(p)) {
    return [] as unknown as T;
  }
  return { ok: true, disabled: true, edition: "basic", items: [] } as unknown as T;
}
