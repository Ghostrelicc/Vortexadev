// Phase 0 — safety net.
//
// One place that answers "which of the new maturity features is switched on
// in this process?". Everything added by the Postgres / Redis / queue /
// worker / scheduler phases reads its switch from here, so any phase can be
// turned off with an env var in /etc/autoscript/agent.env + a restart —
// no code revert, no redeploy.
//
// Defaults are deliberately conservative: an existing install that upgrades
// and does nothing else keeps the exact behaviour it had before (in-memory
// maps + sqlite/json mirror, inline heartbeat processing, single process).

/** Bumped whenever the durable schema changes shape. Written into the
 *  Postgres `panel_meta` table and reported by /api/status. */
export const SCHEMA_VERSION = 3;

export type PanelRole = "web" | "worker" | "all";

function env(name: string): string {
  try {
    return String(process.env[name] ?? "").trim();
  } catch {
    return "";
  }
}

function flag(name: string, fallback = false): boolean {
  const v = env(name).toLowerCase();
  if (!v) return fallback;
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** ROLE=web|worker|all — defaults to `all` so a single-process VPS install
 *  behaves exactly like it does today (serves HTTP *and* does the work).
 *  PANEL_ROLE is accepted as an alias: the systemd units and
 *  `backend/worker.mjs` set that name. */
export function role(): PanelRole {
  const r = (env("ROLE") || env("PANEL_ROLE")).toLowerCase();
  return r === "web" || r === "worker" ? r : "all";
}

export function isWeb(): boolean {
  return role() !== "worker";
}

export function isWorker(): boolean {
  return role() !== "web";
}

/** Postgres connection string, when the admin opted in. */
export function postgresUrl(): string {
  return env("PANEL_PG_URL") || env("DATABASE_URL");
}

/** True when the durable store should try Postgres first. Requires BOTH the
 *  opt-in flag and a URL, so a half-configured box silently keeps sqlite. */
export function postgresEnabled(): boolean {
  const mode = env("PANEL_DB").toLowerCase();
  if (mode && mode !== "postgres" && mode !== "pg") return false;
  return (mode === "postgres" || mode === "pg") && !!postgresUrl();
}

export function redisUrl(): string {
  return env("PANEL_REDIS_URL") || env("REDIS_URL");
}

export function redisEnabled(): boolean {
  return !!redisUrl();
}

/** Phase 3 — offload heartbeat/usage work onto the queue. Needs Redis. */
export function queueEnabled(): boolean {
  return flag("PANEL_QUEUE") && redisEnabled();
}

/** Phase 5 — cron scheduler. Only ever runs in a process that does work. */
export function schedulerEnabled(): boolean {
  return flag("PANEL_SCHEDULER") && isWorker();
}

/** Raw WEB_CLUSTER directive. Consumed by backend/web-server.mjs, which is the
 *  authority on actual fan-out (it owns the core-count math and the safety
 *  gate); this is exposed only so /api/status can report the configured intent.
 *  "" / "1" ⇒ single process (default). "auto"/"max"/N ⇒ multi-core. */
export function webClusterSetting(): string {
  return env("WEB_CLUSTER") || "1";
}

export function flagSnapshot() {
  return {
    schemaVersion: SCHEMA_VERSION,
    role: role(),
    postgres: postgresEnabled(),
    redis: redisEnabled(),
    queue: queueEnabled(),
    scheduler: schedulerEnabled(),
    webCluster: webClusterSetting(),
  };
}