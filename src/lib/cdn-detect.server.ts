// CDN awareness for host checks.
//
// A Cloudflare-proxied hostname resolves to Cloudflare anycast addresses, never
// to the node's IP. The old host check only compared resolved IPs against the
// node address, so every CF-proxied host was reported as "does not point at the
// node" — the panel simply could not see that a CDN sits in front. This module
// recognises the edge from both the resolved address space and the response
// headers, so a proxied host validates instead of failing.

/** Published Cloudflare IPv4 / IPv6 ranges (cloudflare.com/ips). */
const CF_V4 = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
  "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
  "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
];
const CF_V6_PREFIXES = [
  "2400:cb00", "2606:4700", "2803:f800", "2405:b500",
  "2405:8100", "2a06:98c0", "2c0f:f248",
];

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = (out << 8) | n;
  }
  return out >>> 0;
}

function inV4Cidr(ip: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  const a = v4ToInt(ip);
  const b = v4ToInt(base);
  if (a === null || b === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (a & mask) === (b & mask);
}

export function isCloudflareIp(ip: string): boolean {
  const v = ip.trim().toLowerCase();
  if (!v) return false;
  if (v.includes(":")) return CF_V6_PREFIXES.some((p) => v.startsWith(p));
  return CF_V4.some((c) => inV4Cidr(v, c));
}

export type CdnVendor = "cloudflare" | "fastly" | "akamai" | "bunny" | "cdn" | null;

/** Identify the edge from response headers of a plain GET. */
export function cdnFromHeaders(headers: Headers): CdnVendor {
  const get = (k: string) => (headers.get(k) ?? "").toLowerCase();
  if (get("cf-ray") || get("cf-cache-status") || get("server").includes("cloudflare")) return "cloudflare";
  if (get("x-served-by").includes("cache") || get("server").includes("varnish") || get("x-fastly-request-id")) return "fastly";
  if (get("x-akamai-transformed") || get("server").includes("akamaighost")) return "akamai";
  if (get("server").includes("bunnycdn") || get("cdn-requestid")) return "bunny";
  if (get("via").includes("cache") || get("x-cache")) return "cdn";
  return null;
}

export function cdnFromIps(ips: string[]): CdnVendor {
  return ips.some(isCloudflareIp) ? "cloudflare" : null;
}

export const cdnLabel = (v: CdnVendor): string =>
  v === "cloudflare" ? "Cloudflare"
  : v === "fastly" ? "Fastly"
  : v === "akamai" ? "Akamai"
  : v === "bunny" ? "Bunny CDN"
  : v === "cdn" ? "a CDN"
  : "";
