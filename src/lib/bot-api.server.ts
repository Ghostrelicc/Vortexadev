// Bot-facing self-service API (new system).
//
// The Telegram bot process still runs where it always ran, but it no longer
// reads the old backend's account tables directly: it calls the panel, and the
// panel answers with NEW-SYSTEM records — every account is identified by its
// Account UUID, with the username kept only as the SSH login / admin label.
//
// Auth: the bot is a server-to-server caller, so it authenticates with the
// shared BOT_INTERNAL_TOKEN (`x-internal-token`), the same secret the panel
// already trusts for internal hops. Fails CLOSED when the secret is unset.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Account, Plan } from "@/lib/api";
import { readBeats, readUserTotals } from "@/lib/heartbeat/feed-snapshot.server";
import { upstreamGetOr, upstreamRaw } from "@/lib/panel-upstream.server";
import { internalAuthToken } from "@/lib/panel-security";

function safeEq(a: string, b: string): boolean {
  const x = createHmac("sha256", "bot-api").update(a).digest();
  const y = createHmac("sha256", "bot-api").update(b).digest();
  return timingSafeEqual(x, y);
}

/** Returns a Response when the caller is not the bot, otherwise null. */
export function requireBotToken(request: Request): Response | null {
  const configured = process.env["BOT_INTERNAL_TOKEN"] || "";
  const supplied = request.headers.get("x-internal-token") || "";
  if (!configured) {
    return Response.json(
      { ok: false, error: "bot api disabled: BOT_INTERNAL_TOKEN is not set on the panel" },
      { status: 503 },
    );
  }
  if (!supplied || !safeEq(supplied, configured)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return null;
}

/** The identity of an account on the new system. */
export function accountUuidOf(a: Account): string {
  return String(a.accountUuid || a.uuid || a.id || "").trim();
}

export interface BotAccount {
  /** canonical identity — everything the bot stores must key off this */
  accountUuid: string;
  /** SSH login name / admin-facing label; unique across every protocol */
  username: string;
  protocol: string;
  status: Account["status"];
  expiresAt: string;
  quotaGb: number;
  usedBytes: number;
  ipLimit: number;
  online: number;
  planId: string | null;
  telegramId: string | null;
}

/** Cumulative bytes measured by the nodes for one account UUID. */
export function measuredBytes(uuid: string): number {
  let total = 0;
  for (const perUser of Object.values(readUserTotals())) {
    total += Math.max(0, Number(perUser[uuid] ?? 0));
  }
  return total;
}

/** Live sessions for one account UUID across the fleet. */
export function onlineSessions(uuid: string): number {
  let n = 0;
  for (const beat of Object.values(readBeats())) {
    for (const s of beat.sessions ?? []) {
      if (String((s as { accountId?: string }).accountId ?? "") === uuid) n += 1;
    }
  }
  return n;
}

function toBotAccount(a: Account): BotAccount {
  const uuid = accountUuidOf(a);
  return {
    accountUuid: uuid,
    username: a.username,
    protocol: String(a.protocol),
    status: a.status,
    expiresAt: a.expiresAt,
    quotaGb: Number(a.quotaGb ?? 0),
    usedBytes: Math.max(Number(a.usedBytes ?? 0), measuredBytes(uuid)),
    ipLimit: Number(a.ipLimit ?? 0),
    online: onlineSessions(uuid),
    planId: a.planId ? String(a.planId) : null,
    telegramId: a.telegramId ? String(a.telegramId) : null,
  };
}

/** Every account owned by one Telegram user, keyed by Account UUID. */
export async function botAccountsFor(
  telegramId: string,
  request: Request,
): Promise<BotAccount[]> {
  const tg = telegramId.trim();
  if (!tg) return [];
  const all = await upstreamGetOr<Account[]>("/accounts", request, []);
  return (Array.isArray(all) ? all : [])
    .filter((a) => String(a.telegramId ?? "").trim() === tg)
    .map(toBotAccount)
    .filter((a) => Boolean(a.accountUuid));
}

/** One account, only when it belongs to that Telegram user. */
export async function botAccountOwnedBy(
  telegramId: string,
  accountUuid: string,
  request: Request,
): Promise<BotAccount | null> {
  const want = accountUuid.trim().toLowerCase();
  if (!want) return null;
  const mine = await botAccountsFor(telegramId, request);
  return mine.find((a) => a.accountUuid.toLowerCase() === want) ?? null;
}

/** Plans a user may buy or renew into. */
export async function botPlans(request: Request): Promise<Plan[]> {
  if (requireBotToken(request)) return [];
  try {
    const response = await upstreamRaw("/plans", { headers: { "x-internal-token": internalAuthToken() } });
    const plans = response.status === 200 ? JSON.parse(response.body) as Plan[] : [];
    return (Array.isArray(plans) ? plans : []).filter((plan) => plan.active);
  } catch {
    return [];
  }
}

/**
 * ONE source of truth for usage, applied to anything the bot reads.
 *
 * The upstream account store keeps its own `used_bytes` column, while the
 * nodes report cumulative per-account bytes into the panel's heartbeat ledger.
 * Two numbers for one fact is exactly how the bot and the panel ended up
 * disagreeing, so every payload the bot receives is rewritten here: wherever a
 * record carries a `usedBytes` field together with an account identity, the
 * value becomes the panel-authoritative measurement (never lower than what
 * upstream recorded, so a reset/baseline upstream can still move it up).
 *
 * `online` is normalised the same way from live fleet sessions.
 */
export function overlayAuthoritativeUsage<T>(payload: T): T {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    const row = { ...(value as Record<string, unknown>) };
    for (const [k, v] of Object.entries(row)) row[k] = walk(v);
    const uuid = String(row["accountUuid"] ?? row["uuid"] ?? "").trim();
    if (uuid) {
      if ("usedBytes" in row) {
        row["usedBytes"] = Math.max(Number(row["usedBytes"] ?? 0) || 0, measuredBytes(uuid));
      }
      if ("online" in row) row["online"] = onlineSessions(uuid);
    }
    return row;
  };
  return walk(payload) as T;
}
