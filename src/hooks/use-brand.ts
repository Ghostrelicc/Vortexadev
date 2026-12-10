import { BRAND_LOGO_URL, BRAND_NAME, BRAND_SLUG } from "@/lib/brand";

/**
 * Brand identity is hardcoded. The Settings screen no longer offers a header
 * name or logo override — the official ReignovaX VPN identity is part of the
 * project, not a per-install preference.
 */
export function useBrand() {
  return {
    name: BRAND_NAME,
    logoUrl: BRAND_LOGO_URL,
    slug: BRAND_SLUG,
  };
}
