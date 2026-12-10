// Addresses the administrator is working from right now.
//
// The panel shares port 443 with the VPN listeners, and a device-limit ban
// DROPs an address on those ports. When the admin tests an account from the
// same connection (same Wi-Fi / NAT) as his browser, a strike on that account
// used to firewall his own address and the open panel tab died with
// ERR_CONNECTION_RESET. Every authenticated admin request records its client
// address here, and the heartbeat reply ships these to the nodes in the
// never-ban list (`ipBanSafe`).

export const ADMIN_IP_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED = 200;

const g = globalThis as unknown as { __grvpnAdminIps?: Map<string, number> };
function store(): Map<string, number> {
  if (!g.__grvpnAdminIps) g.__grvpnAdminIps = new Map();
  return g.__grvpnAdminIps;
}

function cleanIp(raw: string | null | undefined): string {
  let ip = String(raw ?? "").trim();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (!ip || !/^[0-9a-f:.]+$/i.test(ip)) return "";
  if (ip.startsWith("127.") || ip === "::1" || ip === "0.0.0.0") return "";
  return ip;
}

/** The browser's address as nginx / Cloudflare verified it. nginx appends the
 * real peer LAST in X-Forwarded-For; earlier hops are client-supplied. */
export function adminRequestIp(request: Request): string {
  const h = request.headers;
  const cf = cleanIp(h.get("cf-connecting-ip"));
  if (cf) return cf;
  const real = cleanIp(h.get("x-real-ip"));
  if (real) return real;
  const hops = (h.get("x-forwarded-for") || "").split(",").map((s) => s.trim()).filter(Boolean);
  return cleanIp(hops[hops.length - 1]);
}

export function noteAdminIp(ip: string, now: number = Date.now()): void {
  const clean = cleanIp(ip);
  if (!clean) return;
  const m = store();
  m.set(clean, now);
  if (m.size > MAX_TRACKED) {
    for (const [k, at] of m) if (now - at > ADMIN_IP_TTL_MS) m.delete(k);
    while (m.size > MAX_TRACKED) {
      const oldest = m.keys().next().value;
      if (oldest === undefined) break;
      m.delete(oldest);
    }
  }
}

export function recentAdminIps(now: number = Date.now()): string[] {
  const out: string[] = [];
  for (const [ip, at] of store()) if (now - at <= ADMIN_IP_TTL_MS) out.push(ip);
  return out;
}

/** Settings allowlist + every address an admin used in the last 24 h. */
export function banSafeIps(configured: readonly string[], now: number = Date.now()): string[] {
  return Array.from(new Set([...configured, ...recentAdminIps(now)])).slice(0, 400);
}

export function clearAdminIpsForTest(): void {
  store().clear();
}
