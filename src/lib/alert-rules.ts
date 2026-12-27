import { useEffect, useRef, useState } from "react";

/**
 * Browser-side alert rules. The panel backend exposes alerts and a single
 * admin-notify relay but no rule engine, so thresholds are evaluated here
 * against the live beat/benchmark feeds a browser already receives. Rules are
 * stored under `ui:` (browser-local, not mirrored to the panel).
 */
export type AlertMetric = "cpu" | "ram" | "disk" | "offline" | "latency";
export type AlertSeverity = "warning" | "critical";

export type AlertRule = {
  id: string;
  metric: AlertMetric;
  /** Threshold: percent for cpu/ram/disk, minutes for offline, ms for latency. */
  threshold: number;
  severity: AlertSeverity;
  /** "all" or a specific node id. */
  scope: string;
  enabled: boolean;
};

export type AlertRuleSettings = {
  rules: AlertRule[];
  quietHours: { enabled: boolean; start: string; end: string };
  /** Relay triggered incidents through /api/system/admin-notify (Telegram admins). */
  telegram: boolean;
  /** Show a browser Notification while this tab is open (requires permission). */
  browserNotifications: boolean;
  /** Show a toast when a rule triggers. */
  toasts: boolean;
};

export type AlertDelivery = "local" | "sent" | "failed" | "quiet";

export type RuleIncident = {
  id: string;
  ruleId: string;
  nodeId: string;
  nodeLabel: string;
  metric: AlertMetric;
  severity: AlertSeverity;
  message: string;
  detail: string;
  at: number;
  resolvedAt?: number;
  delivery: AlertDelivery;
};

export const ALERT_METRIC_META: Record<
  AlertMetric,
  { label: string; unit: string; prefix: string; help: string; defaultThresholds: [number, number] }
> = {
  cpu: { label: "CPU load", unit: "%", prefix: ">", help: "From the node's heartbeat sample", defaultThresholds: [85, 95] },
  ram: { label: "Memory used", unit: "%", prefix: ">", help: "From the node's heartbeat sample", defaultThresholds: [90, 96] },
  disk: { label: "Disk used", unit: "%", prefix: ">", help: "From the node's heartbeat sample", defaultThresholds: [85, 92] },
  offline: { label: "Offline for", unit: "min", prefix: ">", help: "No heartbeat for at least this long", defaultThresholds: [2, 10] },
  latency: { label: "Panel latency", unit: "ms", prefix: ">", help: "From the last benchmark RTT measurement", defaultThresholds: [180, 400] },
};

export const RULES_KEY = "ui:alert-rules:v1";
export const INCIDENTS_KEY = "ui:alert-incidents:v1";
export const RULES_EVENT = "ui:alert-rules-change";
export const INCIDENTS_EVENT = "ui:alert-incidents-change";

function rid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function defaultAlertRules(): AlertRuleSettings {
  const make = (metric: AlertMetric, threshold: number, severity: AlertSeverity): AlertRule => ({
    id: `${metric}-${severity}`,
    metric,
    threshold,
    severity,
    scope: "all",
    enabled: true,
  });
  return {
    rules: [
      make("cpu", 85, "warning"),
      make("cpu", 95, "critical"),
      make("ram", 90, "warning"),
      make("disk", 85, "warning"),
      make("offline", 2, "critical"),
      make("latency", 200, "warning"),
    ],
    quietHours: { enabled: false, start: "23:00", end: "07:00" },
    telegram: true,
    browserNotifications: false,
    toasts: true,
  };
}

const METRICS: AlertMetric[] = ["cpu", "ram", "disk", "offline", "latency"];

function normalizeRule(raw: unknown): AlertRule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<AlertRule>;
  if (!r.metric || !METRICS.includes(r.metric)) return null;
  const threshold = Number(r.threshold);
  if (!Number.isFinite(threshold) || threshold < 0) return null;
  return {
    id: typeof r.id === "string" && r.id ? r.id : rid("rule"),
    metric: r.metric,
    threshold,
    severity: r.severity === "critical" ? "critical" : "warning",
    scope: typeof r.scope === "string" && r.scope ? r.scope : "all",
    enabled: r.enabled !== false,
  };
}

function normalizeSettings(raw: unknown): AlertRuleSettings {
  const base = defaultAlertRules();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Partial<AlertRuleSettings>;
  const rules = Array.isArray(input.rules)
    ? input.rules.map(normalizeRule).filter((r): r is AlertRule => !!r)
    : base.rules;
  const qh = input.quietHours && typeof input.quietHours === "object" ? input.quietHours : base.quietHours;
  const timeOk = (v: unknown) => typeof v === "string" && /^\d{2}:\d{2}$/.test(v);
  return {
    rules,
    quietHours: {
      enabled: qh.enabled === true,
      start: timeOk(qh.start) ? (qh.start as string) : base.quietHours.start,
      end: timeOk(qh.end) ? (qh.end as string) : base.quietHours.end,
    },
    telegram: input.telegram !== false,
    browserNotifications: input.browserNotifications === true,
    toasts: input.toasts !== false,
  };
}

export function readAlertRules(): AlertRuleSettings {
  if (typeof window === "undefined") return defaultAlertRules();
  try {
    const raw = localStorage.getItem(RULES_KEY);
    return raw ? normalizeSettings(JSON.parse(raw)) : defaultAlertRules();
  } catch {
    return defaultAlertRules();
  }
}

export function writeAlertRules(next: AlertRuleSettings): AlertRuleSettings {
  const clean = normalizeSettings(next);
  try { localStorage.setItem(RULES_KEY, JSON.stringify(clean)); } catch { /* quota */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RULES_EVENT));
  return clean;
}

export function newAlertRule(metric: AlertMetric = "cpu", severity: AlertSeverity = "warning", scope = "all"): AlertRule {
  const meta = ALERT_METRIC_META[metric];
  return {
    id: rid("rule"),
    metric,
    threshold: meta.defaultThresholds[severity === "critical" ? 1 : 0],
    severity,
    scope,
    enabled: true,
  };
}

export function useAlertRules() {
  const [settings, setSettings] = useState<AlertRuleSettings>(defaultAlertRules);
  useEffect(() => {
    const sync = () => setSettings(readAlertRules());
    sync();
    window.addEventListener(RULES_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(RULES_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return {
    settings,
    save(next: AlertRuleSettings) {
      setSettings(writeAlertRules(next));
    },
  };
}

export function readRuleIncidents(): RuleIncident[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(INCIDENTS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((i): i is RuleIncident =>
        i && typeof i.id === "string" && typeof i.ruleId === "string" && typeof i.nodeId === "string"
        && typeof i.at === "number" && METRICS.includes(i.metric),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, 100);
  } catch {
    return [];
  }
}

export function writeRuleIncidents(next: RuleIncident[]) {
  const clean = [...next].sort((a, b) => b.at - a.at).slice(0, 100);
  try { localStorage.setItem(INCIDENTS_KEY, JSON.stringify(clean)); } catch { /* quota */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(INCIDENTS_EVENT));
  return clean;
}

export function clearRuleIncidents() {
  try { localStorage.removeItem(INCIDENTS_KEY); } catch { /* ignore */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(INCIDENTS_EVENT));
}

export function useRuleIncidents() {
  const [incidents, setIncidents] = useState<RuleIncident[]>([]);
  useEffect(() => {
    const sync = () => setIncidents(readRuleIncidents());
    sync();
    window.addEventListener(INCIDENTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(INCIDENTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return incidents;
}

/** True when `now` falls inside the configured quiet-hours window (local time). */
export function inQuietHours(settings: AlertRuleSettings, now = new Date()): boolean {
  if (!settings.quietHours.enabled) return false;
  const [sh, sm] = settings.quietHours.start.split(":").map(Number);
  const [eh, em] = settings.quietHours.end.split(":").map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** Lightweight browser notification; requires explicit permission + open tab. */
export function notifyBrowser(title: string, body: string) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  try {
    new Notification(title, { body, tag: "reignovax-alert" });
  } catch { /* some browsers require a service worker; ignore */ }
}

/**
 * Sends one alert through the panel's existing admin-notify relay (the same
 * endpoint node liveness alerts use). Returns the delivery outcome so the UI
 * can show whether Telegram actually accepted it.
 */
export async function relayAdminAlert(incident: Pick<RuleIncident, "severity" | "message" | "detail">): Promise<"sent" | "failed"> {
  try {
    const res = await fetch("/api/system/admin-notify", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: incident.message,
        message: incident.detail,
        level: incident.severity === "critical" ? "error" : "warn",
      }),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
