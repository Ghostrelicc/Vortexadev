// The panel's IP-strike policy, as configured in Settings → IP Limit
// Enforcement Policy.
//
// Why this module exists: the enforcement engine used to hardcode a 3-strike
// ladder with 1 h / 3 h cooldowns and ALWAYS suspended the account on the third
// strike, no matter what the admin had configured. The heartbeat path has no
// admin cookie, so it could not read `/settings` — the settings were simply
// ignored. Here we keep a small, periodically refreshed snapshot of the policy
// that any synchronous server path (heartbeat, enforcement) can read for free.

import { agentFetch, internalAgentCall } from "@/lib/fleet.server";

/** The four enforcement modes an admin can pick in Settings → IP Strike.
 *
 *  kill        – drop the surplus device's connections, nothing else.
 *  kill_ban    – drop them AND ban that offending IP for `banMinutes`.
 *  reject_new  – the "line is full" mode: the devices already connected keep
 *                working and the NEW address is the one refused.
 *  suspend     – account-level restriction (after `maxWarnings` warnings). */
export type IpStrikeAction = "kill" | "kill_ban" | "reject_new" | "suspend";

export interface IpStrikePolicy {
  action: IpStrikeAction;
  /** Master switch: may an IP strike restrict the ACCOUNT itself? */
  accountBan: boolean;
  /** Warnings allowed before the account-level restriction (>= 0). */
  maxWarnings: number;
  /** Cooldown between strikes; also how long an account restriction lasts. */
  graceMins: number;
  /** How long the offending IP stays banned (0 = never firewalled). */
  banMinutes: number;
  /** Never-ban allowlist shipped to the nodes. */
  safeIps: string[];
}

export const DEFAULT_IP_STRIKE_POLICY: IpStrikePolicy = {
  action: "kill",
  accountBan: false,
  maxWarnings: 2,
  graceMins: 60,
  banMinutes: 10,
  safeIps: [],
};

interface RawSettings {
  ipLimitAction?: string;
  ipStrikeAccountBan?: boolean;
  ipLimitMaxWarnings?: number;
  ipLimitGraceTimeMins?: number;
  ipBanMinutes?: number;
  ipBanSafeIps?: string;
}

const clamp = (n: unknown, lo: number, hi: number, dflt: number): number => {
  const v = Number(n);
  if (!Number.isFinite(v)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(v)));
};

/** Legacy values stored by older panels map onto the four modes. */
function readAction(raw: unknown): IpStrikeAction {
  const v = String(raw ?? "");
  if (v === "kill" || v === "kill_ban" || v === "reject_new" || v === "suspend") return v;
  if (v === "warn") return "kill";
  if (v === "warning_suspend") return "suspend";
  return DEFAULT_IP_STRIKE_POLICY.action;
}

export function normaliseIpStrikePolicy(raw: RawSettings | null | undefined): IpStrikePolicy {
  const s = raw ?? {};
  const action = readAction(s.ipLimitAction);
  // The explicit toggle can only ever DISABLE the account restriction; only
  // the "suspend" mode may touch the account at all.
  const accountBan =
    action === "suspend" && (typeof s.ipStrikeAccountBan === "boolean" ? s.ipStrikeAccountBan : true);
  return {
    action,
    accountBan,
    maxWarnings: clamp(s.ipLimitMaxWarnings, 0, 10, 2),
    graceMins: clamp(s.ipLimitGraceTimeMins, 0, 1440, 60),
    // "kill" never firewalls an address: the node only drops its sessions.
    banMinutes: action === "kill" ? 0 : clamp(s.ipBanMinutes, 1, 1440, 10),
    safeIps: String(s.ipBanSafeIps ?? "")
      .split(/[,\s]+/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 200),
  };
}


const g = globalThis as unknown as {
  __ipStrikePolicy?: IpStrikePolicy;
  __ipStrikePolicyAt?: number;
  __ipStrikePolicyInFlight?: boolean;
};

const REFRESH_MS = 30_000;

/** Synchronous read for hot paths. Refreshes in the background, never blocks. */
export function ipStrikePolicy(): IpStrikePolicy {
  const now = Date.now();
  if (now - (g.__ipStrikePolicyAt ?? 0) > REFRESH_MS && !g.__ipStrikePolicyInFlight) {
    g.__ipStrikePolicyInFlight = true;
    g.__ipStrikePolicyAt = now;
    void refreshIpStrikePolicy().finally(() => {
      g.__ipStrikePolicyInFlight = false;
    });
  }
  return g.__ipStrikePolicy ?? DEFAULT_IP_STRIKE_POLICY;
}

/** Pull the live settings from the agent (server-to-server, no admin cookie). */
export async function refreshIpStrikePolicy(): Promise<IpStrikePolicy> {
  try {
    const raw = await agentFetch<RawSettings>(internalAgentCall(), "/settings");
    if (raw && typeof raw === "object") {
      g.__ipStrikePolicy = normaliseIpStrikePolicy(raw);
      g.__ipStrikePolicyAt = Date.now();
    }
  } catch {
    /* keep the last known policy */
  }
  return g.__ipStrikePolicy ?? DEFAULT_IP_STRIKE_POLICY;
}

/** Test / settings-save hook: apply a policy immediately. */
export function setIpStrikePolicy(policy: Partial<IpStrikePolicy>): IpStrikePolicy {
  g.__ipStrikePolicy = { ...(g.__ipStrikePolicy ?? DEFAULT_IP_STRIKE_POLICY), ...policy };
  g.__ipStrikePolicyAt = Date.now();
  return g.__ipStrikePolicy;
}
