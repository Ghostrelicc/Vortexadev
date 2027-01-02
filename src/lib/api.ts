// Web UI -> Python Agent API client with Lovable-preview mock fallback.
import { invalidateFeed, getFeed } from "./node-feed";
import { isApiDisabledByEdition, disabledApiResult, setPanelEdition } from "./edition-guard";
import { setPanelBoxDomain } from "./panel-box-domain";
import { acquireReadSlot } from "./request-gate";
import { panelApiBase } from "./panel-transport";


export { invalidateFeed, getFeed };

export type XrayNet = "tcp" | "ws" | "grpc" | "h2" | "xhttp" | "httpupgrade" | "shadowsocks" | "socks" | "trojan" | "packet" | "stream" | "reality-tcp" | "reality-xhttp";
export type CdnTransport = XrayNet;
export type CdnXrayProto = "vmess" | "vless" | "trojan";
export interface Cdn { 
  id: string; name: string; host: string; type: string; enabled: boolean; 
  protocols?: string[]; accountIds?: string[]; url?: string; nodeIds?: string[];
  address?: string; sni?: string; transports?: CdnTransport[]; xrayProtocols?: CdnXrayProto[];
  xhttpModes?: Array<"auto" | "stream-up" | "stream-one" | "packet-up">;
  tlsOnly?: boolean; createdAt?: string;
}

const inflightGets = new Map<string, Promise<unknown>>();

/**
 * Per-endpoint request throttle.
 *
 * Rule: any single GET endpoint hits the network at most once every 8s.
 * Repeated calls for the same path inside that window are served from the
 * last response instantly (sub-millisecond, so the panel feels like every
 * heavy screen loads in ~200ms). Different endpoints are independent, so a
 * page mounting 10 queries still fires all 10 immediately in parallel.
 *
 * Realtime data does NOT go through here: live node/connection updates arrive
 * over the WebSocket feed (see ./ws-feed and ./node-feed), which stays instant.
 */
const ENDPOINT_MIN_INTERVAL_MS = 8_000;
const getCache = new Map<string, { at: number; value: unknown }>();

/** Drop the micro-cache so the next read is guaranteed fresh (used after writes). */
// Bumped by every write. A GET that started before a write must not deliver
// (or cache) its older answer afterwards — that is what made a just-created
// account vanish from the list until the next manual refresh.
let readGeneration = 0;

export function resetApiCache(pathPrefix?: string) {
  readGeneration++;
  if (!pathPrefix) { getCache.clear(); inflightGets.clear(); return; }
  for (const key of getCache.keys()) if (key.startsWith(pathPrefix)) getCache.delete(key);
  for (const key of inflightGets.keys()) if (key.startsWith(pathPrefix)) inflightGets.delete(key);
}

/** Hard ceilings for a single panel API call.
 *
 *  `fetch()` has no default timeout: a request the backend never answers (or
 *  one queued behind the browser's per-origin connection limit) stays pending
 *  forever. Because req() also de-dupes in-flight GETs by path, one hung
 *  request poisoned every later caller of that endpoint — which is exactly how
 *  /accounts/<id> and the dashboard cards could sit on skeletons indefinitely
 *  instead of failing and retrying. Every call now has a deadline. */
const GET_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 60_000;

/** Every panel request currently on the wire, so a network change can cut
 *  them loose at once. When the computer joins or leaves a VPN, requests that
 *  were sent over the old route never get an answer; without this they held
 *  their connection slot (and the shared in-flight GET) until their full
 *  deadline, and the panel sat on "Reconnecting…" long after the network was
 *  back. */
const liveRequests = new Set<AbortController>();
const NETWORK_RESET = "grvpn:network-reset";

/** Abort every in-flight panel read and drop the read micro-cache, so the
 *  next reads open fresh connections on the current network. */
export function abortAllRequests(): number {
  const n = liveRequests.size;
  for (const ac of Array.from(liveRequests)) {
    try { ac.abort(new DOMException(NETWORK_RESET, "AbortError")); } catch { /* ignore */ }
  }
  liveRequests.clear();
  resetApiCache();
  return n;
}

function wasNetworkReset(signal: AbortSignal): boolean {
  const reason = signal.reason as { message?: string } | undefined;
  return signal.aborted && reason?.message === NETWORK_RESET;
}

/** Error carrying the HTTP status so callers can tell "the server said no"
 *  (401/403 → really signed out) from "the request never landed" (status 0:
 *  timeout, offline, 502 from a restarting backend). Session checks must NOT
 *  treat the second class as a logout. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function errorStatus(e: unknown): number {
  return e instanceof ApiError ? e.status : 0;
}

function apiBaseUrl(): string {
  return typeof window === "undefined" ? "" : panelApiBase(window.location.protocol, window.location.hostname, import.meta.env.DEV, import.meta.env.VITE_DEMO_API_PORT);
}

async function rawReq<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  const baseUrl = apiBaseUrl();
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers = isForm ? { ...(init?.headers ?? {}) } : { "Content-Type": "application/json", ...(init?.headers ?? {}) };
  const method = (init?.method ?? "GET").toUpperCase();
  const isGet = method === "GET";
  const budget = isGet ? GET_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  const external = init?.signal;
  let releaseSlot: (() => void) | undefined;
  if (isGet) {
    try {
      releaseSlot = await acquireReadSlot(false, external);
    } catch (e: any) {
      throw new ApiError(`Network error: ${e?.message ?? "request aborted"}`, 0);
    }
  }
  // Respect a caller-supplied signal, and add our own deadline on top of it.
  const ac = new AbortController();
  // Only reads are cut loose on a network change: a write may already have
  // landed on the server, so it keeps its own deadline.
  if (isGet) liveRequests.add(ac);
  const timer = setTimeout(() => ac.abort(), budget);
  if (external) {
    if (external.aborted) ac.abort();
    else external.addEventListener("abort", () => ac.abort(), { once: true });
  }
  // The deadline and the connection slot cover the WHOLE response, body
  // included. fetch() resolves as soon as headers arrive; releasing the slot
  // and clearing the timer there left a stalled body with no deadline at all,
  // and the de-duped in-flight GET then poisoned every later caller of that
  // endpoint until the browser was closed — the "panel stops loading after a
  // few minutes in the same browser, a fresh browser works" symptom.
  try {
    try {
      res = await fetch(`${baseUrl}/api${path}`, { ...init, headers, credentials: "include", signal: ac.signal });
    } catch (e: any) {
      if (wasNetworkReset(ac.signal)) {
        throw new ApiError("Network error: connection reset after a network change", 0);
      }
      if (e?.name === "AbortError" && !external?.aborted) {
        throw new ApiError(`Request timed out after ${Math.round(budget / 1000)}s: ${path}`, 0);
      }
      throw new ApiError(`Network error: ${e?.message}`, 0);
    }

    let text: string;
    try {
      text = await res.text();
    } catch (e: any) {
      if (wasNetworkReset(ac.signal)) {
        throw new ApiError("Network error: connection reset after a network change", 0);
      }
      if (ac.signal.aborted && !external?.aborted) {
        throw new ApiError(`Request timed out after ${Math.round(budget / 1000)}s: ${path}`, 0);
      }
      if (!res.ok) text = "";
      else throw new ApiError(`Network error: ${e?.message ?? "response interrupted"}`, 0);
    }

    if (!res.ok) {
      // 423 = the server froze this endpoint because the panel is in Basic
      // edition. That is a state, not a failure: answer with the same neutral
      // empty value the client-side guard uses so no error toast appears.
      if (res.status === 423) {
        setPanelEdition("basic");
        return disabledApiResult<T>(path);
      }
      throw new ApiError(text || `Request failed (${res.status})`, res.status);
    }
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { return undefined as T; }
  } finally {
    clearTimeout(timer);
    liveRequests.delete(ac);
    releaseSlot?.();
  }
}

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();

  // Basic edition: every reseller-only API is off. We answer locally with a
  // neutral empty value instead of calling the backend, so no reseller error
  // or confirmation ever reaches the admin while Basic is selected.
  if (isApiDisabledByEdition(path)) return disabledApiResult<T>(path);

  if (method !== "GET") {

    // A write can change anything: force the next reads to go to the network.
    const out = await rawReq<T>(path, init);
    resetApiCache();
    return out;
  }

  // 1) Same endpoint already in flight -> share that request.
  const existing = inflightGets.get(path);
  if (existing) return existing as Promise<T>;

  // 2) Same endpoint answered less than 8s ago -> serve instantly from cache.
  // Live server vitals (CPU / RAM / disk) refresh every few seconds; the 8 s
  // micro-cache would make every other poll return the previous sample.
  const cacheable = path !== "/status" && path !== "/admin/support/unread" && !path.startsWith("/admin/account-search?");
  const hit = cacheable ? getCache.get(path) : undefined;
  if (hit && Date.now() - hit.at < ENDPOINT_MIN_INTERVAL_MS) return hit.value as T;

  // 3) Otherwise hit the network and open a new 8s window for this endpoint.
  const generation = readGeneration;
  const p: Promise<T> = rawReq<T>(path, init)
    .then(async (value) => {
      // A write landed while this read was in flight: its answer is stale.
      // Read once more instead of handing the old list to the screen.
      if (generation !== readGeneration) value = await rawReq<T>(path, init);
      if (cacheable && inflightGets.get(path) === p) {
        const now = Date.now();
        for (const [key, entry] of getCache) {
          if (now - entry.at >= ENDPOINT_MIN_INTERVAL_MS) getCache.delete(key);
        }
        if (getCache.size >= 96) getCache.delete(getCache.keys().next().value!);
        getCache.set(path, { at: now, value });
      }
      return value;
    })
    .finally(() => { if (inflightGets.get(path) === p) inflightGets.delete(path); });
  inflightGets.set(path, p);
  return p as Promise<T>;
}







/** format cents to currency string */
export function formatMoney(cents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format((cents || 0) / 100);
}

/** format bytes to human readable string (GB, MB, etc) */
export function formatBytes(bytes: number, decimals = 2) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const dm = Number.isFinite(decimals) ? Math.min(100, Math.max(0, Math.trunc(decimals))) : 2;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
  const i = Math.min(sizes.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(k))));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
}

/** format date string to human readable format */
export function formatDate(date: string | number | Date | null | undefined) {
  if (date === null || date === undefined || date === "") return "\u2014";
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "\u2014";
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });
}

/** format date string to full human readable format with time */
export function formatDateTime(date: string | number | Date | null | undefined) {
  if (date === null || date === undefined || date === "") return "\u2014";
  const _d = new Date(date);
  if (Number.isNaN(_d.getTime())) return "\u2014";
  return _d.toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

/** format duration in seconds to human readable string */
export function formatDuration(seconds: number) {
  if (!seconds) return "0s";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** format remaining time string */
export function formatRemaining(date: string) {
  const diff = new Date(date).getTime() - Date.now();
  if (diff <= 0) return "Expired";
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  if (days > 0) return `${days}d left`;
  const hours = Math.floor(diff / (1000 * 60 * 60));
  if (hours > 0) return `${hours}h left`;
  const mins = Math.floor(diff / (1000 * 60));
  return `${mins}m left`;
}
export const currencyPresets = [
  { label: "USD ($)", value: "USD", symbol: "$" },
  { label: "PKR (₨)", value: "PKR", symbol: "₨" },
  { label: "EUR (€)", value: "EUR", symbol: "€" },
  { label: "GBP (£)", value: "GBP", symbol: "£" },
  { label: "INR (₹)", value: "INR", symbol: "₹" },
];


/** get panel timezone */
export function getPanelTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export type Protocol = "ssh" | "vmess" | "vless" | "trojan" | "zivpn" | "wireguard" | "amneziawg" | "mtproto";
export const PROTOCOL_LABELS: Record<Protocol, string> = {
  ssh: "SSH / WS", vmess: "VMess", vless: "VLESS", trojan: "Trojan", zivpn: "ZIVPN UDP",
  wireguard: "WireGuard", amneziawg: "AmneziaWG", mtproto: "Telegram Proxy",
};

/** Telegram proxy settings page (panel-wide values + per-server overrides). */
export interface MtprotoSettings {
  port: number; tlsDomain: string; adTag: string;
  tls: boolean; secure: boolean; connsPerDevice: number;
  nodes: Record<string, { port?: number; adTag?: string }>;
  servers?: MtprotoServer[];
}
/** What one server reports about its Telegram proxy. */
export interface MtprotoServer {
  nodeId: string; label: string; host: string;
  installed: boolean; running: boolean; port: number; wantPort: number;
  adTag: boolean; users: number;
}
export interface MtprotoLink { mode: "tls" | "secure"; label: string; tg: string; https: string; secret: string }
export interface MtprotoServerLinks {
  nodeId: string; node: string; host: string; port: number; running: boolean;
  tlsDomain: string; pendingPort: number | null; links: MtprotoLink[];
}
export interface MtprotoBundle { secret: string; servers: MtprotoServerLinks[] }

/** WireGuard and AmneziaWG are separate account types with the same tooling. */
export function isWgProtocol(p: unknown): p is "wireguard" | "amneziawg" {
  return p === "wireguard" || p === "amneziawg";
}

/** Account types served only by the node agents (no Xray links, no CDN). */
export function isNodeOnlyProtocol(p: unknown): p is "wireguard" | "amneziawg" | "mtproto" {
  return isWgProtocol(p) || p === "mtproto";
}

/** Per-account client options; a blank field uses the panel-wide default. */
export interface WgClientOptions {
  clientMtu?: number; dns1?: string; dns2?: string; keepalive?: number;
  allowedIps?: string; jc?: number; jmin?: number; jmax?: number;
}

/** Panel-wide WireGuard / AmneziaWG settings (Settings → WireGuard). */
export interface WireguardSettings extends WgClientOptions {
  wgPort: number; awgPort: number; serverMtu: number;
  awgS1?: number | null; awgS2?: number | null;
  awgH1?: number | null; awgH2?: number | null; awgH3?: number | null; awgH4?: number | null;
}

/** One ready-to-import WireGuard / AmneziaWG config for one server. */
export interface WireguardConfig {
  nodeId: string; node: string; kind: "wg" | "awg"; flavor: string;
  endpoint: string; address: string; conf: string; filename: string; vpnLink: string;
  mtu?: number; dns?: string[]; keepalive?: number; allowedIps?: string;
}
export interface WireguardBundle {
  publicKey: string; index: number;
  kind: "wg" | "awg"; address: string;
  settings: WgClientOptions;
  configs: WireguardConfig[];
}

export function setPanelTimezone(tz: string) {
  if (typeof window !== "undefined") {
    localStorage.setItem("gr_timezone", tz);
  }
}

export function setPanelCurrency(code: string, symbol?: string, rate?: number) {
  if (typeof window !== "undefined") {
    localStorage.setItem("gr_currency", code);
    if (symbol) localStorage.setItem("gr_currency_symbol", symbol);
    if (rate) localStorage.setItem("gr_currency_rate", rate.toString());
    window.dispatchEvent(new Event("storage"));
  }
}


// Selectable Xray transports. HTTP/2 stays out of the picker (unreliable behind
// strict CDNs and nobody shipped it), xHTTP is offered with its modes.
export const XRAY_TRANSPORTS = ["tcp", "ws", "httpupgrade", "grpc", "xhttp", "reality-tcp", "reality-xhttp"] as const;
export type XrayTransport = (typeof XRAY_TRANSPORTS)[number];
/** Labels keep the h2 entry so legacy accounts still render a name. */
export const XRAY_TRANSPORT_LABELS: Record<string, string> = {
  tcp: "TCP", ws: "WebSocket", httpupgrade: "HTTPUpgrade", grpc: "gRPC", h2: "HTTP/2",
  xhttp: "xHTTP",
  "reality-tcp": "REALITY (TCP)", "reality-xhttp": "REALITY (xHTTP)",
};
// Xray xHTTP modes, exactly as the client links spell them.
export const XHTTP_MODES = ["auto", "packet-up", "stream-up", "stream-one"] as const;

// VLESS flow control. "" = no flow (works on every transport); the XTLS
// Vision variants only apply to raw TCP+TLS/REALITY inbounds.
export const XRAY_FLOWS = ["", "xtls-rprx-vision", "xtls-rprx-vision-udp443"] as const;
export type XrayFlow = (typeof XRAY_FLOWS)[number];
export const XRAY_FLOW_LABELS: Record<string, string> = {
  "": "None",
  "xtls-rprx-vision": "XTLS Vision",
  "xtls-rprx-vision-udp443": "XTLS Vision (UDP 443)",
};
export type XhttpMode = (typeof XHTTP_MODES)[number];
export const XHTTP_MODE_LABELS: Record<XhttpMode, string> = {
  auto: "Auto",
  "packet-up": "Packet Up",
  "stream-up": "Stream Up",
  "stream-one": "Stream One",
};





export interface Account {
  acquisitionSource?: string;
  fundingTypes?: string[];
  id: string; protocol: Protocol; username: string;
  /** Login handle clients type (SSH canonical login, or the username). */
  loginUsername?: string;
  password?: string;
  uuid?: string; accountUuid?: string; expiresAt: string; createdAt: string;
  ipLimit: number; speedUpKbps: number; speedDnKbps: number;
  quotaGb: number; usedBytes: number; online: number;
  status: "active" | "expired" | "locked" | "trial" | "pending" | "suspended";
  telegramId?: string; planId?: string; note?: string;
  transports?: XrayTransport[]; xhttpMode?: XhttpMode | string;
  outboundId?: string | null; blockTorrent?: boolean; unlockAll?: boolean;
  dailyQuotaGb?: number; lastResetAt?: string; localUsedBytes?: number;
  trial?: boolean; subscriptionToken?: string; warning?: string | boolean;
  cfTlsPort?: number | boolean; cfNtlsPort?: number | boolean;
  dailyQuotaEnabled?: boolean; showRaw?: boolean; cdnIds?: string[]; cdnOnly?: boolean; planNodeIds?: string[]; paymentOrderId?: string;
  resetEnabled?: boolean; resetIntervalDays?: number;
  /** VLESS flow (e.g. xtls-rprx-vision). Empty string = none. */
  flow?: string;
  /** WireGuard / AmneziaWG accounts: client public key, address slot, flavour. */
  wgPublicKey?: string; wgIndex?: number; wgKind?: "wg" | "awg";
  /** Per-account MTU / DNS / keepalive / AllowedIPs / Jc-Jmin-Jmax. */
  wgSettings?: WgClientOptions;
}








export type GiftRewardType = "points" | "prepaid" | "free_plan" | "plan_points" | "plan_discount" | "plan_days";
export type CreateAccountInput = Partial<Account> & { durationDays?: number };


export type PlanMode = "prepaid" | "free";
export interface Plan {
  cdnOnly?: boolean;
  id: string; name: string; mode: PlanMode; priceCents: number;
  priceUsdCents?: number; pricePkrCents?: number;
  durationDays: number; quotaGb: number; speedUpKbps: number; speedDnKbps: number;
  ipLimit: number; active: boolean; protocol?: Protocol | "";
  allowedCombos?: string[]; allowedTransports?: string[]; 
  allowedXhttpModes?: string[]; maxProtocols?: number;
  showRaw?: boolean; cdnIds?: string[]; nodeIds?: string[]; allowConfigChooser?: boolean;
}





export interface GiftCode {
  code: string; points: number; maxUses: number; usedCount: number;
  expiresAt?: string; createdAt: string; active: boolean;
  rewardType?: GiftRewardType; kind?: "coupon" | "redeem";
  notifyNewAccount?: boolean; 
  durationDays?: number; durationHours?: number; 
  discountPercent?: number; broadcastResult?: any;
}




export interface GiftRedemption {
  code: string; telegramId: string; points: number; at: string;
  planId?: string; rewardType?: string;
}


export interface Outbound {
  id: string; name: string; kind: string; status: "active" | "pending" | "error";
  note?: string; config: Record<string, any>; createdAt: string;
}

export interface OutboundPolicy {
  default: string | null;
  byProtocol: Record<string, string | null>;
  nodeId?: string;
}

export type PurchaseAction = "hold" | "resume" | "suspend" | "unsuspend" | "cancel" | "restore";

export interface PurchasedAccount {
  id: string;
  telegramId: string;
  buyer: string;
  planName: string;
  appealedAt: string;
  createdAt: string;
  paidWith: string;
  funding: NonNullable<Payment["funding"]>;
  pointsSpent: number;
  accounts: {
    username: string;
    protocol: string;
    status: string;
    purchaseState: "" | "hold" | "suspend" | "cancel";
    remarks?: string;
    nodes: { id: string; name: string }[];
  }[];
}

export interface Payment {
  id: string; telegramId: string; amountCents: number; createdAt: string;
  status: "pending" | "approved" | "rejected" | "revoked" | "on_hold";
  telegramName?: string; planName?: string; planId?: string; method?: string; note?: string;
  proofUrl?: string; username?: string; accountId?: string; currency?: string;
  paidWith?: string;
  funding?: { giftedTopupCents: number; paidTopupCents: number; cashCents: number };
}



export interface WalletTx {
  id: string | number;
  ts: string;
  telegram_id: string;
  track: string;
  kind: string;
  delta: number;
  balance_after: number;
  reason: string;
  note: string;
  ref: string;
  admin_actor?: string;
  // Aliases for compatibility
  amountCents?: number; 
  balanceAfterCents?: number;
  telegramId?: string;
}



export interface InvoiceFunding {
  cashCents: number; paidTopupCents: number; giftedTopupCents: number;
  pointsCents: number; pointsUsed: number; prepaidCents: number; unclassifiedCents: number;
}

export interface Invoice {
  id: string; number: string; telegramId?: string; planName: string;
  amountCents: number; method: string; issuedAt: string; pdfUrl: string;
  planId?: string; 

  paidAt?: string; username?: string;
  accountUsername?: string; deliveryNodeIds?: string[]; funding?: InvoiceFunding; walletCreditOnly?: boolean;
}

export interface BotSettings {
  enabled: boolean; token: string; running: boolean; welcomeText: string;
  paymentInstructions: string; autoDeleteMinutes: number;
  adminControls?: { 
    enabled?: boolean; allowUsage?: boolean; allowRestart?: boolean; 
    allowStatus?: boolean; allowLogs?: boolean; allowStopDisable?: boolean; 
    notifyNewAccount?: boolean; notifyNewPayment?: boolean; notifyNewTicket?: boolean;
    notifyStrikes?: boolean; notifyAlerts?: boolean; notifyNodeChange?: boolean;
  };
  welcomeBonus?: { 
    enabled?: boolean; points: number; topupCents?: number; prepaidPlanIds?: string[];
    notifyNewAccount?: boolean; message?: string; prepaidPlanId?: string; planId?: string;
  };
  referralRewards?: {
    perReferrer: { points: number; topupCents: number; planIds?: string[] };
    milestones: any[];
    enabled?: boolean;
  };
  supportBotUsername?: string; supportBotToken?: string; supportBotTokenIsSecret?: boolean;
  supportMode?: {
    autoReply?: boolean; manualReplyText?: string; forwardToAdmin?: boolean; supportOnly?: boolean;
    /** "none" = stay silent, "human" = silent forward, "bot" = automated ack + ETA. */
    replyMode?: "none" | "human" | "bot";
    botAckText?: string; expectedReplyMinutes?: number;
  };
  adminChatId?: string; logChatId?: string; forceChannel?: string; forceGroup?: string; paymentQrUrl?: string;
  welcomeMedia?: string; bbr?: boolean; extraAdminChatIds?: string[];
  /** Per-feature kill switches. Missing key = feature enabled. */
  features?: {
    botReplies?: boolean; dashboard?: boolean; myAccounts?: boolean; profile?: boolean;
    activity?: boolean; usageLogs?: boolean; buy?: boolean; wallet?: boolean;
    topup?: boolean; trial?: boolean; referrals?: boolean; giftCodes?: boolean;
    coupons?: boolean; currencySwitch?: boolean; support?: boolean; adminPanel?: boolean;
    /** Granular purchase kill switches. Missing key = enabled. */
    buyPrepaid?: boolean; buyWithPoints?: boolean; buyWithTopup?: boolean;
    buyWithGifted?: boolean; buyWithRealMoney?: boolean;
  };
}










export interface PanelSettings {
  domain: string; referralEnabled?: boolean; pointsPerSignup?: number;
  pointsPerReferrer?: number; pointsPerReferee?: number; pointValueCents?: number;
  pointsPerUnit?: number; maxPointsPerUser?: number; maxReferralsPerUser?: number;
  brandName?: string; brandLogoUrl?: string; vpnDomain?: string; vpnUsePanelDomain?: boolean;
  localNodeVpnDomain?: string; localNodePanelDomain?: string;
  xrayUpdateAlerts?: boolean;
  hostsMatrix?: string; port?: number; bbr?: boolean; tlsMode?: string; dnsProvider?: string;
  sshBanner?: string; dbPath?: string; tlsPorts?: number[]; plainPorts?: number[]; endpoints?: string[];
  panelDataLimitGiB?: number; repoUrl?: string; timezone?: string; contactTelegram?: string;
  paymentCurrency?: string; currencySymbol?: string; pkrPerUsd?: number;
  contactWhatsapp?: string; githubUrl?: string; directDomain?: string; directPort?: number;
  cloudflareToken?: string;
  autoSuspend?: boolean; sshBannerVariables?: string;
  /** false = pre-auth SSH banner turned off on every node (template kept). */
  sshBannerEnabled?: boolean;
  /** Post-login SSH server message, printed once the tunnel is up. */
  sshServerMessage?: string;
  sshServerMessageEnabled?: boolean;

  /** Four IP-strike modes; "warn"/"warning_suspend" are legacy aliases. */
  ipLimitAction?: "kill" | "kill_ban" | "reject_new" | "suspend" | "warn" | "warning_suspend"; ipLimitMaxWarnings?: number;

  ipLimitGraceTimeMins?: number; ipBanMinutes?: number; ipBanSafeIps?: string;
  paymentQrUrl?: string; paymentInstructions?: string;

  trialsEnabled?: boolean; trialDurationHours?: number; trialDurationMinutes?: number; 
  trialQuotaGb?: number; trialQuotaMb?: number; trialIpLimit?: number; trialProtocol?: Protocol | "";
  subscriptionEnabled?: boolean; subscriptionTitle?: string; subscriptionUpdateHours?: number;
  subscriptionSupportUrl?: string; subscriptionLandingUrl?: string;
  supportBotUsername?: string; supportBotToken?: string; 
  subscriptionPublicDomain?: string; subscriptionPublicPort?: number;
  subscriptionPublicPath?: string; subscriptionCertStatus?: string;
  subscriptionIncludeUsage?: boolean; subscriptionIncludeExpiry?: boolean;
  subscriptionShowRaw?: boolean;
  /** "basic" hides the reseller-only surface, "advanced" shows the full panel. */
  panelEdition?: "basic" | "advanced";

}


















export interface TrafficPoint {
  ts: string; rxBytes: number; txBytes: number;
  xrayRxBytes?: number; xrayTxBytes?: number;
  sshRxBytes?: number; sshTxBytes?: number;
  t?: string; nodes?: Record<string, number>;
}



export interface ReferralOverview {
  settings: { enabled: boolean; pkrPerUsd: number; pointsPerUnit: number; [k: string]: any };
  stats: { totalUsers: number; totalReferred: number; totalReferrers: number; totalPointsPaid: number; totalPointsBalance?: number; logEntries: number };
  topReferrers: any[]; logs: any[]; referredBy: Record<string, any[]>;
}


export interface BotUser { 
  telegramId: string; telegramName?: string | null; referralCode?: string | null; points: number; 
  referredBy?: string; referralsCount?: number; joinedAt?: string; 
  firstPurchaseAt?: string; trialUsedAt?: string; trialResetAllowed?: boolean;
}
export interface BotUserActivity {
  profile: any;
  accounts: any[];
  payments: any[];
  points: any[];
  gifts: any[];
  referrals: any[];
  referrer: any;
  trialCount: number;
  trialAccounts: any[];
  topup?: {
    giftedAvailableCents: number;
    giftedCreditedCents: number;
    paidAvailableCents: number;
    paidCreditedCents: number;
  } | null;
}

export interface SystemStatus {
  uptimeSeconds: number; cpuPercent: number; memoryPercent: number;
  memoryUsedMb: number; memoryTotalMb: number;
  diskPercent: number; diskUsedGb: number; diskTotalGb: number;
  netRxMbps: number; netTxMbps: number;
  hostname: string; os: string; kernel: string; ipv4: string;
  nics?: { name: string; rx: number; tx: number; rxBps?: number; txBps?: number }[];
  services: { name: string; status?: string; uptime?: string; running?: boolean }[];
  loadAvg?: number[];
  cores?: number;
}


export interface VersionHistory { commits: any[]; total: number; }







export interface LogEntry { id: string; ts: string; type: "audit" | "service" | "auth" | "strike"; level: string; action: string; message: string; actor?: string; target?: string; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; changes?: { field?: string; key?: string; before?: unknown; after?: unknown }[] | null; }
export interface SupportMessage { 
  id: string; ts: string; text: string; sender: "admin" | "user"; type?: "text" | "media"; 
  mediaUrl?: string; createdAt: string; deliveredAt?: string; deliveryError?: string; 
  fileId?: string; mediaType?: string; caption?: string; bot?: string;
}
export interface SupportThread { 
  id: string; telegramId: string; telegramName: string; lastMessageAt: string; 
  unreadCount: number; status: "open" | "closed"; messages: SupportMessage[];
  name: string; total: number; lastAt: string; lastSender: string; lastText: string;
  unread: number; accountId?: string; lastId?: number; open?: boolean;
}


export interface VersionInfo { version: string; channel: string; date: string; currentCommit?: string; currentDate?: string; latestCommit?: string; behind?: number; repo?: string; }
export interface BuildInfo { 
  hash: string; date: string; branch: string; buildTime?: string; commit?: string; 
  stars?: number; forks?: number; openIssues?: number; updateAvailable?: boolean; 
  latestKnown?: boolean;
  latestMessage?: string; latestShort?: string; githubUrl?: string; latest?: string; 
  buildNumber?: number; slug?: string; commitShort?: string; behind?: number;
  version?: string;
  commitMessage?: string; latestDate?: string; latestAuthor?: string;
  updateCommand?: string;
  /** Configured Git origin check. */
  integrity?: {
    official: boolean; officialRepo: string;
    remoteOfficial: boolean; bannerAttributionOk: boolean;
    issues: string[]; notice: string;
  };
}



export interface BulkCreateJob {
  id: string; total: number; done: number; ok: number;
  status: "running" | "done";
  created: { id: string; username: string; password: string; uuid: string; ids: string[]; protocols: string[]; warning?: string | null }[];
  errors: string[];
  startedAt: string; finishedAt?: string | null;
}

export interface LiveConnection { nodeIds?: string[]; id: string; username: string; protocol: Protocol; ip: string; connectedAt: string; rxBytes: number; txBytes: number; accountId?: string; country?: string; upBps?: number; downBps?: number; city?: string; sharedRate?: number; device?: string;
  /** Last time the node actually observed this session (ISO). */
  lastSeenAt?: string;
  /** Same observation as epoch milliseconds; 0/undefined on legacy agents. */
  at?: number; }

export interface ConnectionProfile {
  id: string; name: string; type: Protocol; host: string; port: number;
  params: Record<string, string>; uri: string;
  label: string; link: string; security: string; path?: string; 
  network: XrayNet | string; text: string; nodeId: string;
  country: string; username?: string; password?: string;
  mode?: string; cdn?: string; device?: string; address?: string; sni?: string;
  portRange?: string; obfs?: string;
  xrayOutbound?: Record<string, unknown>;
  xrayClientConfig?: Record<string, unknown>;
  reverseListenPort?: number;
}









export interface UserDetail {
  account: Account; planName?: string; subscriptionUrl: string; daysRemaining: number;
  assignedNodeIds?: string[];
  traffic?: { daily: any[]; hourly?: any[]; today?: number; week?: number; month?: number; [k: string]: any }; liveRate?: { upBps: number; downBps: number };
  hourly?: any[];

  loginUsername?: string; usage?: { totalGb: number; usedGb: number; percent: number; limitBytes?: number };
  host?: string; connectionProfiles?: ConnectionProfile[]; activeIps?: any[];
  configLink?: string; configText?: string; cdns?: any[];
}






export interface Backup { id: string; createdAt: string; sizeBytes: number; kind: string; destination: string; status: string; }
export interface RemoteBackupCfg { enabled: boolean; provider: string; hasSecret?: boolean; endpoint?: string; region?: string; bucket?: string; accessKey?: string; accessKeyId?: string; secretAccessKey?: string; prefix?: string; pathStyle?: boolean; }
export interface Alert { id: string; ts: string; level: string; message: string; acknowledged: boolean; source?: string; nodeId?: string; }








const IS_PREVIEW = typeof window !== "undefined"
  && typeof (window as { location?: { hostname?: string } }).location?.hostname === "string"
  && /lovable\.(app|dev)$|lovableproject\.com$|localhost|127\.0\.0\.1/.test(window.location.hostname);

export function symbolForCurrency(code: string) {
  return currencyPresets.find(p => p.value === code)?.symbol || "$";
}

export function getUserCurrency() {
  if (typeof window === "undefined") return { code: "USD", symbol: "$", rate: 1 };
  try {
    const code = localStorage.getItem("gr_currency") || "USD";
    const symbol = localStorage.getItem("gr_currency_symbol") || symbolForCurrency(code);
    const rate = Number(localStorage.getItem("gr_currency_rate") || 1);
    return { code, symbol, rate };
  } catch {
    return { code: "USD", symbol: "$", rate: 1 };
  }
}

export function setUserCurrency(code: string, rate: number = 1) {
  if (typeof window === "undefined") return;
  localStorage.setItem("gr_currency", code);
  localStorage.setItem("gr_currency_symbol", symbolForCurrency(code));
  localStorage.setItem("gr_currency_rate", rate.toString());
  window.dispatchEvent(new Event("storage"));
}

export function clearUserCurrency() {
  if (typeof window === "undefined") return;
  localStorage.removeItem("gr_currency");
  localStorage.removeItem("gr_currency_symbol");
  localStorage.removeItem("gr_currency_rate");
  window.dispatchEvent(new Event("storage"));
}

export function getPanelCurrency() {
  // In a real app this might fetch from settings; here we mock panel base
  return { code: "USD", symbol: "$", pkrPerUsd: 280 };
}


export const api = {

  auth: {
    async login(u: string, p: string) { return req<{ ok: boolean }>("/auth/login", { method: "POST", body: JSON.stringify({ username: u, password: p }) }); },
    async logout() { return req<{ ok: boolean }>("/auth/logout", { method: "POST" }); },
    async me() { return req<{ username: string } | null>("/auth/me"); },
  },
  system: {
    async status() { return req<SystemStatus>("/status"); },
    // Journal tails for the box the panel itself runs on. Remote nodes answer
    // the same question over the pinned /rpc/logs channel; the local node has
    // no agent host/port to dial, which is why its Service logs card used to
    // read "missing host / agentPort" forever.
    async logs(units?: string[], lines = 80) {
      const q = new URLSearchParams();
      if (units?.length) q.set("units", units.join(","));
      q.set("lines", String(lines));
      return req<{ ok: boolean; logs: Record<string, string> }>(`/system/logs?${q.toString()}`);
    },
    // `nodeId` scopes the series to a single node. Without it the backend
    // returns the whole fleet, which is why every node page used to show the
    // combined VPN total instead of its own traffic.
    async traffic(range: string, nodeId?: string) {
      const q = new URLSearchParams({ range });
      if (nodeId) q.set("nodeId", nodeId);
      return req<TrafficPoint[]>(`/traffic?${q.toString()}`);
    },
    // REMOVED — `nodeTraffic()` proxied the legacy `/system/node-traffic`
    // table. That table was written only by the browser relay that is now a
    // no-op, so it is a frozen duplicate ledger. Per-node history comes from
    // the panel heartbeat ledger (getNodeHourly / /api/traffic).
    async totals() { return req<{ rxBytes: number; txBytes: number }>("/traffic/totals"); },
    async version(refresh = false) { return req<VersionInfo & { currentDate?: string }>(refresh ? "/version?refresh=1" : "/version"); },
    async buildInfo(refresh = false) { return req<BuildInfo>(refresh ? "/version/build?refresh=1" : "/version/build"); },
    async history() { return req<VersionHistory>("/version/history"); },


    async update() { const res = await req<{ ok: boolean }>("/update", { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async restartService(name: string) { const res = await req<{ ok: boolean }>(`/service/restart/${name}`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async speedtest() { return req<any>("/speedtest"); },
    async toggleBbr(enabled: boolean) { const res = await req<{ ok: boolean }>("/settings/bbr", { method: "POST", body: JSON.stringify({ enabled }) }); invalidateFeed(); void getFeed(); return res; },
    async adminNotify(enabled: boolean) { return req<any>("/settings/admin-notify", { method: "POST", body: JSON.stringify({ enabled }) }); },

  },
  accounts: {
    async search(q: string) {
      return req<Pick<Account, "username" | "id" | "protocol" | "status">[]>(`/admin/account-search?q=${encodeURIComponent(q)}`);
    },
    async list(protocol?: string) {
      const rows = await req<Account[]>(protocol ? `/accounts?protocol=${protocol}` : "/accounts");
      if (!Array.isArray(rows)) throw new Error("The panel returned an invalid account list.");
      return rows;
    },
    async get(id: string) {
      const row = await req<Account>(`/accounts/${id}`);
      return row;
    },
    async create(inp: any) { const res = await req<Account>("/accounts", { method: "POST", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async update(id: string, inp: any) { const res = await req<Account>(`/accounts/${id}`, { method: "PATCH", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async remove(id: string) { const res = await req<{ ok: boolean; retainedPurchase?: boolean }>(`/accounts/${id}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
    async bulkCreate(payload: {
      count: number; protocol: "ssh" | "xray" | "zivpn" | "wireguard" | "amneziawg" | "mtproto"; xrayProtocols?: string[];
      usernamePrefix: string; passwordMode?: "random" | "fixed"; password?: string;
      passwordLength?: number; template?: Record<string, unknown>;
    }) { return req<{ jobId: string; total: number }>("/accounts/bulk-create", { method: "POST", body: JSON.stringify(payload) }); },
    async bulkCreateStatus(jobId: string) { return req<BulkCreateJob>(`/accounts/bulk-create/${jobId}`); },
    async revokeQueue() { return req<{ pending: number }>("/accounts/revoke-queue"); },
    async bulk(action: string, ids: string[], days?: number) { const res = await req<any>("/accounts/bulk", { method: "POST", body: JSON.stringify({ action, ids, days }) }); invalidateFeed(); void getFeed(); return res; },
    async repair(id: string) { const res = await req<any>(`/accounts/${id}/repair`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async rotateToken(id: string) { const res = await req<any>(`/accounts/${id}/token/rotate`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async config(id: string) { return req<any>(`/accounts/${id}/config`); },
    async wireguard(id: string) { return req<WireguardBundle>(`/accounts/${id}/wireguard`); },
    /** One Telegram proxy link per assigned server running the proxy. */
    async mtproto(id: string) { return req<MtprotoBundle>(`/accounts/${id}/mtproto`); },
    async rotateMtproto(id: string) { const res = await req<MtprotoBundle>(`/accounts/${id}/mtproto/rotate`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async subscriptionUrl(id: string) { return req<any>(`/accounts/${id}/subscription`); },
    async subscriptionHits(id: string, limit = 50) { return req<any[]>(`/accounts/${id}/subscription/hits?limit=${limit}`); },

    async rotateSubscription(id: string) { const res = await req<any>(`/accounts/${id}/subscription/rotate`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    // Backend route is /accounts/{id}/reset-traffic — the old /traffic/reset
    // path 404'd, so "Reset traffic" silently did nothing.
    async resetTraffic(id: string) { const res = await req<any>(`/accounts/${id}/reset-traffic`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async cancelPrepaid(id: string, options: { refund: boolean; reason: string }) {
      const res = await req<{ ok: boolean; refunded: boolean; nodeIds?: string[] }>(`/accounts/${encodeURIComponent(id)}/cancel-prepaid`, {
        method: "POST", body: JSON.stringify(options),
      });
      void import("./nodes-store").then(({ syncAccountToNodes }) => {
        syncAccountToNodes(id, { instant: true, nodeIds: res.nodeIds });
      });
      invalidateFeed(); void getFeed(); return res;
    },
    async rateHistory(id: string, limit = 1440) { return req<any[]>(`/accounts/${id}/rate-history?limit=${limit}`); },
    async detail(id: string) { return req<UserDetail>(`/accounts/${id}/detail`); },
    async sendTelegram(id: string, msg?: string) { return req<any>(`/accounts/${id}/telegram/send`, { method: "POST", body: msg ? JSON.stringify({ message: msg }) : undefined }); },
  },

  plans: {
    async list() { return req<Plan[]>("/plans"); },
    // Editing an existing plan MUST send PATCH. POST /plans always inserts a
    // new row, so the old implementation created a duplicate plan on every
    // edit/toggle while the bot kept reading the untouched original. That is
    // why price/quota changes never showed up in the Telegram plan list.
    async save(p: any) {
      const id = typeof p?.id === "string" ? p.id.trim() : "";
      const res = id
        ? await req<Plan>(`/plans/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(p) })
        : await req<Plan>("/plans", { method: "POST", body: JSON.stringify(p) });
      invalidateFeed(); void getFeed(); return res;
    },
    async remove(id: string) { const res = await req<any>(`/plans/${id}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
  },
  purchases: {
    list(page: number, appeals: boolean) {
      return req<{ items: PurchasedAccount[]; hasMore: boolean }>(`/admin/purchased-accounts?page=${page}&appeals=${appeals}`);
    },
    detail(id: string) {
      return req<PurchasedAccount>(`/admin/purchased-accounts/${encodeURIComponent(id)}`);
    },
    async act(id: string, action: PurchaseAction) {
      const result = await req<{ ok: boolean; changed: number; accountIds?: string[] }>(`/admin/purchased-accounts/${encodeURIComponent(id)}`, {
        method: "POST", body: JSON.stringify({ action }),
      });
      invalidateFeed();
      void getFeed();
      return result;
    },
  },
  payments: {
    async pendingSummary() { return req<{ count: number; latest: string[] }>("/payments/pending-summary"); },
    async daily(days: number[]) { return req<{ orders: number; cents: number }[]>("/payments/daily?days=" + days.join(",")); },
    async list(status?: string) { return req<Payment[]>(`/payments${status ? `?status=${status}` : ""}`); },
    async decide(id: string, s: string, reason?: string) { const res = await req<any>(`/payments/${id}/decide`, { method: "POST", body: JSON.stringify({ status: s, reason }) }); invalidateFeed(); void getFeed(); return res; },
    async message(id: string, text: string) { return req<{ ok: boolean }>(`/payments/${id}/message`, { method: "POST", body: JSON.stringify({ text }) }); },
    async revoke(id: string, reason?: string, deleteAccounts = true) {
      const res = await req<{ ok: boolean; removed: string[] }>(`/payments/${id}/revoke`, { method: "POST", body: JSON.stringify({ reason, deleteAccounts }) });
      invalidateFeed(); void getFeed();
      return res ?? { ok: true, removed: [] as string[] };
    },
    async remove(id: string) { const res = await req<any>(`/payments/${id}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
  },

  wallet: {
    async list() { return req<WalletTx[]>("/wallet"); },
    async balance() { return req<{ balanceCents: number }>("/wallet/balance"); },
    async credit(amountCents: number, reason: string) { const res = await req<any>("/wallet/credit", { method: "POST", body: JSON.stringify({ amountCents, reason }) }); invalidateFeed(); void getFeed(); return res; },
    async summary() {
      return req<{
        users: { telegramId: string; points: number; moneyCents: number; prepaidCount: number }[];
        funding?: { currency: string; paidCents: number; giftedCents: number }[];
        pending: { topup: number; prepaid: number };
        recent: { id: number; ts: string; telegram_id: string; track: string; delta: number; balance_after: number; kind: string; ref: string; note: string; admin_actor: string }[];
      }>("/wallet/summary");
    },
    async txns(track?: "points" | "money" | "prepaid", telegramId?: string, limit = 1000) {
      const q = new URLSearchParams();
      if (track) q.set("track", track);
      if (telegramId) q.set("telegramId", telegramId);
      q.set("limit", String(limit));
      return req<{ id: number; ts: string; telegram_id: string; track: string; delta: number; balance_after: number; kind: string; ref: string; note: string; admin_actor: string }[]>(`/wallet/txns?${q.toString()}`);
    },
    latestTopup() {
      return req<{ id: number; createdAt: string; amountCents: number; status: string; buyer: string } | null>("/wallet/topup/latest");
    },
    async requests(status?: "pending" | "approved" | "rejected") {
      const q = status ? `?status=${status}` : "";
      return req<{
        topup: { id: number; ts: string; telegram_id: string; amount_cents: number; method: string; ref_note: string; has_proof?: number; status: string; decided_by: string; decided_ts: string; admin_note: string }[];
        prepaid: { id: number; ts: string; telegram_id: string; plan_id: string; qty: number; status: string; decided_by: string; decided_ts: string; admin_note: string }[];
      }>(`/wallet/requests${q}`);
    },
    async requestTopup(telegramId: string, amountCents: number, method = "manual", note = "") {
      const res = await req<{ ok: boolean; id: number }>("/wallet/topup/request", { method: "POST", body: JSON.stringify({ telegramId, amountCents, method, note }) });
      invalidateFeed(); void getFeed(); return res;
    },
    async requestPrepaid(telegramId: string, planId: string, qty = 1, note = "") {
      const res = await req<{ ok: boolean; id: number }>("/wallet/prepaid/request", { method: "POST", body: JSON.stringify({ telegramId, planId, qty, note }) });
      invalidateFeed(); void getFeed(); return res;
    },
    async decideTopup(id: number, approve: boolean, note = "") {
      const res = await req<{ ok: boolean; status: string; balanceAfter: number }>(`/wallet/topup/${id}/decide`, { method: "POST", body: JSON.stringify({ approve, note }) });
      invalidateFeed(); void getFeed(); return res;
    },
    async decidePrepaid(id: number, approve: boolean, note = "") {
      const res = await req<{ ok: boolean; status: string; balanceAfter: number }>(`/wallet/prepaid/${id}/decide`, { method: "POST", body: JSON.stringify({ approve, note }) });
      invalidateFeed(); void getFeed(); return res;
    },
    async gift(telegramId: string, track: "points" | "money" | "prepaid" | string, amount: number, reason: string, planId?: string, extra?: { customMessage?: string; invoiceRef?: string; moneyScope?: "real" | "gifted" | "any" }) {
      const res = await req<{ ok: boolean; balanceAfter: number }>("/wallet/gift", {
        method: "POST",
        body: JSON.stringify({ telegramId, track, amount, reason, planId: planId || "", customMessage: extra?.customMessage || "", invoiceRef: extra?.invoiceRef || "", moneyScope: extra?.moneyScope || "any" }),
      });
      invalidateFeed(); void getFeed(); return res;
    },
    exportUrl() { return "/api/wallet/export.xlsx"; },
    async monthlyClose() {
      const res = await req<{ ok: boolean; sent: number; failed: number; users: number }>("/wallet/monthly-close", { method: "POST" });
      invalidateFeed(); void getFeed(); return res;
    },
  },


  bot: {
    async get() { return req<BotSettings>("/settings/bot"); },
    async save(s: any) { const res = await req<any>("/settings/bot", { method: "POST", body: JSON.stringify(s) }); invalidateFeed(); void getFeed(); return res; },
    async restart() { const res = await req<any>("/service/restart/autoscript-bot", { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async upload(file: File) { const fd = new FormData(); fd.append("file", file, file.name); const res = await req<any>("/admin/bot/upload", { method: "POST", body: fd }); invalidateFeed(); void getFeed(); return res; },
    async getBotUsers() { return req<BotUser[]>("/admin/bot/users"); },
    async getBotUser(id: string) { return req<BotUserActivity>(`/admin/bot/users/${id}`); },
    async updateBotUser(id: string, inp: any) { const res = await req<any>(`/admin/bot/users/${id}`, { method: "PATCH", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async broadcastAudience() { return req<any>("/admin/bot/broadcast/audience"); },
    async broadcast(kindOrMsg: string, textOrUsers?: any, silentOrMsg?: any, extra?: any, pickedIds?: string[]) { 
      // Handle two possible signatures
      if (typeof textOrUsers === 'string') {
        return req<any>("/admin/bot/broadcast", { method: "POST", body: JSON.stringify({ kind: kindOrMsg, text: textOrUsers, silent: !!silentOrMsg, ...extra, pickedIds }) });
      }
      return req<any>("/admin/bot/broadcast", { method: "POST", body: JSON.stringify({ message: kindOrMsg, users: textOrUsers }) }); 
    },
    async dm(inp: any) { return req<any>("/admin/bot/dm", { method: "POST", body: JSON.stringify(inp) }); },
    async sendDm(id: string, msg: string) { return req<any>(`/admin/bot/users/${id}/message`, { method: "POST", body: JSON.stringify({ message: msg }) }); },
    async sendTelegram(ids: string[], msg: string) { return req<any>("/admin/bot/telegram/send", { method: "POST", body: JSON.stringify({ ids, message: msg }) }); },

  },
  billing: {
    async killSwitch() { return req<any>("/billing/killswitch"); },
    async saveKillSwitch(payload: any) { return req<any>("/billing/killswitch", { method: "POST", body: JSON.stringify(payload) }); },
  },
  // The support surface lives on the legacy agent under /admin/support/*.
  // The old /support/threads* paths existed on neither side and 404'd on
  // every poll.
  support: {
    async unread() { return req<{ count: number }>("/admin/support/unread"); },
    async listThreads() { return req<{ threads: SupportThread[] }>("/admin/support/threads"); },
    async threads() { return this.listThreads(); },
    async getThread(id: string) { return req<{ messages: SupportMessage[] }>(`/admin/support/thread/${encodeURIComponent(id)}`); },
    async messages(id: string) { return req<{ messages: SupportMessage[] }>(`/admin/support/thread/${encodeURIComponent(id)}`); },
    async reply(threadId: string, text: string) { return req<any>("/admin/support/reply", { method: "POST", body: JSON.stringify({ telegramId: threadId, text }) }); },
    async replyMedia(threadId: string, file: File, caption?: string) {
      const fd = new FormData();
      fd.append("telegramId", threadId);
      fd.append("file", file);
      if (caption) fd.append("caption", caption);
      return req<any>("/admin/support/reply/media", { method: "POST", body: fd });
    },
    close(threadId: string) {
      return req<{ open: boolean }>(`/admin/support/thread/${encodeURIComponent(threadId)}/close`, { method: "POST" });
    },
    async markRead(threadId: string, through?: number) {
      const suffix = through === undefined ? "" : `?through=${encodeURIComponent(through)}`;
      return req<{ ok: boolean }>(`/admin/support/thread/${encodeURIComponent(threadId)}/read${suffix}`, { method: "POST" });
    },
    fileUrl(fileId: string, bot: string = "main") { return `/api/admin/support/file/${fileId}?bot=${bot}`; },
    async getMute(threadId: string) { return req<{ ok: boolean; mute: any }>(`/support/mute/${encodeURIComponent(threadId)}`); },
    async setMute(threadId: string, minutes: number, reason = "") {
      return req<any>("/support/mute", { method: "POST", body: JSON.stringify({ telegramId: threadId, minutes, reason }) });
    },
  },


  users: {
    async drawGiveaway(count: number) {
      return req<{ winners: { telegramId: string; telegramName?: string }[] }>("/users/giveaway/draw", { method: "POST", body: JSON.stringify({ count }) });
    },
    async awardGiveaway(input: { drawId: string; telegramId: string; track: "points" | "money" | "prepaid"; amount: number; planId?: string; message?: string }) {
      return req<{ accountIds: string[]; notified: boolean }>("/users/giveaway/award", { method: "POST", body: JSON.stringify(input) });
    },
    async list(q?: string, limit = 50) { return req<any>(`/admin/users?q=${encodeURIComponent(q || "")}&limit=${limit}`); },
    async resetTrial(id: string) { return api.referrals.resetTrial(id); },
    async block(id: string) { return api.referrals.toggleUserBlock(id, true); },
    async unblock(id: string) { return api.referrals.toggleUserBlock(id, false); },
    async activity(id: string) { return req<BotUserActivity>(`/users/${encodeURIComponent(id)}/activity`); },
    async bulk(action: string, ids: string[], days?: number) { return api.accounts.bulk(action, ids, days); },
    async getWalletSummary() { return req<any>("/admin/users/wallet-summary"); },

  },




  logs: {
    async list(type?: string, limit = 100) { return req<LogEntry[]>(`/logs?limit=${limit}${type ? `&type=${type}` : ""}`); },
    async strikes() { return this.list("strike", 100); },
    async clear() { const res = await req<any>("/logs/clear", { method: "POST" }); invalidateFeed(); void getFeed(); return res; },

  },
  connections: {
    async list() { return req<LiveConnection[]>("/connections"); },
    async kick(id: string) { const res = await req<{ ok: boolean; disconnected: number; failedNodes?: string[] }>(`/connections/${encodeURIComponent(id)}/kick`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async kickAll(accountId?: string) { const res = await req<any>("/connections/kick-all", { method: "POST", body: JSON.stringify({ accountId }) }); invalidateFeed(); void getFeed(); return res; },
  },
  backups: {
    async list() { return req<Backup[]>("/backups"); },
    async create(dest: string = "local") { const res = await req<any>("/backups", { method: "POST", body: JSON.stringify({ destination: dest }) }); invalidateFeed(); void getFeed(); return res; },
    async restore(id: string) { const res = await req<any>(`/backups/${id}/restore`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async remove(id: string) { const res = await req<any>(`/backups/${id}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
    downloadUrl(id: string) { return `${apiBaseUrl()}/api/backups/${encodeURIComponent(id)}/download`; },
    async remoteGet() { return req<RemoteBackupCfg>("/backups/remote/config"); },
    async remoteSave(cfg: any) { const res = await req<any>("/backups/remote/config", { method: "POST", body: JSON.stringify(cfg) }); invalidateFeed(); void getFeed(); return res; },
    async remoteSet(cfg: any) { return this.remoteSave(cfg); },
    async remoteTest() { return req<any>("/backups/remote/test", { method: "POST" }); },
  },

  alerts: {
    async list() { return req<Alert[]>("/alerts"); },
    async ack(id: string) { const res = await req<any>(`/alerts/${id}/ack`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async ackAll() { const res = await req<any>("/alerts/ack-all", { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
  },
  gifts: {
    async list() { return req<any>("/gifts"); },
    async create(inp: any) { const res = await req<GiftCode>("/gifts", { method: "POST", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async update(code: string, inp: any) { const res = await req<any>(`/gifts/${code}`, { method: "PATCH", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async remove(code: string) { const res = await req<any>(`/gifts/${code}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
    async redemptions(code?: string) { return req<any>(code ? `/gifts/redemptions?code=${code}` : "/gifts/redemptions"); },
    async sendToChat(code: string, chatId: string) { return req<any>("/gifts/send-to-chat", { method: "POST", body: JSON.stringify({ code, chatId }) }); },
    async chats() { return req<any[]>("/gifts/chats"); },
    async broadcast(code: string) { return req<any>("/gifts/broadcast", { method: "POST", body: JSON.stringify({ code }) }); },
  },


  invoices: {
    async list() { return req<Invoice[]>("/invoices"); },
    async send(id: string, via: "email" | "telegram" = "telegram") { return req<any>(`/invoices/${id}/send`, { method: "POST", body: JSON.stringify({ via }) }); },
    pdfUrl(id: string) { return `/api/invoices/${id}/pdf`; },
    exportUrl(format: string = "xlsx", range?: any) {
      let url = `/api/invoices/export?format=${format}`;
      if (range?.start) url += `&start=${range.start}`;
      if (range?.end) url += `&end=${range.end}`;
      return url;
    },
    async txns(kind?: string, telegramId?: string, limit = 100) { 
      return req<WalletTx[]>(`/wallet/txns?limit=${limit}${kind ? `&kind=${kind}` : ""}${telegramId ? `&telegramId=${telegramId}` : ""}`); 
    },
    async history(kind?: string, limit = 100) {
      return req<WalletTx[]>(`/wallet/history?limit=${limit}${kind ? `&kind=${kind}` : ""}`);
    },




  },
  outbounds: {
    async list() { return req<Outbound[]>("/outbounds"); },
    async create(inp: any) { const res = await req<Outbound>("/outbounds", { method: "POST", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async update(id: string, inp: any) { const res = await req<any>(`/outbounds/${id}`, { method: "PATCH", body: JSON.stringify(inp) }); invalidateFeed(); void getFeed(); return res; },
    async remove(id: string) { const res = await req<any>(`/outbounds/${id}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
    async getPolicy(nodeId?: string) { return req<OutboundPolicy>(nodeId ? `/outbounds/policy?nodeId=${nodeId}` : "/outbounds/policy"); },
    async savePolicy(policy: any, nodeId?: string) { const res = await req<any>("/outbounds/policy", { method: "POST", body: JSON.stringify({ ...policy, nodeId }) }); invalidateFeed(); void getFeed(); return res; },
    async installWarp(id: string) { const res = await req<any>(`/outbounds/${id}/install-warp`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async regenWarp(id: string) { const res = await req<any>(`/outbounds/${id}/regen-warp`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
    async updatePolicy(policy: any, nodeId?: string) { return this.savePolicy(policy, nodeId); },
    async setForAccount(accountId: string, outboundId: string | null) { const res = await req<any>(`/accounts/${accountId}/outbound`, { method: "POST", body: JSON.stringify({ outboundId }) }); invalidateFeed(); void getFeed(); return res; },
  },
  nodes: { 
    async list() { return req<any[]>("/nodes"); },
    // Panel-wide (global) values live under /routing/*; per-node overrides are
    // kept in the node-routing store and resolved into each node's policy.
    async getPorts() { return req<{ tcp: string[]; udp: string[] }>("/routing/ports"); },
    async savePorts(ports: { tcp: string[]; udp: string[] }) { return req<{ tcp: string[]; udp: string[] }>("/routing/ports", { method: "PUT", body: JSON.stringify(ports) }); },
    async getDns() { return req<{ primary: string; secondary: string; block_doh: boolean }>("/routing/dns"); },
    async saveDns(dns: { primary?: string; secondary?: string; block_doh?: boolean; preset?: string }) { return req<{ primary: string; secondary: string; block_doh: boolean }>("/routing/dns", { method: "PUT", body: JSON.stringify(dns) }); },
    /** Panel-wide torrent blocking. Off (torrents allowed) unless turned on. */
    async getTorrent() { return req<{ block: boolean }>("/routing/torrent"); },
    async saveTorrent(block: boolean) { return req<{ block: boolean }>("/routing/torrent", { method: "PUT", body: JSON.stringify({ block }) }); },
    /** Panel-wide WireGuard / AmneziaWG ports, MTU, obfuscation and client defaults. */
    async getWireguard() { return req<WireguardSettings>("/routing/wireguard"); },
    async saveWireguard(s: Partial<WireguardSettings>) { return req<WireguardSettings>("/routing/wireguard", { method: "PUT", body: JSON.stringify(s) }); },
    /** Telegram proxy port, fake-TLS domain, ad tag and per-server overrides. */
    async getMtproto() { return req<MtprotoSettings>("/routing/mtproto"); },
    async saveMtproto(s: Partial<MtprotoSettings>) { return req<MtprotoSettings>("/routing/mtproto", { method: "PUT", body: JSON.stringify(s) }); },
  },

  xray: {
    async restart() { return req<any>("/xray/restart", { method: "POST" }); },
    async versions(refresh = false) { return req<any>(`/xray/versions${refresh ? "?refresh=1" : ""}`); },
    async status() { return req<any>("/xray/status"); },
    async install(version: string) { return req<any>("/xray/install", { method: "POST", body: JSON.stringify({ version }) }); },
    async upgrade(version: string) { return req<any>("/xray/upgrade", { method: "POST", body: JSON.stringify({ version }) }); },
  },
  settings: {
    async get() {
      const s = await req<PanelSettings>("/settings");
      // Keep the client-side edition guard in sync on every settings read, so
      // reseller APIs switch off the moment Basic is selected.
      setPanelEdition(s?.panelEdition === "basic" ? "basic" : "advanced");
      // Cache the panel box's own VPN domain. VPN values ONLY: the panel /
      // RPC domain is a control-plane hostname and must never leak into a
      // client config, so there is no `domain` fallback here — it is used only
      // when the admin explicitly ticked "use the panel domain for VPN".
      setPanelBoxDomain(
        (s as any)?.localNodeVpnDomain,
        (s as any)?.vpnDomain,
        (s as any)?.vpnUsePanelDomain ? (s as any)?.domain : "",
      );
      return s;
    },

    async save(s: any) {
      // The agent exposes the settings mutation as PATCH /settings. Sending
      // POST returned 405 and nothing was ever applied — that is why the
      // "Apply all settings" button appeared to do nothing.
      const res = await req<any>("/settings", { method: "PATCH", body: JSON.stringify(s) });
      // Apply the edition switch instantly — no reload, no admin prompt.
      if (s && typeof s.panelEdition === "string") {
        setPanelEdition(s.panelEdition === "basic" ? "basic" : "advanced");
      }
      invalidateFeed(); void getFeed(); return res;
    },

    /** Save ONLY the SSH banner / server message and their switches. Returns
     *  the values the panel stored, so the editor shows what will survive a reload. */
    async saveSshMessages(s: {
      sshBanner?: string;
      sshServerMessage?: string;
      sshBannerEnabled?: boolean;
      sshServerMessageEnabled?: boolean;
    }) {
      return req<{
        ok: boolean;
        sshBanner: string;
        sshServerMessage: string;
        sshBannerEnabled: boolean;
        sshServerMessageEnabled: boolean;
      }>("/settings/ssh-messages", { method: "PATCH", body: JSON.stringify(s) });
    },

    async changePassword(p: string) { return req<any>("/settings/password", { method: "POST", body: JSON.stringify({ password: p }) }); },
    async issueSubscriptionCert() { return req<any>("/settings/subscription/issue-cert", { method: "POST" }); },
  },
  referrals: {
    program() { return req<{ enabled: boolean }>("/referrals/program"); },
    setProgram(enabled: boolean) {
      return req<{ enabled: boolean }>("/referrals/program", {
        method: "PATCH", body: JSON.stringify({ enabled }),
      });
    },
    async overview(limit = 1000) { return req<ReferralOverview>(`/referrals/overview?limit=${limit}`); },
    async userActivity(id: string) { return req<BotUserActivity>(`/referrals/user/${id}`); },
    async listUsers(q?: string, limit = 50, offset = 0) { return req<{ items: BotUser[]; total: number }>(`/referrals/users?limit=${limit}&offset=${offset}${q ? `&q=${q}` : ""}`); },
    async toggleUserBlock(id: string, blocked: boolean, reason?: string) { const res = await req<any>(`/referrals/user/${id}/block`, { method: "POST", body: JSON.stringify({ blocked, reason }) }); invalidateFeed(); void getFeed(); return res; },
    async resetTrial(id: string) { const res = await req<any>(`/referrals/user/${id}/trial/reset`, { method: "POST" }); invalidateFeed(); void getFeed(); return res; },
  },
  cdns: { 
    async list() { return req<any[]>("/cdns"); },
    async save(cdn: any) { return req<any>("/cdns", { method: "POST", body: JSON.stringify(cdn) }); },
    async remove(id: string) { return req<any>(`/cdns/${id}`, { method: "DELETE" }); },
  },
  routing: { async list() { return req<any[]>("/routing"); } },
  blocklist: {
    // The agent answers `{ domains: [...] }` on every one of these — the old
    // `any[]` return type is what made the page read `.length` off an object.
    async list() { return req<{ domains: string[] }>("/blocklist"); },
    async add(domains: string[]) { const res = await req<{ domains: string[] }>("/blocklist", { method: "POST", body: JSON.stringify({ domains }) }); invalidateFeed(); void getFeed(); return res; },
    // PUT replaces the whole set (POST only appends), which is what a removal
    // or a bulk edit needs.
    async replace(domains: string[]) { const res = await req<{ domains: string[] }>("/blocklist", { method: "PUT", body: JSON.stringify({ domains }) }); invalidateFeed(); void getFeed(); return res; },
    async remove(domain: string) { const res = await req<{ domains: string[] }>(`/blocklist/${encodeURIComponent(domain)}`, { method: "DELETE" }); invalidateFeed(); void getFeed(); return res; },
    /** Extra domains blocked on ONE node only (on top of the global list). */
    async nodeList(nodeId: string) { return req<{ nodeId: string; domains: string[]; global: string[] }>(`/blocklist/node/${encodeURIComponent(nodeId)}`); },
    async nodeReplace(nodeId: string, domains: string[]) { const res = await req<{ nodeId: string; domains: string[]; global: string[] }>(`/blocklist/node/${encodeURIComponent(nodeId)}`, { method: "PUT", body: JSON.stringify({ domains }) }); invalidateFeed(); void getFeed(); return res; },

  },
};






