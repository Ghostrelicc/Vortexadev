

/** Normalise a hostname reported by a node: no scheme, no path, lowercase. */
export function cleanHost(v: unknown): string {
  const h = String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split(":")[0];
  return /^[a-z0-9*]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ? h : "";
}

export const MAX_REASONABLE_BPS = 100_000_000_000; // 100 Gbps; above this is a bad NIC delta

export const EVENTS_CAP = 300;

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const KEEP_MINUTES = 6 * 60;
export const KEEP_HOURS = 400 * 24;

/** Keep at most ~13 months of daily rows per user. */
export const KEEP_DAYS = 400;

export function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}


export function saneRate(v: unknown): number {
  const n = num(v);
  return n <= MAX_REASONABLE_BPS ? n : 0;
}
