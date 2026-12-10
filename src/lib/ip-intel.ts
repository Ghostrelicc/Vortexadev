// Network intelligence for fleet node IPs — country, city, coordinates, ASN
// and carrier — resolved from a free, keyless, CORS-enabled public endpoint.
//
// Why this exists: a freshly added node knows its IP long before anyone fills
// in its country/city, so it either vanished from the map or landed on a
// country centroid for "XX". Looking the IP up gives the map a real position
// and a real network identity the moment the node appears.
//
// Primary:  https://ipwho.is/<ip>      (no key, no signup, CORS: *)
// Fallback: https://ipapi.co/<ip>/json (no key, CORS: *)
//
// Answers are cached in localStorage for 14 days: an IP's ASN and datacentre
// city do not move, and neither endpoint should be hammered on every render.

import { useEffect, useState } from "react";

export interface IpIntel {
  ip: string;
  country: string;      // display name, e.g. "Netherlands"
  countryCode: string;  // ISO-2, e.g. "NL"
  region: string;
  city: string;
  lat: number;
  lon: number;
  asn: string;          // e.g. "AS15169"
  isp: string;
  org: string;
  timezone: string;
  fetchedAt: number;
}

const KEY = "grvpn.ip-intel.v1";
const TTL = 14 * 24 * 60 * 60 * 1000;

let cache: Record<string, IpIntel> = {};
let loaded = false;
const inflight = new Set<string>();
const subs = new Set<(v: Record<string, IpIntel>) => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) cache = JSON.parse(raw) as Record<string, IpIntel>;
  } catch { cache = {}; }
}

function save() {
  try { window.localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* quota */ }
}

function emit() {
  cache = { ...cache };
  for (const fn of subs) fn(cache);
}

/** Public IPs only — a private/loopback address has no meaningful geolocation. */
export function isPublicIp(ip: string): boolean {
  const v = String(ip ?? "").trim();
  if (!v || v === "—") return false;
  if (v.includes(":")) return !/^(::1|fe80:|fc|fd)/i.test(v);
  const p = v.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return false;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return false;
  if (p[0] === 192 && p[1] === 168) return false;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
  if (p[0] === 169 && p[1] === 254) return false;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
  return true;
}

function fromIpWhoIs(ip: string, j: Record<string, unknown>): IpIntel | null {
  if (j?.success === false) return null;
  const conn = (j.connection ?? {}) as Record<string, unknown>;
  const tz = (j.timezone ?? {}) as Record<string, unknown>;
  const lat = Number(j.latitude);
  const lon = Number(j.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    ip,
    country: String(j.country ?? ""),
    countryCode: String(j.country_code ?? "").toUpperCase(),
    region: String(j.region ?? ""),
    city: String(j.city ?? ""),
    lat, lon,
    asn: conn.asn ? `AS${conn.asn}` : "",
    isp: String(conn.isp ?? ""),
    org: String(conn.org ?? conn.isp ?? ""),
    timezone: String(tz.id ?? ""),
    fetchedAt: Date.now(),
  };
}

function fromIpApi(ip: string, j: Record<string, unknown>): IpIntel | null {
  const lat = Number(j.latitude);
  const lon = Number(j.longitude);
  if (j?.error || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    ip,
    country: String(j.country_name ?? ""),
    countryCode: String(j.country_code ?? "").toUpperCase(),
    region: String(j.region ?? ""),
    city: String(j.city ?? ""),
    lat, lon,
    asn: String(j.asn ?? ""),
    isp: String(j.org ?? ""),
    org: String(j.org ?? ""),
    timezone: String(j.timezone ?? ""),
    fetchedAt: Date.now(),
  };
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const ctl = new AbortController();
    const t = window.setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
    window.clearTimeout(t);
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch { return null; }
}

/** Resolves one IP, using the cache when it is still fresh. */
export async function lookupIp(ip: string): Promise<IpIntel | null> {
  load();
  const key = String(ip ?? "").trim();
  if (!isPublicIp(key)) return null;
  const hit = cache[key];
  if (hit && Date.now() - hit.fetchedAt < TTL) return hit;
  if (inflight.has(key)) return hit ?? null;
  inflight.add(key);
  try {
    const a = await fetchJson(`https://ipwho.is/${encodeURIComponent(key)}`);
    let intel = a ? fromIpWhoIs(key, a) : null;
    if (!intel) {
      const b = await fetchJson(`https://ipapi.co/${encodeURIComponent(key)}/json/`);
      intel = b ? fromIpApi(key, b) : null;
    }
    if (intel) {
      cache[key] = intel;
      save();
      emit();
    }
    return intel;
  } finally {
    inflight.delete(key);
  }
}

/**
 * Keeps network intelligence warm for a set of node IPs. New IPs (a node that
 * was just added) are resolved immediately, so the map can place and label the
 * node on its very first heartbeat.
 */
export function useFleetIpIntel(ips: string[]): Record<string, IpIntel> {
  const [value, setValue] = useState<Record<string, IpIntel>>(() => { load(); return cache; });
  const signature = ips.filter(isPublicIp).sort().join(",");

  useEffect(() => {
    load();
    subs.add(setValue);
    setValue(cache);
    let alive = true;
    void (async () => {
      for (const ip of signature ? signature.split(",") : []) {
        if (!alive) break;
        const hit = cache[ip];
        if (hit && Date.now() - hit.fetchedAt < TTL) continue;
        await lookupIp(ip);
      }
    })();
    return () => { alive = false; subs.delete(setValue); };
  }, [signature]);

  return value;
}
