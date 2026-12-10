// Canonical account identity at heartbeat INGEST.
//
// One identity, fleet-wide: the ACCOUNT UUID. Every node agent keys Xray stats,
// SSH accounting and session rows off `accountId`, so ingest does not translate
// username / row-id dialects any more (legacy support removed — nodes and the
// panel are reinstalled onto this architecture).
//
// The table below exists only to resolve a canonical UUID to its human-readable
// username for display columns.

import { userSets } from "@/lib/heartbeat/state.server";
import type { Beat, NodeSession } from "@/lib/heartbeat/types";

interface Identity {
  /** canonical account UUID -> itself (membership set) */
  toCanonical: Map<string, string>;
  /** canonical account UUID -> human-readable username */
  display: Map<string, string>;
}

let cache: { at: number; seen: number; idx: Identity } | null = null;
const TTL_MS = 5_000;

function buildIndex(): Identity {
  const toCanonical = new Map<string, string>();
  const display = new Map<string, string>();
  for (const entry of userSets.values()) {
    const set = entry?.users;
    if (!set) continue;
    for (const raw of [...(set.xray ?? []), ...(set.ssh ?? []), ...(set.zivpn ?? [])]) {
      if (!raw || typeof raw !== "object") continue;
      const u = raw as Record<string, unknown>;
      const canonical = String(u["accountId"] ?? "").trim();
      if (!canonical) continue;
      const username = String(u["username"] ?? "").trim();
      toCanonical.set(canonical, canonical);
      if (username && username !== canonical) display.set(canonical, username);
    }
  }
  return { toCanonical, display };
}

function index(): Identity {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS && cache.seen === userSets.size) return cache.idx;
  const idx = buildIndex();
  cache = { at: now, seen: userSets.size, idx };
  return idx;
}

/** Test/maintenance hook: drop the memoised translation table. */
export function resetIdentityIndex(): void {
  cache = null;
}

/** Normalised account key. Nodes report the canonical account UUID; anything
 *  else passes through untouched (no legacy alias resolution). */
export function canonicalAccount(key: unknown): string {
  const k = String(key ?? "").trim();
  if (!k) return "";
  return index().toCanonical.get(k) ?? k;
}

/** STRICT resolution for accounting ingest.
 *
 *  Returns the canonical account UUID when the raw key is known to the live
 *  user index, and "" when the index is populated but this key is not in it.
 *  When the index is still empty (fresh boot, no user push yet) we cannot
 *  judge, so the raw key passes through.
 *
 *  Why: `canonicalAccount()` falls back to the raw string, so an unresolvable
 *  SSH username was written as its own permanent series key ALONGSIDE the
 *  account's UUID-keyed Xray row — the same physical bytes on two rows, which
 *  is what inflated the per-period usage cards. Accounting callers must drop
 *  what they cannot resolve instead of inventing an alias identity. */
export function resolveAccountStrict(key: unknown): string {
  const k = String(key ?? "").trim();
  if (!k) return "";
  const idx = index();
  const hit = idx.toCanonical.get(k);
  if (hit) return hit;
  if (idx.toCanonical.size === 0) return k;
  return "";
}

/** Human-readable name for a canonical account id, "" when unknown. */
export function displayName(canonical: string): string {
  return index().display.get(canonical) ?? "";
}

function rekeyNumbers(
  src: Record<string, number> | undefined,
): Record<string, number> | undefined {
  if (!src || typeof src !== "object") return src;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(src)) {
    const key = canonicalAccount(k);
    if (!key) continue;
    out[key] = (Number(out[key]) || 0) + (Number(v) || 0);
  }
  return out;
}

function rekeySplits<T extends Record<string, number | undefined>>(
  src: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (!src || typeof src !== "object") return src;
  const out: Record<string, Record<string, number>> = {};
  for (const [k, split] of Object.entries(src)) {
    const key = canonicalAccount(k);
    if (!key || !split || typeof split !== "object") continue;
    const row = out[key] ?? (out[key] = {});
    for (const [proto, amount] of Object.entries(split)) {
      row[proto] = (Number(row[proto]) || 0) + (Number(amount) || 0);
    }
  }
  return out as Record<string, T>;
}

function rekeyLists(
  src: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!src || typeof src !== "object") return src;
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(src)) {
    const key = canonicalAccount(k);
    if (!key || !Array.isArray(list)) continue;
    out[key] = [...new Set([...(out[key] ?? []), ...list.map(String)])];
  }
  return out;
}

function rekeyConns(
  src: Record<string, Record<string, number>> | undefined,
): Record<string, Record<string, number>> | undefined {
  if (!src || typeof src !== "object") return src;
  const out: Record<string, Record<string, number>> = {};
  for (const [k, byIp] of Object.entries(src)) {
    const key = canonicalAccount(k);
    if (!key || !byIp || typeof byIp !== "object") continue;
    const row = out[key] ?? (out[key] = {});
    for (const [ip, n] of Object.entries(byIp)) row[ip] = (Number(row[ip]) || 0) + (Number(n) || 0);
  }
  return out;
}

function fixSession(s: NodeSession): NodeSession {
  const canonical = canonicalAccount(s.accountId || s.user);
  const name = displayName(canonical);
  return {
    ...s,
    accountId: canonical,
    // `user` is the display column on the node detail page. A node that lost
    // its identity map reports the raw Xray email here, which is the UUID —
    // resolve it back to the real username instead of rendering a UUID.
    user: name || String(s.user ?? "").trim() || canonical,
  };
}

/** Translate every per-user key on an incoming beat to the canonical account
 *  UUID, in place. Runs before accrual, presence and session merging. */
export function canonicalizeBeat(body: Beat): void {
  if (Array.isArray(body.onlineUsers)) {
    body.onlineUsers = [...new Set(body.onlineUsers.map((u) => canonicalAccount(u)).filter(Boolean))];
  }
  body.userDelta = rekeyNumbers(body.userDelta);
  body.userDeltaUp = rekeyNumbers(body.userDeltaUp);
  body.userDeltaDown = rekeyNumbers(body.userDeltaDown);
  body.userDeltaByProto = rekeySplits(body.userDeltaByProto);
  body.userTotalsByProto = rekeySplits(body.userTotalsByProto);
  body.userTotalsDirectional = rekeySplits(body.userTotalsDirectional);
  body.userIps = rekeyLists(body.userIps);
  body.userConns = rekeyConns(body.userConns);
  if (Array.isArray(body.sessions)) body.sessions = body.sessions.map(fixSession);
}
