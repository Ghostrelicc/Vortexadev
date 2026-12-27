/**
 * Browser-local scheduled report definitions.
 *
 * There is no server-side report scheduler or delivery endpoint in the panel
 * API yet, so schedules live in localStorage for this browser only. Reports are
 * generated client-side ("Generate now" or while a console tab is open) and
 * downloaded through the browser; nothing is emailed or pushed.
 */

export type ReportCadence = "daily" | "weekly" | "monthly";
export type ReportFormat = "markdown" | "csv";

export interface ScheduledReport {
  id: string;
  name: string;
  cadence: ReportCadence;
  format: ReportFormat;
  /** Local hour of day (0-23) the report should run. */
  hour: number;
  /** Weekly cadence: 0 = Sunday … 6 = Saturday. */
  weekday?: number;
  /** Monthly cadence: day of month (1-28). */
  dayOfMonth?: number;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
}

export const SCHEDULED_REPORTS_KEY = "ui:scheduled-reports:v1";
export const SCHEDULED_REPORTS_EVENT = "ui:scheduled-reports-change";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function isReport(v: unknown): v is ScheduledReport {
  if (!v || typeof v !== "object") return false;
  const r = v as Partial<ScheduledReport>;
  return typeof r.id === "string" && typeof r.name === "string"
    && (r.cadence === "daily" || r.cadence === "weekly" || r.cadence === "monthly")
    && (r.format === "markdown" || r.format === "csv")
    && typeof r.hour === "number" && Number.isFinite(r.hour)
    && typeof r.enabled === "boolean";
}

export function readScheduledReports(): ScheduledReport[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SCHEDULED_REPORTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isReport) : [];
  } catch {
    return [];
  }
}

export function writeScheduledReports(list: ScheduledReport[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SCHEDULED_REPORTS_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked — keep the in-memory UI working */
  }
  window.dispatchEvent(new Event(SCHEDULED_REPORTS_EVENT));
}

export function createScheduledReport(input: {
  name: string;
  cadence: ReportCadence;
  format: ReportFormat;
  hour: number;
  weekday?: number;
  dayOfMonth?: number;
}): ScheduledReport {
  return {
    id: `rpt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: input.name.trim().slice(0, 80) || "Fleet report",
    cadence: input.cadence,
    format: input.format,
    hour: Math.min(23, Math.max(0, Math.round(input.hour))),
    weekday: input.cadence === "weekly" ? Math.min(6, Math.max(0, input.weekday ?? 1)) : undefined,
    dayOfMonth: input.cadence === "monthly" ? Math.min(28, Math.max(1, input.dayOfMonth ?? 1)) : undefined,
    enabled: true,
    createdAt: Date.now(),
  };
}

/** Next occurrence after `from` (local time). */
export function nextRunAt(report: ScheduledReport, from: number = Date.now()): number {
  const base = new Date(from);
  const at = (y: number, m: number, d: number) => {
    const dt = new Date(y, m, d, report.hour, 0, 0, 0);
    return dt.getTime();
  };
  if (report.cadence === "daily") {
    let t = at(base.getFullYear(), base.getMonth(), base.getDate());
    if (t <= from) t = at(base.getFullYear(), base.getMonth(), base.getDate() + 1);
    return t;
  }
  if (report.cadence === "weekly") {
    const target = report.weekday ?? 1;
    const delta = (target - base.getDay() + 7) % 7;
    let t = at(base.getFullYear(), base.getMonth(), base.getDate() + delta);
    if (t <= from) t = at(base.getFullYear(), base.getMonth(), base.getDate() + delta + 7);
    return t;
  }
  const day = Math.min(28, Math.max(1, report.dayOfMonth ?? 1));
  let t = at(base.getFullYear(), base.getMonth(), day);
  if (t <= from) t = at(base.getFullYear(), base.getMonth() + 1, day);
  return t;
}

/** Describe the next run relative to now for the schedule list. */
export function describeNextRun(report: ScheduledReport, now: number = Date.now()): string {
  if (!report.enabled) return "Paused";
  const next = nextRunAt(report, now);
  const dt = new Date(next);
  const sameDay = dt.toDateString() === new Date(now).toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = dt.toDateString() === tomorrow.toDateString();
  const time = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return `Today ${time}`;
  if (isTomorrow) return `Tomorrow ${time}`;
  return dt.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
