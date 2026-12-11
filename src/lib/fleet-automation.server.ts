// 24/7 policy automation — runs in the panel process, not in an admin's tab.
//
// The admin is now an OBSERVER: they open the panel to see usage and history,
// and to take manual decisions. Everything routine — multi-login penalties,
// quota exhaustion, expiry — is decided AND carried out here on a timer, the
// way an operator-less platform does it. Nothing waits for a browser.
//
// Every action is appended to a durable journal (KV) so the panel can show
// "what the system did while you were away" instead of re-deriving it.

import { kvGet, kvPut } from "@/lib/panel-store.server";
import {
  agentFetch,
  internalAgentCall,
  quotaReport,
  readFleetUsage,
  runIpLimitActions,
  sendTelegram,
  type AgentCall,
} from "@/lib/fleet.server";
import { fleetDailyByAccount, type QuotaAccount, type QuotaRow } from "@/lib/fleet-math";

const KV_KEY = "fleetAutomation.v1";
const MAX_EVENTS = 300;
/** How often the worker evaluates policy, independent of browsers. */
const TICK_MS = Math.max(5_000, Number(process.env.PANEL_AUTOMATION_MS ?? "") || 30_000);
/** Do not re-notify / re-suspend the same account for the same reason sooner. */
const REPEAT_MS = 12 * 60 * 60 * 1000;

export type AutomationKind =
  | "ip-warn"
  | "ip-suspend"
  | "quota-warn"
  | "quota-suspend"
  | "expiry-suspend";

export interface AutomationEvent {
  id: string;
  at: number;
  kind: AutomationKind;
  user: string;
  severity: "info" | "warning" | "critical";
  label: string;
  detail: string;
  /** Telegram DM outcome. */
  notified: "sent" | "skipped" | "failed";
  /** Agent-side account change outcome. */
  applied: "done" | "not-found" | "failed" | "n/a";
}

export interface AutomationJournal {
  lastRunAt: number;
  runningSince?: number;
  lastError?: string;
  events: AutomationEvent[];
  /** `${user}:${kind}` -> epoch ms, for repeat suppression. */
  acted: Record<string, number>;
}

const EMPTY: AutomationJournal = { lastRunAt: 0, events: [], acted: {} };

export function readAutomationJournal(): AutomationJournal {
  const v = kvGet(KV_KEY);
  if (!v || typeof v !== "object") return EMPTY;
  const j = v as Partial<AutomationJournal>;
  return {
    lastRunAt: Number(j.lastRunAt) || 0,
    runningSince: Number(j.runningSince) || undefined,
    lastError: typeof j.lastError === "string" ? j.lastError : undefined,
    events: Array.isArray(j.events) ? (j.events as AutomationEvent[]) : [],
    acted: j.acted && typeof j.acted === "object" ? (j.acted as Record<string, number>) : {},
  };
}

function writeJournal(j: AutomationJournal): void {
  try {
    kvPut(KV_KEY, { ...j, events: j.events.slice(0, MAX_EVENTS) });
  } catch {
    /* memory-only environment */
  }
}

const GIB = 1024 ** 3;
const gib = (n: number) => `${(n / GIB).toFixed(2)} GiB`;

interface AccountRow extends QuotaAccount {
  telegramId?: string | number;
  telegram_id?: string | number;
}
interface BotSettings {
  enabled?: boolean;
  token?: string;
  adminChatId?: string;
  logChatId?: string;
}

function ownerChat(a: AccountRow | undefined): string {
  const raw = a?.telegramId ?? a?.telegram_id;
  return raw === undefined || raw === null ? "" : String(raw);
}

async function suspend(call: AgentCall, id: string): Promise<"done" | "failed"> {
  const ok = await agentFetch<unknown>(call, `/accounts/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "suspended" }),
  });
  return ok === null ? "failed" : "done";
}

/**
 * One full policy pass. Safe to call from the timer or from an admin's
 * "run now" button — the repeat guard keeps both from double-acting.
 */
let activePass: Promise<AutomationEvent[]> | undefined;

export function runAutomationPass(call = internalAgentCall()): Promise<AutomationEvent[]> {
  activePass ??= evaluateAutomationPass(call).catch((error) => {
    const journal = readAutomationJournal();
    journal.runningSince = undefined;
    journal.lastError = error instanceof Error ? error.message : "Fleet check failed";
    writeJournal(journal);
    throw error;
  }).finally(() => { activePass = undefined; });
  return activePass;
}

async function evaluateAutomationPass(call: AgentCall): Promise<AutomationEvent[]> {
  const journal = readAutomationJournal();
  const now = Date.now();
  const fresh: AutomationEvent[] = [];
  journal.runningSince = now;
  journal.lastError = undefined;
  writeJournal(journal);
  const accounts = await agentFetch<AccountRow[]>(call, "/accounts", { signal: AbortSignal.timeout(12_000) });
  if (!Array.isArray(accounts)) throw new Error("The account API could not be reached. Policy checks will retry.");

  // ── 0. node NIC-quota enforcement (backend-owned, no browser) ──────────
  try {
    const { runNodeQuotaPass } = await import("@/lib/node-quota.server");
    await runNodeQuotaPass();
  } catch (err) {
    console.warn("[fleet-automation] node quota pass failed:", err);
  }


  const recently = (user: string, kind: AutomationKind) =>
    now - (journal.acted[`${user}:${kind}`] ?? 0) < REPEAT_MS;
  const mark = (user: string, kind: AutomationKind) => {
    journal.acted[`${user}:${kind}`] = now;
  };

  // ── 1. multi-login penalties (queued by the heartbeat path) ────────────
  for (const a of await runIpLimitActions(call)) {
    fresh.push({
      id: a.id,
      at: a.at,
      kind: a.kind === "suspend" ? "ip-suspend" : "ip-warn",
      user: a.user,
      severity: a.kind === "suspend" ? "critical" : "warning",
      label:
        a.kind === "suspend"
          ? `Suspended — multi-login (${a.strikes}/3)`
          : `Multi-login warning ${a.strikes}/3`,
      detail: `${a.ips.length} devices, limit ${a.limit}: ${a.ips.join(", ")}`,
      notified: a.notified,
      applied: a.suspended,
    });
  }

  // ── 2. quota + expiry enforcement ──────────────────────────────────────
  const byName = new Map(
    (Array.isArray(accounts) ? accounts : []).map((a) => [String(a.username), a]),
  );
  const bot = await agentFetch<BotSettings>(call, "/bot");
  const notify = async (chat: string, text: string): Promise<AutomationEvent["notified"]> => {
    if (!bot?.enabled || !bot.token || !chat) return "skipped";
    return (await sendTelegram(bot.token, chat, text)) ? "sent" : "failed";
  };

  // Node events (service down, disk pressure, …) go to the admin Telegram
  // from here, never from an admin browser.
  try {
    const { forwardNodeEvents } = await import("@/lib/node-events-forward.server");
    await forwardNodeEvents(bot, sendTelegram);
  } catch (err) {
    console.warn("[fleet-automation] node event forward failed:", err);
  }

  const report = await quotaReport(call, accounts);
  for (const row of report.rows as QuotaRow[]) {
    const acct = byName.get(row.user);
    const chat = ownerChat(acct);
    const live = (acct?.status ?? "active") !== "suspended";

    if (row.state === "warning") {
      if (recently(row.user, "quota-warn")) continue;
      mark(row.user, "quota-warn");
      const text =
        `⚠️ <b>${row.user}</b> — ${Math.round(row.ratio * 100)}% of your data used ` +
        `(${gib(row.usedBytes)} of ${gib(row.quotaBytes)}). Top up before it runs out.`;
      fresh.push({
        id: `quota-warn:${row.user}:${now}`,
        at: now,
        kind: "quota-warn",
        user: row.user,
        severity: "warning",
        label: `Quota ${Math.round(row.ratio * 100)}% used`,
        detail: `${gib(row.usedBytes)} of ${gib(row.quotaBytes)}`,
        notified: await notify(chat, text),
        applied: "n/a",
      });
      continue;
    }

    if (!row.enforce) continue;
    const kind: AutomationKind = row.state === "expired" ? "expiry-suspend" : "quota-suspend";
    if (recently(row.user, kind)) continue;
    if (!live) {
      mark(row.user, kind); // already off; don't keep re-checking every tick
      continue;
    }
    mark(row.user, kind);
    const applied = acct ? await suspend(call, acct.id) : "not-found";
    const text =
      row.state === "expired"
        ? `⛔️ <b>${row.user}</b> — your subscription has expired, so the account is paused. Renew to continue.`
        : `⛔️ <b>${row.user}</b> — your data allowance (${gib(row.quotaBytes)}) is used up, so the account is paused. Top up to continue.`;
    fresh.push({
      id: `${kind}:${row.user}:${now}`,
      at: now,
      kind,
      user: row.user,
      severity: "critical",
      label: row.state === "expired" ? "Suspended — subscription expired" : "Suspended — data used up",
      detail:
        row.state === "expired"
          ? "Expiry date passed"
          : `${gib(row.usedBytes)} of ${gib(row.quotaBytes)}`,
      notified: await notify(chat, text),
      applied,
    });
  }

  // ── 3. one authoritative ledger (Bug C) ────────────────────────────────
  // The Python scheduler decides expiry / quota locks from its own local
  // `used_bytes` column, which only counts traffic that box observed. Write
  // the fleet-merged total back so both engines read the SAME number and can
  // no longer reach opposite verdicts for a multi-node account.
  try {
    const usage = readFleetUsage(Array.isArray(accounts) ? (accounts as any[]) : []);
    const byId: Record<string, number> = {};
    for (const a of Array.isArray(accounts) ? accounts : []) {
      const v = usage[String(a.username)];
      if (typeof v === "number" && v > 0) byId[a.id] = Math.round(v);
    }
    if (Object.keys(byId).length) {
      await agentFetch(call, "/accounts/usage-merge", {
        method: "POST",
        body: JSON.stringify({ usedBytes: byId }),
      });
    }

    // Lifetime totals alone leave the customer-facing subscription page blank:
    // its charts, period cards and the Subscription-Userinfo header clients
    // read are all built from the Python per-day table, which only ever saw
    // traffic measured on the panel box. Mirror the node-measured day ledger
    // there too, so /sub shows the same usage the admin panel does.
    const { readUserDaily } = await import("@/lib/heartbeat/usage-hourly.server");
    const days = fleetDailyByAccount(readUserDaily(), Array.isArray(accounts) ? (accounts as any[]) : []);
    if (Object.keys(days).length) {
      await agentFetch(call, "/accounts/usage-daily-merge", {
        method: "POST",
        body: JSON.stringify({ days }),
      });
    }
  } catch (err) {
    console.warn("[fleet-automation] usage merge failed:", err);
  }

  // ── 4. server-initiated node sync (Bug A/B) ────────────────────────────
  // Suspensions decided above (and any change made while no admin tab was
  // open) reach every node from here — the browser is never in the chain.
  try {
    const { pushUsersToAllNodes } = await import("@/lib/node-sync.server");
    await pushUsersToAllNodes(call);
  } catch (err) {
    console.warn("[fleet-automation] node user push failed:", err);
  }

  journal.lastRunAt = Date.now();
  journal.runningSince = undefined;
  journal.lastError = undefined;
  journal.events = [...fresh, ...journal.events].slice(0, MAX_EVENTS);
  // keep the repeat guard from growing forever
  for (const [k, at] of Object.entries(journal.acted)) {
    if (now - at > 2 * REPEAT_MS) delete journal.acted[k];
  }
  writeJournal(journal);
  return fresh;
}

const g = globalThis as unknown as { __fleetAutomationTimer?: ReturnType<typeof setInterval> };

/** Start the browser-independent policy worker. Idempotent across HMR. */
export function startFleetAutomation(): void {
  if (g.__fleetAutomationTimer) return;
  let running = false;
  const tick = async () => {
    if (running) return; // a slow agent must not stack passes
    running = true;
    try {
      await runAutomationPass();
    } catch (err) {
      console.warn("[fleet-automation] pass failed:", err);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), TICK_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
  g.__fleetAutomationTimer = timer;
}
