// Browser-safe Xray version helpers shared by the fleet manager, the per-node
// card and the update watcher, so every surface compares releases the same way.

export function normalizeXrayVersion(v: unknown): string {
  return String(v ?? "").trim().replace(/^v/i, "");
}

export function parseXrayVersion(v: unknown): number[] {
  return normalizeXrayVersion(v).split(".").map((n) => parseInt(n, 10) || 0);
}

/** Positive when `a` is newer than `b`, negative when older, 0 when equal. */
export function compareXrayVersions(a: unknown, b: unknown): number {
  const pa = parseXrayVersion(a);
  const pb = parseXrayVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export type XrayVersionState = "up-to-date" | "outdated" | "ahead" | "unknown";

export function xrayVersionState(current: unknown, latest: unknown): XrayVersionState {
  const cur = normalizeXrayVersion(current);
  const lat = normalizeXrayVersion(latest);
  if (!cur || !lat || !/^\d/.test(cur) || !/^\d/.test(lat)) return "unknown";
  const cmp = compareXrayVersions(lat, cur);
  return cmp > 0 ? "outdated" : cmp < 0 ? "ahead" : "up-to-date";
}

export type XrayInstallDirection = "upgrade" | "downgrade" | "reinstall" | "install";

export function xrayInstallDirection(target: unknown, current: unknown): XrayInstallDirection {
  const t = normalizeXrayVersion(target);
  const c = normalizeXrayVersion(current);
  if (!t || !c || !/^\d/.test(c)) return "install";
  const cmp = compareXrayVersions(t, c);
  return cmp > 0 ? "upgrade" : cmp < 0 ? "downgrade" : "reinstall";
}

/** Dedupe and sort newest-first, stripping leading `v`. */
export function sortXrayVersions(list: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of list) {
    const n = normalizeXrayVersion(v);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out.sort((a, b) => compareXrayVersions(b, a));
}
