import { useEffect, useRef } from "react";
import { pushInboxEntry } from "@/lib/notification-store";
import {
  inQuietHours,
  notifyBrowser,
  readAlertRules,
  readRuleIncidents,
  relayAdminAlert,
  writeRuleIncidents,
  type AlertMetric,
  type AlertRule,
  type RuleIncident,
} from "@/lib/alert-rules";
import { getBeats } from "@/lib/node-feed";
import { subscribeWSFeed } from "@/lib/ws-feed";
import { getBench } from "@/lib/node-bench-store";
import { isNodeUp, listNodes, liveStatus, type NodeRow } from "@/lib/nodes-store";

const EVAL_INTERVAL_MS = 20_000;
const WS_DEBOUNCE_MS = 5_000;

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function metricValue(
  metric: AlertMetric,
  beat: Record<string, unknown> | undefined,
  node: NodeRow,
  online: boolean,
  now: number,
): number | null {
  if (metric === "offline") {
    const localSeen = num(node.lastSeenAt);
    const beatSeen = num(beat?.lastSeenAt);
    const lastSeen = Math.max(localSeen ?? 0, beatSeen ?? 0);
    if (!lastSeen) return null;
    if (online) return 0;
    return Math.max(0, (now - lastSeen) / 60_000);
  }
  if (!online || !beat) return null;
  if (metric === "cpu") return num(beat.cpu);
  if (metric === "ram") {
    const total = num(beat.ramTotalBytes) ?? 0;
    const used = num(beat.ramUsedBytes) ?? 0;
    if (total > 0) return (used / total) * 100;
    return num(beat.ram);
  }
  if (metric === "disk") {
    const total = num(beat.diskTotalBytes) ?? 0;
    const used = num(beat.diskUsedBytes) ?? 0;
    if (total > 0) return (used / total) * 100;
    return num(beat.disk);
  }
  if (metric === "latency") {
    const rtt = getBench(node.id).rtt;
    return rtt?.ok && typeof rtt.avgMs === "number" ? rtt.avgMs : null;
  }
  return null;
}

const SUBJECTS: Record<AlertMetric, string> = {
  cpu: "CPU load",
  ram: "Memory use",
  disk: "Disk use",
  offline: "Node offline",
  latency: "Panel latency",
};

function triggerDetail(rule: AlertRule, value: number, nodeLabel: string): { message: string; detail: string } {
  const unit = rule.metric === "offline" ? " min" : rule.metric === "latency" ? " ms" : "%";
  const shown = Math.round(value * 10) / 10;
  return {
    message: `${nodeLabel}: ${SUBJECTS[rule.metric]} ${rule.metric === "offline" ? "for " : ""}${shown}${unit}`,
    detail: `Threshold ${rule.threshold}${unit} (${rule.severity}) · current ${shown}${unit}`,
  };
}

/**
 * Evaluates the browser-side alert rules against live heartbeats. Mounted once
 * in the app shell so rules keep firing while any panel page is open.
 */
export function useAlertRuleEngine() {
  const running = useRef(false);

  useEffect(() => {
    let stopped = false;
    let lastEval = 0;
    let startTimer: ReturnType<typeof setTimeout> | null = null;

    const evaluate = async () => {
      if (running.current || stopped) return;
      if (typeof document !== "undefined" && document.hidden) return;
      const settings = readAlertRules();
      const rules = settings.rules.filter((r) => r.enabled);
      if (!rules.length) return;
      running.current = true;
      try {
        const nodes = listNodes().filter((n) => !n.deletedAt);
        let beats: Record<string, Record<string, unknown>> = {};
        try {
          beats = (await getBeats()) as Record<string, Record<string, unknown>>;
        } catch { /* feed unavailable; offline/known beats still evaluated */ }
        if (stopped) return;

        const now = Date.now();
        const existing = readRuleIncidents();
        const openByKey = new Map<string, RuleIncident>();
        for (const i of existing) if (!i.resolvedAt) openByKey.set(`${i.ruleId}|${i.nodeId}`, i);

        const triggeredKeys = new Set<string>();
        const fresh: RuleIncident[] = [];
        const quiet = inQuietHours(settings, new Date(now));
        let changed = false;

        for (const rule of rules) {
          const targets = rule.scope === "all" ? nodes : nodes.filter((n) => n.id === rule.scope);
          for (const node of targets) {
            const online = isNodeUp(liveStatus(node));
            const value = metricValue(rule.metric, beats[node.id], node, online, now);
            if (value == null || value <= rule.threshold) continue;
            const key = `${rule.id}|${node.id}`;
            triggeredKeys.add(key);
            const nodeLabel = node.tag || node.id;
            const { message, detail } = triggerDetail(rule, value, nodeLabel);
            const current = openByKey.get(key);
            if (current) {
              if (current.message !== message || current.detail !== detail || current.severity !== rule.severity) {
                current.message = message;
                current.detail = detail;
                current.severity = rule.severity;
                changed = true;
              }
              continue;
            }
            const incident: RuleIncident = {
              id: `ri_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              ruleId: rule.id,
              nodeId: node.id,
              nodeLabel,
              metric: rule.metric,
              severity: rule.severity,
              message,
              detail,
              at: now,
              delivery: quiet ? "quiet" : "local",
            };
            fresh.push(incident);
            openByKey.set(key, incident);
            changed = true;
          }
        }

        // Resolve open incidents whose condition cleared (or whose node vanished).
        for (const [key, incident] of openByKey) {
          if (triggeredKeys.has(key) || !existing.includes(incident)) continue;
          incident.resolvedAt = now;
          changed = true;
        }

        if (changed) {
          writeRuleIncidents([...existing, ...fresh]);
        }

        // Deliver only newly-triggered incidents outside quiet hours.
        for (const incident of fresh) {
          if (quiet) continue;
          if (settings.toasts) {
            // Rule incidents land in the notification inbox with severity
            // instead of interrupting the admin with a side toast.
            pushInboxEntry({
              id: `rule:${incident.id}`,
              severity: incident.severity,
              title: incident.message,
              detail: incident.detail,
              source: "Alert rule",
              at: incident.at,
              href: "/alerts",
            });
          }
          if (settings.browserNotifications) notifyBrowser(incident.message, incident.detail);
          if (settings.telegram) {
            const outcome = await relayAdminAlert(incident);
            incident.delivery = outcome;
            writeRuleIncidents(readRuleIncidents().map((i) => (i.id === incident.id ? { ...incident } : i)));
          }
        }
      } finally {
        running.current = false;
      }
    };

    startTimer = setTimeout(() => {
      lastEval = Date.now();
      void evaluate();
    }, 4_000);
    const interval = setInterval(() => {
      lastEval = Date.now();
      void evaluate();
    }, EVAL_INTERVAL_MS);
    const unsub = subscribeWSFeed(() => {
      const now = Date.now();
      if (now - lastEval < WS_DEBOUNCE_MS) return;
      lastEval = now;
      void evaluate();
    });

    return () => {
      stopped = true;
      if (startTimer) clearTimeout(startTimer);
      clearInterval(interval);
      unsub();
    };
  }, []);
}
