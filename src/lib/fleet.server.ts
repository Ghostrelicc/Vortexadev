// Server-side fleet / usage / policy engine.
//
// Historically the panel computed delivery capacity, per-account quota state
// and the multi-login penalties inside the ADMIN'S BROWSER, over stores that
// lived in localStorage and were mirrored to the KV endpoint after the fact.
// That meant the numbers only existed while a tab was open, differed between
// admins mid-sync, and no enforcement happened overnight.
//
// This module re-homes that work on the panel server: it reads the durable
// state (KV blobs + the live heartbeat maps), runs the pure math from
// `fleet-math.ts`, and — for IP-limit penalties — carries the actions out
// itself against the agent API. The browser now only renders the result.

import {
  computeFleetCapacity,
  computeQuotaReport,
  fleetUsageByUser,
  ipActionText,
  normaliseCapacitySettings,
  type CapacityBench,
  type CapacityNode,
  type CapacitySettings,
  type FleetCapacity,
  type QuotaAccount,
  type QuotaReport,
} from "@/lib/fleet-math";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { takePendingIpActions, type PendingIpAction } from "@/lib/ip-strike.server";
import { internalAuthToken } from "@/lib/panel-security";
import { serverBenchTable } from "@/lib/node-registry-sync.server";


const NODES_KEY = "panel:kv:nodes.v1";
const MIRROR_KEY = "panelMirror.v1";
const BENCH_MIRROR_KEY = "grvpn.node.bench.v1";
const CAPACITY_MIRROR_KEY = "grvpn.capacity.plan.v1";

// ── durable state readers ────────────────────────────────────────────────

function readMirror(): Record<string, string> {
  const v = kvGet(MIRROR_KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
}

function readMirrorJson<T>(key: string): T | null {
  const raw = readMirror()[key];
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeMirrorJson(key: string, value: unknown): void {
  const next = { ...readMirror(), [key]: JSON.stringify(value) };
  kvPut(MIRROR_KEY, next);
}

/** The fleet registry, as mirrored by the browser node store. */
export function readNodeRows(): CapacityNode[] {
  const v = kvGet(NODES_KEY);
  if (!Array.isArray(v)) return [];
  return (v as CapacityNode[]).filter((r) => r && typeof r.id === "string");
}

/** Per-node benchmark results (`grvpn.node.bench.v1` in the panel mirror). */
export function readBenchTable(): Record<string, CapacityBench | undefined> {
  // The server's harvested table (node self-benchmarks from heartbeats) wins;
  // the legacy mirror copy is only a fallback before the first harvest.
  const raw = (serverBenchTable() as Record<string, { bench?: CapacityBench }> | undefined)
    ?? readMirrorJson<Record<string, { bench?: CapacityBench }>>(BENCH_MIRROR_KEY) ?? {};
  const out: Record<string, CapacityBench | undefined> = {};
  for (const [nodeId, row] of Object.entries(raw)) out[nodeId] = row?.bench;
  return out;
}

export function readCapacitySettings(): CapacitySettings {
  return normaliseCapacitySettings(readMirrorJson<Partial<CapacitySettings>>(CAPACITY_MIRROR_KEY));
}

export function writeCapacitySettings(v: Partial<CapacitySettings>): CapacitySettings {
  const next = normaliseCapacitySettings(v);
  writeMirrorJson(CAPACITY_MIRROR_KEY, next);
  return next;
}

// ── live heartbeat state ─────────────────────────────────────────────────
//
// The heartbeat route owns the in-memory ledgers. It registers a getter here
// (instead of this module importing the route) so there is no import cycle
// and the maps stay in exactly one place.

export interface FleetUsageSource {
  /** nodeId -> username -> cumulative bytes */
  userTotals: Record<string, Record<string, number>>;
}

const g = globalThis as unknown as { __fleetUsageSource?: () => FleetUsageSource };

export function registerFleetUsageSource(fn: () => FleetUsageSource): void {
  g.__fleetUsageSource = fn;
}

export function readFleetUsage(
  accounts?: Array<{ id?: string | number; username?: string; loginUsername?: string }> | null,
): Record<string, number> {
  try {
    return fleetUsageByUser(g.__fleetUsageSource?.().userTotals ?? {}, accounts ?? null);
  } catch {
    return {};
  }
}

// ── agent API proxy (admin session forwarded from the caller) ────────────
//
// The Python agent authenticates with the admin's session cookie. Server code
// therefore replays the caller's cookie against the same origin instead of
// holding credentials of its own.

export interface AgentCall {
  origin: string;
  cookie: string;
  /** Server-to-server credential, used by the browser-independent worker. */
  internalToken?: string;
  /** Path prefix in front of the agent route. The FastAPI agent serves its
   *  routes at the ROOT (`/accounts`), while the browser reaches the same API
   *  through nginx under `/api/`. Default keeps the nginx shape. */
  apiPrefix?: string;
}

/**
 * Direct loopback base for the FastAPI agent, written by the installer as
 * `AGENT_URL=http://127.0.0.1:<PANEL_PORT>`.
 *
 * This is the ONLY correct target for server-side agent reads. nginx routes
 * `/api/` to the TanStack web server, which has no `/accounts` route — so the
 * old "call our own origin + /api" shape answered 404 for every server-owned
 * read, the account list came back empty, and every node push produced
 * `synced x0/s0/z0` (xray left with no clients → VLESS handshakes die with
 * `close 1000`). The admin's browser never hit this because api.ts talks to
 * the agent through its own authenticated path.
 */
function agentApiBase(): string {
  return (process.env['AGENT_URL'] || "").replace(/\/+$/, "");
}

export function agentCallFrom(request: Request): AgentCall {
  const base = agentApiBase();
  const cookie = request.headers.get("cookie") ?? "";
  if (base) return { origin: base, cookie, apiPrefix: "" };
  return { origin: new URL(request.url).origin, cookie };
}

/**
 * Credentials for the 24/7 automation worker. It has no admin tab to borrow a
 * cookie from, so it authenticates with BOT_INTERNAL_TOKEN directly against
 * the FastAPI agent on loopback (AGENT_URL), falling back to the panel origin
 * only when the installer env is missing.
 */
export function internalAgentCall(): AgentCall {
  const base = agentApiBase();
  const token = internalAuthToken();
  if (base) return { origin: base, cookie: "", internalToken: token, apiPrefix: "" };
  const port = process.env.PORT || process.env.PANEL_PORT || "8080";
  const origin = process.env.PANEL_ORIGIN || `http://127.0.0.1:${port}`;
  return { origin, cookie: "", internalToken: token };
}

export async function agentFetch<T>(
  call: AgentCall,
  path: string,
  init?: RequestInit,
): Promise<T | null> {
  const prefix = call.apiPrefix ?? "/api";
  try {
    const res = await fetch(`${call.origin}${prefix}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers as Record<string, string> | undefined),
        ...(call.cookie ? { cookie: call.cookie } : {}),
        ...(call.internalToken ? { "x-internal-token": call.internalToken } : {}),
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : (null as T | null);
  } catch {
    return null;
  }
}

// ── read coalescing ──────────────────────────────────────────────────────
// (agentRead lives in ./agent-read.server.ts so partial test mocks of this
//  module cannot strip it.)



// ── capacity ─────────────────────────────────────────────────────────────

export function fleetCapacity(settings?: Partial<CapacitySettings>): FleetCapacity {
  return computeFleetCapacity(readNodeRows(), readBenchTable(), settings ?? readCapacitySettings());
}

// ── quota ────────────────────────────────────────────────────────────────

export async function quotaReport(call: AgentCall, snapshot?: QuotaAccount[]): Promise<QuotaReport> {
  const accounts = snapshot ?? (await agentFetch<QuotaAccount[]>(call, "/accounts")) ?? [];
  const rows = Array.isArray(accounts) ? accounts : [];
  // Alias-aware: usage folded per logical account, never per raw ledger key.
  return computeQuotaReport(rows, readFleetUsage(rows));
}

// ── IP-limit actions ─────────────────────────────────────────────────────

export interface IpActionResult extends PendingIpAction {
  /** Telegram DM outcome: sent, skipped (bot off / no owner), or failed. */
  notified: "sent" | "skipped" | "failed";
  /** Suspension outcome for `kind: "suspend"`. */
  suspended: "done" | "not-found" | "failed" | "n/a";
  text: string;
}

interface BotSettings {
  enabled?: boolean;
  token?: string;
}
interface AccountRow {
  id: string;
  username: string;
}

export async function sendTelegram(token: string, chatId: string, text: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Drain the queued multi-login penalties and CARRY THEM OUT server-side:
 * suspend the account through the agent API and DM the owner. Returns what
 * happened so the browser can mirror it into the alert feed.
 */
export async function runIpLimitActions(call: AgentCall): Promise<IpActionResult[]> {
  const pending = takePendingIpActions();
  if (!pending.length) return [];

  const bot = await agentFetch<BotSettings>(call, "/bot");
  const accounts = (await agentFetch<AccountRow[]>(call, "/accounts")) ?? [];
  const byName = new Map(
    (Array.isArray(accounts) ? accounts : []).map((a) => [String(a.username), a]),
  );

  const out: IpActionResult[] = [];
  for (const p of pending) {
    const text = ipActionText(p);
    let suspended: IpActionResult["suspended"] = "n/a";
    if (p.kind === "suspend" || p.kind === "reactivate") {
      const acct = byName.get(p.user);
      if (!acct) suspended = "not-found";
      else {
        const ok = await agentFetch<unknown>(call, `/accounts/${acct.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: p.kind === "suspend" ? "suspended" : "active" }),
        });
        suspended = ok === null ? "failed" : "done";
      }
    }


    let notified: IpActionResult["notified"] = "skipped";
    if (bot?.enabled && bot.token && p.telegramId) {
      notified = (await sendTelegram(bot.token, p.telegramId, text)) ? "sent" : "failed";
    }

    out.push({ ...p, text, notified, suspended });
  }
  return out;
}
