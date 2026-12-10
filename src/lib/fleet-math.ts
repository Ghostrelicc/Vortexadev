// Pure fleet / usage / policy math.
//
// This module is the single implementation of the numbers the panel used to
// compute inside browser-only stores (localStorage + a KV mirror): delivery
// capacity, per-user quota state, and the multi-login (IP limit) messaging.
// It has NO browser and NO server dependencies — `fleet.server.ts` runs it
// against the durable panel state so every admin, and the 24/7 worker, see
// the exact same figures, and the client can still run it locally as a
// fallback when the server call fails.

// ── delivery capacity ────────────────────────────────────────────────────

export interface DeliveryPlan {
  usableMbps: number;
  perUserMbps: number;
  oversubscription: number;
  /** Users that can pull their full allowance simultaneously. */
  fullRateUsers: number;
  /** Sellable subscriber count once contention is applied. */
  sellableUsers: number;
  /** Advertised aggregate bandwidth those subscribers represent. */
  advertisedMbps: number;
  /** Bandwidth sold per Mbps of real line — the efficiency multiplier. */
  efficiency: number;
  /** Sustained TiB/month at the given duty cycle. */
  monthlyTiB: number;
  /** How safe this plan is given the contention you picked. */
  risk: "safe" | "balanced" | "aggressive" | "overbooked";
}

export function planDelivery(
  usableMbps: number,
  perUserMbps = 3,
  oversubscription = 20,
  dutyCycle = 0.25,
): DeliveryPlan {
  const per = Math.max(0.1, perUserMbps);
  const over = Math.max(1, oversubscription);
  const fullRateUsers = Math.floor(usableMbps / per);
  const sellableUsers = Math.floor(fullRateUsers * over);
  const advertisedMbps = Math.round(sellableUsers * per);
  const monthlyBits = usableMbps * 1_000_000 * dutyCycle * 60 * 60 * 24 * 30;
  const monthlyTiB = Math.round((monthlyBits / 8 / 1024 ** 4) * 10) / 10;
  const risk: DeliveryPlan["risk"] =
    over <= 10 ? "safe" : over <= 25 ? "balanced" : over <= 50 ? "aggressive" : "overbooked";
  return {
    usableMbps,
    perUserMbps: per,
    oversubscription: over,
    fullRateUsers,
    sellableUsers,
    advertisedMbps,
    efficiency: usableMbps ? Math.round((advertisedMbps / usableMbps) * 10) / 10 : 0,
    monthlyTiB,
    risk,
  };
}

export type CapacityLiveStatus =
  | "online"
  | "offline"
  | "disabled"
  | "maintenance"
  | "pending"
  | "installing";

/** Minimal node shape the capacity math needs. Kept structural so both the
 *  browser store (NodeRow) and the server's KV rows satisfy it. */
export interface CapacityNode {
  id: string;
  tag?: string;
  status: "enabled" | "maintenance" | "disabled";
  lastSeenAt?: number | null;
  installedAt?: number | null;
  createdAt?: number | null;
  isMaster?: boolean;
  downServices?: string[];
}

/** Live status of a node, derived only from its stored row. Shared by the
 *  browser store and the server so both agree on what "counted" means. */
export function liveStatusOf(row: CapacityNode, now = Date.now()): CapacityLiveStatus {
  if (row.status === "disabled") return "disabled";
  if (row.status === "maintenance") return row.lastSeenAt ? "maintenance" : "pending";
  if (row.isMaster) return (row.downServices?.length ?? 0) > 0 ? "offline" : "online";
  if (!row.lastSeenAt) return "pending";
  if (now - row.lastSeenAt > 150_000) return "offline";
  if (row.installedAt === null && now - (row.createdAt ?? row.lastSeenAt) < 600_000)
    return "installing";
  if ((row.downServices?.length ?? 0) > 0) return "offline";
  return "online";
}

export interface CapacityBench {
  ok?: boolean;
  downMbps?: number;
  upMbps?: number;
  measuredAt?: number;
  capacity?: { usableMbps?: number; monthlyTiB?: number };
}

export interface CapacityContribution {
  nodeId: string;
  label: string;
  counted: boolean;
  /** Why this node is not counted, when it isn't. */
  reason?: "unmeasured" | "disabled" | "maintenance" | "failed";
  usableMbps: number;
  downMbps: number;
  upMbps: number;
  monthlyTiB: number;
  sellableUsers: number;
  measuredAt: number;
}

export interface FleetCapacity {
  totalNodes: number;
  countedNodes: number;
  unmeasured: number;
  /** Sum of every counted node's measured usable line rate. */
  usableMbps: number;
  downMbps: number;
  upMbps: number;
  monthlyTiB: number;
  fullRateUsers: number;
  sellableUsers: number;
  advertisedMbps: number;
  perUserMbps: number;
  oversubscription: number;
  plan: DeliveryPlan;
  contributions: CapacityContribution[];
}

export interface CapacitySettings {
  perUserMbps: number;
  oversubscription: number;
}

export const DEFAULT_CAPACITY_SETTINGS: CapacitySettings = { perUserMbps: 3, oversubscription: 20 };

export function normaliseCapacitySettings(
  v: Partial<CapacitySettings> | null | undefined,
): CapacitySettings {
  return {
    perUserMbps:
      Number(v?.perUserMbps) > 0 ? Number(v!.perUserMbps) : DEFAULT_CAPACITY_SETTINGS.perUserMbps,
    oversubscription:
      Number(v?.oversubscription) >= 1
        ? Number(v!.oversubscription)
        : DEFAULT_CAPACITY_SETTINGS.oversubscription,
  };
}

/** Aggregate the measured capacity of a fleet. `bench` is keyed by node id. */
export function computeFleetCapacity(
  rows: CapacityNode[],
  bench: Record<string, CapacityBench | undefined>,
  settings?: Partial<CapacitySettings>,
  now = Date.now(),
): FleetCapacity {
  const s = normaliseCapacitySettings(settings);
  const contributions: CapacityContribution[] = [];
  let usable = 0,
    down = 0,
    up = 0,
    tib = 0;

  for (const row of rows) {
    const b = bench[row.id];
    const live = liveStatusOf(row, now);
    const measured = b?.ok
      ? b.capacity?.usableMbps || Math.min(b.downMbps || 0, b.upMbps || b.downMbps || 0)
      : 0;
    const reason: CapacityContribution["reason"] | undefined =
      row.status === "disabled"
        ? "disabled"
        : live === "maintenance"
          ? "maintenance"
          : !b
            ? "unmeasured"
            : !b.ok
              ? "failed"
              : !measured
                ? "unmeasured"
                : undefined;
    const counted = !reason;
    const perNodeTiB =
      b?.capacity?.monthlyTiB ??
      Math.round(((measured * 1_000_000 * 0.25 * 60 * 60 * 24 * 30) / 8 / 1024 ** 4) * 10) / 10;

    if (counted) {
      usable += measured;
      down += b?.downMbps ?? 0;
      up += b?.upMbps ?? 0;
      tib += perNodeTiB;
    }
    contributions.push({
      nodeId: row.id,
      label: row.tag || row.id,
      counted,
      reason,
      usableMbps: measured,
      downMbps: b?.downMbps ?? 0,
      upMbps: b?.upMbps ?? 0,
      monthlyTiB: counted ? perNodeTiB : 0,
      sellableUsers: counted
        ? planDelivery(measured, s.perUserMbps, s.oversubscription).sellableUsers
        : 0,
      measuredAt: b?.measuredAt ?? 0,
    });
  }

  const plan = planDelivery(usable, s.perUserMbps, s.oversubscription);
  return {
    totalNodes: rows.length,
    countedNodes: contributions.filter((c) => c.counted).length,
    unmeasured: contributions.filter((c) => !c.counted).length,
    usableMbps: usable,
    downMbps: down,
    upMbps: up,
    monthlyTiB: Math.round(tib * 10) / 10,
    fullRateUsers: plan.fullRateUsers,
    sellableUsers: plan.sellableUsers,
    advertisedMbps: plan.advertisedMbps,
    perUserMbps: s.perUserMbps,
    oversubscription: s.oversubscription,
    plan,
    contributions: contributions.sort((a, b) => b.usableMbps - a.usableMbps),
  };
}

// ── per-account quota ────────────────────────────────────────────────────

export interface QuotaAccount {
  id: string;
  username: string;
  quotaGb: number;
  usedBytes?: number;
  expiresAt?: string;
  status?: string;
}

export type QuotaState = "ok" | "warning" | "exhausted" | "expired";

export interface QuotaRow {
  id: string;
  user: string;
  /** Fleet-measured bytes (every node), falling back to the panel figure. */
  usedBytes: number;
  quotaBytes: number;
  /** 0..>1 — how much of the allowance is spent (0 when unlimited). */
  ratio: number;
  state: QuotaState;
  /** ms until expiry; negative when already expired. */
  expiresInMs: number;
  /** true once the account should stop passing traffic. */
  enforce: boolean;
}

export interface QuotaReport {
  at: number;
  rows: QuotaRow[];
  exhausted: string[];
  expired: string[];
  warning: string[];
}

export const QUOTA_WARN_RATIO = 0.9;
const GIB = 1024 ** 3;

/** Decide quota/expiry state for every account, using fleet-measured usage
 *  (sum over all nodes) rather than a single node's figure. */
export function computeQuotaReport(
  accounts: QuotaAccount[],
  fleetUsedByUser: Record<string, number>,
  now = Date.now(),
): QuotaReport {
  const rows: QuotaRow[] = [];
  for (const a of accounts) {
    const user = String(a.username ?? "").trim();
    if (!user) continue;
    // Single ledger, no max() of competing sources: when the authoritative
    // fleet ledger holds an entry for this account (under ANY of its identity
    // keys) that value IS the usage. Taking the larger of the two is what let a
    // stale panel-side `usedBytes` keep an account suspended after a usage
    // reset had already zeroed the real ledger. The stored figure survives only
    // as a fallback for accounts the ledger has never seen.
    const ledgerKey = [a.id, a.username]
      .map((v) => String(v ?? "").trim())
      .find((k) => k && fleetUsedByUser[k] !== undefined);
    const usedBytes = ledgerKey !== undefined
      ? Math.max(0, Number(fleetUsedByUser[ledgerKey]) || 0)
      : Math.max(0, Number(a.usedBytes ?? 0) || 0);
    const quotaBytes = Math.max(0, Number(a.quotaGb ?? 0) || 0) * GIB;
    const expiresAt = a.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
    const expiresInMs = Number.isFinite(expiresAt) ? expiresAt - now : Number.POSITIVE_INFINITY;
    const ratio = quotaBytes > 0 ? usedBytes / quotaBytes : 0;
    const state: QuotaState =
      expiresInMs <= 0
        ? "expired"
        : quotaBytes > 0 && usedBytes >= quotaBytes
          ? "exhausted"
          : quotaBytes > 0 && ratio >= QUOTA_WARN_RATIO
            ? "warning"
            : "ok";
    rows.push({
      id: a.id,
      user,
      usedBytes,
      quotaBytes,
      ratio,
      state,
      expiresInMs: Number.isFinite(expiresInMs) ? expiresInMs : Number.MAX_SAFE_INTEGER,
      enforce: state === "expired" || state === "exhausted",
    });
  }
  rows.sort((a, b) => b.ratio - a.ratio);
  return {
    at: now,
    rows,
    exhausted: rows.filter((r) => r.state === "exhausted").map((r) => r.user),
    expired: rows.filter((r) => r.state === "expired").map((r) => r.user),
    warning: rows.filter((r) => r.state === "warning").map((r) => r.user),
  };
}

/** An account, as far as ledger-alias resolution is concerned. */
export interface UsageAliasAccount {
  id?: string | number;
  username?: string;
  loginUsername?: string;
}

/** Sum a per-node → per-user ledger into one figure per user.
 *
 *  A single account can appear in one node's ledger under SEVERAL keys — its
 *  account UUID (Xray), its panel username (legacy panel ingest) and its Linux
 *  login (SSH). Those keys describe the SAME bytes, so adding them inflates the
 *  figure (the "last hour ≫ today" class of bug), while looking the account up
 *  under one key only loses the traffic recorded under the others.
 *
 *  With `accounts` supplied this folds aliases per node with MAX (one truth per
 *  node), then sums independent nodes, and publishes the result under every
 *  alias so any caller — quota engine, Python usage-merge, node user-set —
 *  reads the identical number. Without `accounts` it degrades to the old
 *  per-key sum. */
export function fleetUsageByUser(
  nodeUserTotals: Record<string, Record<string, number>>,
  accounts?: UsageAliasAccount[] | null,
): Record<string, number> {
  const aliasOf = new Map<string, string>();
  const aliasesFor = new Map<string, string[]>();
  for (const a of accounts ?? []) {
    const names = [a?.id, a?.username, a?.loginUsername]
      .map((v) => String(v ?? "").trim())
      .filter(Boolean);
    if (!names.length) continue;
    const identity = names[0]!;
    aliasesFor.set(identity, names);
    for (const n of names) aliasOf.set(n, identity);
  }

  const perIdentity: Record<string, number> = {};
  for (const perUser of Object.values(nodeUserTotals ?? {})) {
    const onThisNode: Record<string, number> = {};
    for (const [user, bytes] of Object.entries(perUser ?? {})) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) continue;
      const identity = aliasOf.get(user) ?? user;
      // Same account, several keys, one node → the largest key is the truth.
      onThisNode[identity] = Math.max(onThisNode[identity] ?? 0, n);
    }
    // Different nodes measured different traffic → add.
    for (const [identity, n] of Object.entries(onThisNode)) {
      perIdentity[identity] = (perIdentity[identity] ?? 0) + n;
    }
  }

  const out: Record<string, number> = {};
  for (const [identity, n] of Object.entries(perIdentity)) {
    for (const alias of aliasesFor.get(identity) ?? [identity]) out[alias] = n;
  }
  return out;

}

/** Per-day rx/tx per ACCOUNT ID, folded from the panel's per-user daily ledger.
 *
 *  The subscription page and the `Subscription-Userinfo` header clients read
 *  are served by the Python panel process, which only ever measured traffic on
 *  the panel box itself. Accounts that live on remote nodes therefore showed
 *  "0 B used" on their subscription link while the admin panel (which reads the
 *  heartbeat ledger) showed the real figure. The automation pass mirrors this
 *  ledger into the Python day table so both surfaces agree.
 *
 *  `rx` is the user's UPLOAD and `tx` the user's DOWNLOAD — the column meaning
 *  used by `account_traffic`. Aliases of one account (UUID / username / Linux
 *  login) describe the same bytes, so they fold with MAX, never a sum. */
export function fleetDailyByAccount(
  userDaily: Record<string, Record<string, { down?: number; up?: number }>>,
  accounts?: UsageAliasAccount[] | null,
): Record<string, Record<string, { rx: number; tx: number }>> {
  const idOf = new Map<string, string>();
  for (const a of accounts ?? []) {
    const id = String(a?.id ?? "").trim();
    if (!id) continue;
    for (const key of [a?.id, a?.username, a?.loginUsername]) {
      const k = String(key ?? "").trim();
      if (k) idOf.set(k, id);
    }
  }

  const out: Record<string, Record<string, { rx: number; tx: number }>> = {};
  for (const [user, days] of Object.entries(userDaily ?? {})) {
    const id = idOf.get(String(user).trim());
    if (!id) continue;
    const bucket = (out[id] ??= {});
    for (const [day, v] of Object.entries(days ?? {})) {
      const tx = Math.max(0, Math.round(Number(v?.down) || 0));
      const rx = Math.max(0, Math.round(Number(v?.up) || 0));
      if (rx + tx <= 0) continue;
      const cur = bucket[day] ?? { rx: 0, tx: 0 };
      bucket[day] = { rx: Math.max(cur.rx, rx), tx: Math.max(cur.tx, tx) };
    }
  }
  for (const [id, days] of Object.entries(out)) {
    if (!Object.keys(days).length) delete out[id];
  }
  return out;
}

// ── multi-login (IP limit) messaging ─────────────────────────────────────

export interface IpActionLike {
  user: string;
  kind: "warn" | "suspend" | "reactivate";
  strikes: number;
  limit: number;
  ips: string[];
  cooldownMins: number;
}

export function ipActionText(p: IpActionLike): string {
  const devices = p.ips.length;
  if (p.kind === "reactivate") {
    return [
      "✅ <b>IP strike cleared</b>",
      `Account: <code>${p.user}</code>`,
      "",
      "The IP-strike cooldown expired (or an admin cleared it) and the account",
      "restriction has been lifted. You can connect again.",
    ].join("\n");
  }
  if (p.kind === "suspend") {
    return [
      "⛔️ <b>Account suspended — repeated multi-login</b>",
      `Account: <code>${p.user}</code>`,
      `Device limit: ${p.limit} · devices seen: ${devices}`,
      "",
      "This is the third violation, so the account has been suspended and every",
      "connection was closed. You can appeal to the admin, who can reactivate",
      "or delete the account.",
    ].join("\n");
  }
  return [

    `⚠️ <b>Warning ${p.strikes}/3 — too many devices</b>`,
    `Account: <code>${p.user}</code>`,
    `Device limit: ${p.limit} · devices seen: ${devices}`,
    "",
    `All connections were closed. Reconnect with at most ${p.limit} device(s).`,
    `Next violation within ${p.cooldownMins} minutes escalates${p.strikes >= 2 ? " to suspension" : ""}.`,
  ].join("\n");
}
