/**
 * Hardcoded project identity.
 *
 * These values are the single source of truth for the product name, the
 * official repository and the immutable SSH banner attribution. They are NOT
 * configurable from Settings by design — the panel is distributed as one
 * official project and rebranded/resold copies must remain identifiable.
 */

import reignovaxLogo from "@/assets/reignovax-symbol.svg";

export const BRAND_NAME = "ReignovaX VPN";
export const BRAND_SHORT = "ReignovaX";
export const BRAND_SLUG = "reignovax";
export const BRAND_TAGLINE = "Management Console";
// Header mark: the swirl logo, bundled from the repository (no external CDN).
export const BRAND_LOGO_URL = reignovaxLogo;

export const BRAND_ICONS = [
  { rel: "icon", href: "/favicon.ico?v=reignovax-2", sizes: "any" },
  { rel: "icon", href: "/favicon.svg?v=reignovax-2", type: "image/svg+xml" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=reignovax-2" },
];

/** The one and only upstream repository (private dev repo). Never user-configurable.
 *  Updates track the latest commit on the default branch — there are no
 *  releases or pre-releases anymore. Clones/pulls use the private access token
 *  collected during install. */
export const OFFICIAL_REPO_URL = "https://github.com/Ghostrelicc/Vortexadev";
export const OFFICIAL_REPO_SLUG = "Ghostrelicc/Vortexadev";

/** Attribution that must appear in every SSH banner, no matter what the
 *  operator configures. Enforced on the panel, in the node agent and in the
 *  banner store so removing it from one surface is not enough. */
export const BANNER_ATTRIBUTION = `Powered by ${BRAND_NAME}`;

/** Framed watermark seal used whenever the attribution has to be restored.
 *  Mirrors backend/agent/main.py and node/agent/banner.py so the mandatory
 *  credit always renders as the same designed block, never a bare grey line. */
export const BANNER_WATERMARK_HTML = [
  '<span style="color:#1E293B;font-size:13px;">◆ ─────────────────────────── ◆</span><br>',
  '<span style="color:#0EA5E9;font-size:11px;letter-spacing:5px;">P O W E R E D&nbsp;&nbsp;B Y</span><br>',
  `<span style="color:#7C3AED;font-size:16px;letter-spacing:2px;"><b>◈ ${BRAND_NAME} ◈</b></span><br>`,
  `<span style="color:#475569;font-size:10px;letter-spacing:1px;">${BANNER_ATTRIBUTION} · Premium Multi-Node Network</span><br>`,
  '<span style="color:#1E293B;font-size:13px;">◆ ─────────────────────────── ◆</span>',
].join("\n");

export const BANNER_WATERMARK_TEXT = [
  "╔════════════════════════════╗",
  "   ⚡ P O W E R E D   B Y ⚡",
  `   ◈ ${BANNER_ATTRIBUTION} ◈`,
  "     Premium Multi-Node Network",
  "╚════════════════════════════╝",
].join("\n");

/** Append the immutable attribution to a banner body if it is missing. */
function brandBanner(text: string): string {
  return String(text ?? "")
    .replace(/GRVPN Vortexa/g, BRAND_NAME)
    .replace(/G R V P N&nbsp;&nbsp;V O R T E X A/g, BRAND_NAME);
}

export function withAttribution(text: string): string {
  const body = brandBanner(text);
  if (body.includes(BANNER_ATTRIBUTION)) return body;
  const seal = body.includes("<") && body.includes(">")
    ? BANNER_WATERMARK_HTML
    : BANNER_WATERMARK_TEXT;
  const sep = body.endsWith("\n") || body === "" ? "" : "\n";
  return `${body}${sep}${seal}\n`;
}

/**
 * Remove the watermark block from a body for EDITING/PREVIEW purposes only.
 *
 * The seal is still re-applied by withAttribution() on every save and by the
 * node agent on arrival, so what actually reaches an SSH client always carries
 * it. Hiding it inside the panel just keeps the editor clean: the admin edits
 * their own layout and the credit is inserted afterwards.
 */
export function stripAttribution(text: string): string {
  let body = brandBanner(text);
  if (!body) return body;
  body = body.split(BANNER_WATERMARK_HTML).join("");
  body = body.split(BANNER_WATERMARK_TEXT).join("");
  // Fallback for older/hand-edited copies: drop any line still carrying the
  // credit plus the decorative frame lines immediately around it.
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const isFrame = (l: string) =>
    /^[\s╔╚═╗╝◆─<>a-zA-Z/="';:#0-9.,&%\-]*$/.test(l) &&
    /(P\s*O\s*W\s*E\s*R\s*E\s*D|G\s*R\s*V\s*P\s*N|V\s*O\s*R\s*T\s*E\s*X\s*A|Premium Multi-Node Network|◆ ─|═════)/.test(l);
  const kept = lines.filter((l) => !l.includes(BANNER_ATTRIBUTION) && !isFrame(l));
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
}


/** Official community channel. Hardcoded, never user-configurable. */
export const OFFICIAL_TELEGRAM_URL = "https://t.me/reignovaxvpn";

export const CLI_NAME = BRAND_SLUG;

