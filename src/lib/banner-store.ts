import { withAttribution } from "@/lib/brand";
// Panel-side SSH banner template store.
//
// Design mirrors the userSet push in node-heartbeat.ts:
//
//   • setBannerTemplate(t)   — admin write; bumps a monotonic rev string.
//   • getBannerRev()         — the node echoes the last rev it applied; when
//                              the current rev differs, the heartbeat response
//                              includes the resolved bundle.
//   • buildBannerBundle(id, users) — resolves the 6 per-account placeholders
//                              ({USERNAME}, {EXPIRES}, {DAYS_LEFT}, {USED_GB},
//                              {QUOTA_GB}, {STATUS}) using values the panel
//                              already knows. The 4 SERVER_* placeholders are
//                              LEFT INTACT so banner.py can fill them with
//                              this specific node's identity on arrival.
//
// State is kept on globalThis so the module survives HMR reloads and stays
// consistent between the heartbeat and the admin write routes.

export interface BannerAccount {
  username?: string;
  expiresAt?: string | number | null;
  usedBytes?: number;
  quotaGb?: number;
  status?: string;
}

export interface BannerBundle {
  rev: string;
  global: string;
  users: Record<string, string>;
  /** false = the pre-auth SSH banner is turned off on every node. */
  enabled: boolean;
  /** Post-login server message (empty string = nothing is printed). */
  message: string;
  messageEnabled: boolean;
}

interface BannerStoreState {
  rev: string;
  template: string;
  enabled: boolean;
  message: string;
  messageEnabled: boolean;
  seq: number;
  updatedAt: number;
}

const g = globalThis as unknown as { __panelBannerStore?: BannerStoreState };
if (!g.__panelBannerStore) {
  g.__panelBannerStore = {
    rev: "", template: "", enabled: true, message: "", messageEnabled: true,
    seq: 0, updatedAt: 0,
  };
}
// Older in-memory stores (pre-toggle) lack the new fields after an HMR reload.
{
  const st = g.__panelBannerStore!;
  if (typeof st.enabled !== "boolean") st.enabled = true;
  if (typeof st.message !== "string") st.message = "";
  if (typeof st.messageEnabled !== "boolean") st.messageEnabled = true;
}
const store = g.__panelBannerStore;

// ---------------------------------------------------------------------------
// Public API

export function getBannerRev(): string {
  return store.rev;
}

export function getBannerTemplate(): string {
  return store.template;
}

export function getBannerEnabled(): boolean {
  return store.enabled;
}

export function getBannerMessage(): string {
  return store.message;
}

export function getBannerMessageEnabled(): boolean {
  return store.messageEnabled;
}

/** Toggle the pre-auth banner / post-login message and update the message
 *  text. Any real change bumps the rev so the next heartbeat pushes it. */
export function setBannerOptions(opts: {
  enabled?: boolean;
  message?: string;
  messageEnabled?: boolean;
}): { rev: string } {
  let changed = false;
  if (typeof opts.enabled === "boolean" && opts.enabled !== store.enabled) {
    store.enabled = opts.enabled;
    changed = true;
  }
  if (typeof opts.messageEnabled === "boolean" && opts.messageEnabled !== store.messageEnabled) {
    store.messageEnabled = opts.messageEnabled;
    changed = true;
  }
  if (typeof opts.message === "string") {
    // Same rule as the banner: the credit is inserted here, not in the editor,
    // so it reaches the client app even when the admin never saw it.
    const raw = String(opts.message).slice(0, 64_000);
    const next = raw.trim() ? withAttribution(raw) : raw;
    if (next !== store.message) {
      store.message = next;
      changed = true;
    }
  }

  if (!changed) return { rev: store.rev };
  store.seq += 1;
  store.rev = `${Date.now()}-${store.seq}`;
  store.updatedAt = Date.now();
  return { rev: store.rev };
}

export function setBannerTemplate(template: string): { rev: string } {
  // The project attribution is re-applied on every write: a template stored
  // without it is repaired here before any node can receive it.
  const next = withAttribution(String(template ?? ""));
  if (next === store.template && store.rev) return { rev: store.rev };
  store.seq += 1;
  store.template = next;
  store.rev = `${Date.now()}-${store.seq}`;
  store.updatedAt = Date.now();
  return { rev: store.rev };
}

/** Escape values interpolated INTO the template so a hostile field (username
 *  containing "{" or "}", status text with braces, etc.) can't produce a stray
 *  placeholder that banner.py's second-pass replace would then try to resolve
 *  against server_vars(). We strip both curly braces and non-printable/control
 *  bytes; CRLF is normalised so a single field never spans two banner lines. */
function sanitize(v: unknown): string {
  const s = v == null ? "" : String(v);
  return s
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[{}]/g, "")
    .slice(0, 128);
}

function fmtDate(v: string | number | null | undefined): string {
  if (!v) return "never";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "never";
  return d.toISOString().slice(0, 10);
}

function daysLeft(v: string | number | null | undefined): number {
  if (!v) return 0;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.ceil((d.getTime() - Date.now()) / 86_400_000));
}

/** Resolve the 6 per-account placeholders in a template. Leaves SERVER_*
 *  placeholders intact — banner.py fills those with the receiving node's
 *  identity so a shared account sees the flag/city of the node it landed on. */
export function renderUserBanner(template: string, a: BannerAccount): string {
  const t = String(template ?? "");
  const usedBytes = typeof a.usedBytes === "number" ? a.usedBytes : 0;
  const quotaGb = typeof a.quotaGb === "number" && a.quotaGb > 0 ? a.quotaGb : 0;
  const map: Record<string, string> = {
    "{USERNAME}": sanitize(a.username ?? ""),
    "{EXPIRES}": sanitize(fmtDate(a.expiresAt)),
    "{DAYS_LEFT}": sanitize(String(daysLeft(a.expiresAt))),
    "{USED_GB}": sanitize((usedBytes / 1e9).toFixed(2)),
    "{QUOTA_GB}": sanitize(quotaGb ? String(quotaGb) : "∞"),
    "{STATUS}": sanitize(a.status ?? "active"),
  };
  return t.replace(/\{USERNAME\}|\{EXPIRES\}|\{DAYS_LEFT\}|\{USED_GB\}|\{QUOTA_GB\}|\{STATUS\}/g,
    (m) => map[m] ?? m);
}

/** Best-effort extraction from an opaque userSet entry — the userSet arrays
 *  are `unknown[]` on the wire, but every producer today sends objects with
 *  at least `username`. Missing fields fall back to safe defaults. */
function coerce(u: unknown): BannerAccount | null {
  if (!u || typeof u !== "object") return null;
  const o = u as Record<string, unknown>;
  const username = typeof o.username === "string" ? o.username
    : typeof o.name === "string" ? o.name
    : typeof o.loginUsername === "string" ? o.loginUsername
    : "";
  if (!username) return null;
  return {
    username,
    expiresAt: (o.expiresAt as string | number | null | undefined) ?? null,
    usedBytes: typeof o.usedBytes === "number" ? o.usedBytes : 0,
    quotaGb: typeof o.quotaGb === "number" ? o.quotaGb : 0,
    status: typeof o.status === "string" ? o.status : "active",
  };
}

/** Build the { rev, global, users } bundle the node consumes. Accepts the
 *  raw userSet arrays already stored per node so we don't re-fetch account
 *  state; each entry becomes one resolved per-user banner. */
export function buildBannerBundle(
  _nodeId: string,
  accounts: Iterable<unknown>,
): BannerBundle {
  const users: Record<string, string> = {};
  const template = store.template;
  for (const raw of accounts) {
    const acc = coerce(raw);
    if (!acc || !acc.username) continue;
    users[acc.username] = renderUserBanner(template, acc);
  }
  return {
    rev: store.rev,
    global: template,
    users,
    enabled: store.enabled,
    message: store.messageEnabled ? store.message : "",
    messageEnabled: store.messageEnabled,
  };
}

// Test-only reset. Not exported from the module barrel.
export function __resetBannerStoreForTests(): void {
  store.rev = "";
  store.template = "";
  store.enabled = true;
  store.message = "";
  store.messageEnabled = true;
  store.seq = 0;
  store.updatedAt = 0;
}
