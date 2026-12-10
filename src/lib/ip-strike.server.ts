// Fleet-wide multi-login enforcement, per ACCOUNT and per OFFENDING IP.
//
// The IP cap is an ACCOUNT-level rule, not a per-node one: an account assigned
// to two nodes with a 2-device cap may not run 2 devices on each. The panel
// keeps a combined device registry (`fleetIps` in the heartbeat route), so this
// module turns that registry into a policy driven ENTIRELY by the admin's
// Settings -> IP Limit Enforcement Policy (see ip-strike-policy.server.ts).
//
// Two invariants this module must never break again:
//
//  1. A strike targets ONLY the offending IPs of ONE account. The most
//     recently seen devices (up to the cap) keep working, and a NEW address
//     connecting to the same account is never banned and never inherits the
//     strike. Nothing here is keyed by IP alone, so an IP strike on account A
//     can never affect account B - even when both sit behind the same NAT.
//  2. The account itself is only restricted when "IP Strike Account Ban" is
//     ON. With it OFF we never suspend, never freeze and never reset usage -
//     the only penalty is the timed ban on the offending address.
//
// While a cooldown is running further over-limit device sets are still banned
// immediately - they just do not add a new strike, so a user hammering
// reconnect cannot burn through the whole ladder in ten seconds.

import { DEFAULT_IP_STRIKE_POLICY, type IpStrikePolicy } from "@/lib/ip-strike-policy.server";
import { kvGet, kvPut } from "@/lib/panel-store.server";

const KV_KEY = "ipStrikes.v1";

export const COOLDOWN_1_MS = 60 * 60 * 1000; // legacy default (1 hour)
export const COOLDOWN_2_MS = 3 * 60 * 60 * 1000; // legacy default (3 hours)
/** Clean behaviour for this long forgives the account's strike history. */
export const FORGIVE_MS = 24 * 60 * 60 * 1000;
/** "Kill only" mode records no real ban — the entry just has to survive long
 *  enough for the nodes to pick it up on the next beat. */
export const KILL_ONLY_TTL_MS = 30_000;


export interface StrikeRow {
  user: string;
  strikes: number;
  /** epoch ms of the last recorded violation */
  lastAt: number;
  /** no new strike is counted before this instant */
  cooldownUntil: number;
  /** account-level restriction (only ever set when accountBan is ON) */
  suspended: boolean;
  suspendedAt?: number;
  /** when the account-level restriction lifts by itself (0 = admin-only) */
  accountBanUntil?: number;
  /** the offending devices of the last violation */
  lastIps: string[];
  /** offending ip -> epoch ms when THIS account's ban on it expires */
  bannedIps: Record<string, number>;
  telegramId?: string;
  limit?: number;
}

export interface PendingIpAction {
  id: string;
  user: string;
  kind: "warn" | "suspend" | "reactivate";
  strikes: number;
  limit: number;
  ips: string[];
  telegramId: string;
  at: number;
  /** minutes of cooldown that follows this warning (0 for a suspension) */
  cooldownMins: number;
  /** warnings allowed before the account restriction, for the message text */
  maxStrikes?: number;
}

export interface IpAppeal {
  id: string;
  user: string;
  telegramId?: string;
  at: number;
  message?: string;
  status: "open" | "resolved";
  adminReply?: string;
  decidedAt?: number;
  decision?: "reactivated" | "deleted" | "rejected";
}

interface StrikeState {
  rows: Record<string, StrikeRow>;
  pending: PendingIpAction[];
  appeals: IpAppeal[];
}

const g = globalThis as unknown as {
  __ipStrikes?: StrikeState;
  __ipStrikesDirtyAt?: number;
};

function normaliseRow(raw: Partial<StrikeRow> & { user: string }): StrikeRow {
  return {
    user: raw.user,
    strikes: Number(raw.strikes) || 0,
    lastAt: Number(raw.lastAt) || 0,
    cooldownUntil: Number(raw.cooldownUntil) || 0,
    suspended: Boolean(raw.suspended),
    suspendedAt: raw.suspendedAt,
    accountBanUntil: Number(raw.accountBanUntil) || 0,
    lastIps: Array.isArray(raw.lastIps) ? raw.lastIps : [],
    bannedIps: raw.bannedIps && typeof raw.bannedIps === "object" ? { ...raw.bannedIps } : {},
    telegramId: raw.telegramId,
    limit: raw.limit,
  };
}

function load(): StrikeState {
  if (g.__ipStrikes) return g.__ipStrikes;
  let restored: StrikeState | null = null;
  try {
    const raw = kvGet(KV_KEY) as StrikeState | undefined;
    if (raw && typeof raw === "object" && raw.rows) {
      const rows: Record<string, StrikeRow> = {};
      for (const [user, row] of Object.entries(raw.rows)) {
        rows[user] = normaliseRow({ ...(row as StrikeRow), user });
      }
      restored = {
        rows,
        pending: Array.isArray(raw.pending) ? raw.pending : [],
        appeals: Array.isArray(raw.appeals) ? raw.appeals : [],
      };
    }
  } catch {
    /* no durable driver here - start clean */
  }
  g.__ipStrikes = restored ?? { rows: {}, pending: [], appeals: [] };
  return g.__ipStrikes;
}

/** Persist at most every few seconds: violations are bursty by nature. */
function save(force = false) {
  const now = Date.now();
  if (!force && now - (g.__ipStrikesDirtyAt ?? 0) < 5_000) return;
  g.__ipStrikesDirtyAt = now;
  try {
    kvPut(KV_KEY, load());
  } catch {
    /* durability is best-effort; in-memory state stays authoritative */
  }
}

export interface IpCap {
  limit: number;
  telegramId?: string;
}

export interface EvaluateInput {
  /** username -> { ip -> { at, nodes } }, the combined fleet device registry */
  fleetIps: Map<string, Record<string, { at: number; nodes: Record<string, number> }>>;
  /** username -> cap + Telegram owner */
  caps: Record<string, IpCap>;
  /** devices older than this are not "connected right now" */
  windowMs: number;
  /** admin-configured enforcement policy */
  policy?: IpStrikePolicy;
  now?: number;
}

export interface Violation {
  user: string;
  /** ONLY the offending devices of this account - never the legitimate ones */
  ips: string[];
  /** offending IPs of this violation grouped per node, so each node kills its own */
  byNode: Record<string, string[]>;
  strikes: number;
  newStrike: boolean;
  /** account-level restriction (accountBan ON only) */
  suspended: boolean;
  /** latest expiry among this account's IP bans */
  bannedUntil: number;
}

/** Queue "put this account back to active" work for the fleet worker.
 *  Scoped to one account; nothing else is touched. */
function queueReactivate(state: StrikeState, row: StrikeRow, now: number) {
  state.pending.push({
    id: `react:${row.user}:${now}`,
    user: row.user,
    kind: "reactivate",
    strikes: row.strikes,
    limit: row.limit ?? 0,
    ips: [],
    telegramId: String(row.telegramId ?? ""),
    at: now,
    cooldownMins: 0,
  });
}

/** Drop bans that have served their time. Returns true when something changed. */
function pruneBans(row: StrikeRow, now: number, state?: StrikeState): boolean {
  let changed = false;
  for (const [ip, until] of Object.entries(row.bannedIps)) {
    if (now >= until) {
      delete row.bannedIps[ip];
      changed = true;
    }
  }
  if (row.suspended && row.accountBanUntil && now >= row.accountBanUntil) {
    row.suspended = false;
    row.accountBanUntil = 0;
    // The restriction served its time: hand the account back to active.
    if (state) queueReactivate(state, row, now);
    changed = true;
  }
  return changed;
}

/**
 * Decide, for the whole fleet, which DEVICES are over their account's combined
 * cap right now. Records strikes / queues Telegram work as a side effect and
 * returns, per account, only the addresses that must be dropped.
 */
export function evaluateIpViolations(input: EvaluateInput): Violation[] {
  const state = load();
  const now = input.now ?? Date.now();
  const policy = input.policy ?? DEFAULT_IP_STRIKE_POLICY;
  const out: Violation[] = [];
  let changed = false;

  // Every account with a strike row is considered, even when it currently has
  // no live devices: its offending IP must stay banned until the cooldown ends.
  const users = new Set([...Object.keys(input.caps), ...Object.keys(state.rows)]);

  for (const user of users) {
    const cap = input.caps[user];
    const row = state.rows[user];
    if (row && pruneBans(row, now, state)) changed = true;

    // Account Ban OFF must never leave an account-level restriction standing.
    if (row && !policy.accountBan && row.suspended) {
      row.suspended = false;
      row.accountBanUntil = 0;
      queueReactivate(state, row, now);
      changed = true;
    }

    const table = input.fleetIps.get(user) ?? {};
    const live = Object.entries(table).filter(([, r]) => now - r.at <= input.windowMs);
    // Which end of the queue is the offender depends on the mode.
    //  reject_new : the line is full — the devices already on it stay, the
    //               newcomer is the one refused (oldest first, keep the head).
    //  everything else: the newest device is the legitimate one and the stale
    //               devices are dropped (newest first, keep the head).
    live.sort((a, b) =>
      policy.action === "reject_new" ? a[1].at - b[1].at : b[1].at - a[1].at,
    );
    const limit = Math.max(0, Number(cap?.limit ?? 0) || 0);

    // Surplus = everything past the cap. An account within its cap has no
    // surplus even while an older strike is cooling.
    const surplus = limit > 0 && live.length > limit ? live.slice(limit) : [];

    if (!surplus.length) {
      const banned = row ? Object.keys(row.bannedIps) : [];
      if (!banned.length) {
        // Behaving accounts eventually get a clean slate back.
        if (row && !row.suspended && row.strikes > 0 && now - row.lastAt > FORGIVE_MS) {
          delete state.rows[user];
          changed = true;
        }
        continue;
      }
      // No new offence, but the earlier offending IPs stay banned.
      out.push({
        user,
        ips: banned,
        byNode: nodesFor(table, banned, now, input.windowMs),
        strikes: row?.strikes ?? 0,
        newStrike: false,
        suspended: Boolean(row?.suspended),
        bannedUntil: Math.max(0, ...Object.values(row?.bannedIps ?? {})),
      });
      continue;
    }

    const offending = surplus.map(([ip]) => ip);
    const telegramId = String(cap?.telegramId ?? row?.telegramId ?? "").trim();
    const current: StrikeRow = row ?? normaliseRow({ user });
    current.telegramId = telegramId || current.telegramId;
    current.limit = limit;
    current.lastIps = offending;
    current.lastAt = now;

    // Ban (or extend the ban on) exactly the offending addresses. In "kill"
    // mode no address is banned at all: the entry only lives long enough for
    // the nodes to drop the surplus sessions on this beat.
    const banUntil =
      policy.banMinutes > 0 ? now + policy.banMinutes * 60_000 : now + KILL_ONLY_TTL_MS;
    for (const ip of offending) {
      current.bannedIps[ip] = Math.max(current.bannedIps[ip] ?? 0, banUntil);
    }


    let newStrike = false;
    if (now >= current.cooldownUntil && !current.suspended) {
      current.strikes += 1;
      newStrike = true;
      const graceMs = policy.graceMins * 60_000;
      current.cooldownUntil = now + graceMs;

      const restrict = policy.accountBan && current.strikes > policy.maxWarnings;
      if (restrict) {
        current.suspended = true;
        current.suspendedAt = now;
        // The restriction lifts with the cooldown, or when an admin clears it.
        current.accountBanUntil = now + graceMs;
        // Queued even without a Telegram owner: the account restriction is a
        // policy decision, not a notification side effect.
        state.pending.push({
          id: `susp:${user}:${now}`,
          user,
          kind: "suspend",
          strikes: current.strikes,
          limit,
          ips: offending,
          telegramId,
          at: now,
          cooldownMins: policy.graceMins,
          maxStrikes: policy.maxWarnings,
        });
      } else if (telegramId) {

        state.pending.push({
          id: `warn:${user}:${now}`,
          user,
          kind: "warn",
          strikes: current.strikes,
          limit,
          ips: offending,
          telegramId,
          at: now,
          cooldownMins: policy.graceMins,
          maxStrikes: policy.accountBan ? policy.maxWarnings : 0,
        });
      }
    }

    state.rows[user] = current;
    changed = true;
    if (state.pending.length > 200) state.pending.splice(0, state.pending.length - 200);

    const bannedNow = Object.keys(current.bannedIps);
    out.push({
      user,
      ips: bannedNow,
      byNode: nodesFor(table, bannedNow, now, input.windowMs),
      strikes: current.strikes,
      newStrike,
      suspended: current.suspended,
      bannedUntil: Math.max(0, ...Object.values(current.bannedIps)),
    });
  }

  if (changed) save();
  return out;
}

/** node -> the listed IPs that node currently serves. */
function nodesFor(
  table: Record<string, { at: number; nodes: Record<string, number> }>,
  ips: string[],
  now: number,
  windowMs: number,
): Record<string, string[]> {
  const byNode: Record<string, string[]> = {};
  for (const ip of ips) {
    const row = table[ip];
    if (!row) continue;
    for (const [nodeId, seen] of Object.entries(row.nodes ?? {})) {
      if (now - seen > windowMs) continue;
      (byNode[nodeId] ??= []).push(ip);
    }
  }
  return byNode;
}

/** Devices one node must drop, from an already-computed violation list. */
export function bansForNode(violations: Violation[], nodeId: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const v of violations) {
    const ips = v.byNode[nodeId];
    if (ips && ips.length) out[v.user] = ips;
  }
  return out;
}

/** One account's live strike, for the admin action and the account badge. */
export function readIpStrike(user: string): StrikeRow | null {
  const state = load();
  const row = state.rows[user];
  if (!row) return null;
  if (pruneBans(row, Date.now())) save(true);
  if (!row.strikes && !Object.keys(row.bannedIps).length && !row.suspended) return null;
  return row;
}

/** Lift ONE offending IP ban for ONE account. Nothing else is touched. */
export function unbanIpForUser(user: string, ip: string): boolean {
  const state = load();
  const row = state.rows[user];
  if (!row || row.bannedIps[ip] === undefined) return false;
  delete row.bannedIps[ip];
  row.lastIps = row.lastIps.filter((v) => v !== ip);
  save(true);
  return true;
}

/** Clear the account-level restriction only (keeps the IP bans running). */
export function clearAccountBan(user: string): boolean {
  const state = load();
  const row = state.rows[user];
  if (!row?.suspended) return false;
  row.suspended = false;
  row.accountBanUntil = 0;
  queueReactivate(state, row, Date.now());
  save(true);
  return true;
}

export function readIpStrikes(): StrikeRow[] {
  return Object.values(load().rows).sort((a, b) => b.lastAt - a.lastAt);
}

export function readIpAppeals(): IpAppeal[] {
  return load().appeals.slice().sort((a, b) => b.at - a.at);
}

/** Hand the queued Telegram/suspend work to the caller exactly once. */
export function takePendingIpActions(): PendingIpAction[] {
  const state = load();
  if (!state.pending.length) return [];
  const items = state.pending.slice(0, 25);
  state.pending = state.pending.slice(items.length);
  save(true);
  return items;
}

/** A suspended user asks for a review. */
export function fileIpAppeal(user: string, message?: string): IpAppeal | null {
  const state = load();
  const row = state.rows[user];
  if (!row?.suspended) return null;
  const open = state.appeals.find((a) => a.user === user && a.status === "open");
  if (open) {
    if (message) open.message = message.slice(0, 500);
    save(true);
    return open;
  }
  const appeal: IpAppeal = {
    id: `appeal:${user}:${Date.now()}`,
    user,
    telegramId: row.telegramId,
    at: Date.now(),
    message: message?.slice(0, 500),
    status: "open",
  };
  state.appeals.unshift(appeal);
  if (state.appeals.length > 300) state.appeals.length = 300;
  save(true);
  return appeal;
}

/** Admin verdict. `reactivated` clears the strike history entirely. */
export function decideIpAppeal(
  user: string,
  decision: "reactivated" | "deleted" | "rejected",
  adminReply?: string,
): IpAppeal | null {
  const state = load();
  const appeal =
    state.appeals.find((a) => a.user === user && a.status === "open") ??
    state.appeals.find((a) => a.user === user) ??
    null;
  if (appeal) {
    appeal.status = "resolved";
    appeal.decision = decision;
    appeal.decidedAt = Date.now();
    if (adminReply) appeal.adminReply = adminReply.slice(0, 500);
  }
  if (decision === "reactivated" || decision === "deleted") delete state.rows[user];
  save(true);
  return appeal;
}

/** Drop all enforcement history for an account (account deleted / reset). */
export function clearIpStrikes(user: string, reactivate = false): void {
  const state = load();
  const row = state.rows[user];
  delete state.rows[user];
  state.pending = state.pending.filter((p) => p.user !== user);
  // Admin clear: the account restriction that came with the strike is lifted
  // too, so queue the reactivation for this account only.
  if (reactivate && row?.suspended) queueReactivate(state, row, Date.now());
  // Appeals are part of the same enforcement history: a brand-new account
  // reusing the username must not inherit an old suspension review.
  state.appeals = state.appeals.filter((a) => a.user !== user);
  save(true);
}

/** Admin: lift EVERY IP ban of every account, keeping strike counters.
 *  Returns how many address bans were removed. */
export function unbanAllIps(): number {
  const state = load();
  let removed = 0;
  for (const row of Object.values(state.rows)) {
    removed += Object.keys(row.bannedIps).length;
    row.bannedIps = {};
    row.lastIps = [];
  }
  if (removed) save(true);
  return removed;
}

/** Admin: wipe the whole IP-strike state — bans, cooldowns, warnings and
 *  account restrictions. Every restricted account is queued for reactivation. */
export function clearAllIpStrikes(): number {
  const state = load();
  const users = Object.keys(state.rows);
  const now = Date.now();
  for (const row of Object.values(state.rows)) {
    if (row.suspended) queueReactivate(state, row, now);
  }
  state.rows = {};
  state.appeals = [];
  save(true);
  return users.length;
}
