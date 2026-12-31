import { alertTone } from "@/lib/notification-store";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { BellRing, CheckCheck, CheckCircle2, Clock, Plus, RotateCcw, Search, Send, Settings2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { PageBody, PageHeader } from "@/components/patterns/page";
import {
  ALERT_METRIC_META, clearRuleIncidents, defaultAlertRules, newAlertRule, readAlertRules,
  relayAdminAlert, useAlertRules, useRuleIncidents,
  type AlertMetric, type AlertRule, type AlertSeverity, type AlertRuleSettings,
} from "@/lib/alert-rules";
import { useNodes } from "@/lib/nodes-store";

export const Route = createFileRoute("/_authed/alerts")({
  head: () => ({ meta: [
    { title: "Alerts – ReignovaX VPN" },
    { name: "description", content: "Review and acknowledge ReignovaX VPN fleet alerts." },
    { property: "og:title", content: "Alerts – ReignovaX VPN" },
    { property: "og:description", content: "Review and acknowledge ReignovaX VPN fleet alerts." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: AlertsPage,
});

type Filter = "open" | "all" | "critical" | "warn" | "info";
const METRICS: AlertMetric[] = ["cpu", "ram", "disk", "offline", "latency"];

function AlertsPage() {
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["alerts"], queryFn: () => api.alerts.list(), staleTime: 30_000, placeholderData: (p) => p,
  });
  const [filter, setFilter] = useState<Filter>("open");
  const [q, setQ] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const { settings, save } = useAlertRules();
  const incidents = useRuleIncidents();
  const openIncidents = incidents.filter((i) => !i.resolvedAt);

  const done = () => qc.invalidateQueries({ queryKey: ["alerts"] });
  const ack = useMutation({
    mutationFn: (id: string) => api.alerts.ack(id),
    onSuccess: () => { done(); toast.success("Acknowledged", { important: true }); },
    onError: (e: Error) => toast.error(e.message || "Could not acknowledge"),
  });
  const ackAll = useMutation({
    mutationFn: () => api.alerts.ackAll(),
    onSuccess: () => { done(); toast.success("All alerts acknowledged", { important: true }); },
    onError: (e: Error) => toast.error(e.message || "Could not acknowledge"),
  });

  const all = useMemo(() => data ?? [], [data]);
  const counts = {
    open: all.filter((a) => !a.acknowledged).length,
    all: all.length,
    critical: all.filter((a) => a.level === "critical").length,
    warn: all.filter((a) => alertTone(a.level).rank === 1).length,
    info: all.filter((a) => alertTone(a.level).rank === 2).length,
  };
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all
      .filter((a) =>
        filter === "all" ? true :
        filter === "open" ? !a.acknowledged :
        filter === "info" ? alertTone(a.level).rank === 2 :
        filter === "warn" ? alertTone(a.level).rank === 1 : a.level === filter)
      .filter((a) => !needle || `${a.message} ${a.source}`.toLowerCase().includes(needle))
      .sort((a, b) => (filter === "open" ? alertTone(a.level).rank - alertTone(b.level).rank : 0) || +new Date(b.ts) - +new Date(a.ts));
  }, [all, filter, q]);

  return (
    <PageBody>
      <PageHeader eyebrow={counts.open + " open · " + counts.all + " total"} title="Alerts" actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setRulesOpen(true)}>
            <Settings2 className="h-3.5 w-3.5" /> Alert rules{openIncidents.length > 0 ? ` (${openIncidents.length})` : ""}
          </Button>
          <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={counts.open === 0 || ackAll.isPending || ack.isPending}
            onClick={() => ackAll.mutate()}>
            <CheckCheck className="h-3.5 w-3.5" /> Acknowledge all
          </Button>
        </div>
      } />

      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList className="flex h-auto flex-wrap">
            {(["open", "all", "critical", "warn", "info"] as Filter[]).map((f) => (
              <TabsTrigger key={f} value={f} aria-label={`${f === "warn" ? "Warning" : f}: ${counts[f]} ${f === "open" ? "unacknowledged" : "total"} alerts`} className="gap-1.5 px-2.5 text-xs capitalize">
                {f === "warn" ? "Warning" : f}
                <span className="mono text-micro text-muted-foreground">{counts[f]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search alerts" className="h-8 pl-8 text-xs" aria-label="Search alerts" />
        </div>
      </div>

      <section className="panel overflow-hidden">
        {isError ? (
          <div className="p-8 text-center text-sm">
            <p className="text-muted-foreground">Couldn't load alerts.</p>
            <Button size="sm" variant="outline" className="mt-3" onClick={() => refetch()}>Try again</Button>
          </div>
        ) : isLoading && !data ? (
          <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-md bg-muted" />)}</div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-10 text-center">
            <CheckCircle2 className="h-6 w-6 text-success" />
            <p className="text-sm font-medium">{q.trim() ? "No matching alerts" : filter === "open" ? "Nothing needs attention" : "No alerts"}</p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((a) => {
              const tone = alertTone(a.level);
              return (
                <li key={a.id} className={cn("flex flex-wrap items-start gap-3 px-4 py-5", a.acknowledged && "opacity-60")}>
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">{tone.icon}</span>
                  <div className="min-w-0 basis-52 grow">
                    <p className={cn("mb-1 text-xs font-semibold", tone.color)}>{tone.label} · {a.source || "System"}</p>
                    <p className="break-words text-sm">{a.message}</p>
                    <div className="mono mt-0.5 flex flex-wrap gap-x-3 text-caption text-muted-foreground">
                      <span>{new Date(a.ts).toLocaleString()}</span>
                      {a.nodeId && a.source === "Certificates" && <Link className="underline" to="/hosts" search={{ node: a.nodeId }}>View certificates</Link>}
                    </div>
                  </div>
                  {a.acknowledged ? (
                    <span className="flex shrink-0 items-center gap-1 text-caption text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5" />Done</span>
                  ) : (
                    <Button size="sm" variant="outline" className="ml-auto shrink-0 text-xs" disabled={ack.isPending || ackAll.isPending}
                      onClick={() => ack.mutate(a.id)}>Acknowledge</Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="panel overflow-hidden" aria-labelledby="rule-incidents-title">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id="rule-incidents-title" className="text-sm font-semibold">Rule incidents</h2>
            <p className="text-caption text-muted-foreground">
              Evaluated in this browser against live heartbeats · {openIncidents.length} open · {incidents.length} recorded
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={() => setRulesOpen(true)}>
              <Settings2 className="h-3.5 w-3.5" /> Rules
            </Button>
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" disabled={incidents.length === 0}
              onClick={() => { clearRuleIncidents(); toast.success("Incident timeline cleared", { important: true }); }}>
              <Trash2 className="h-3.5 w-3.5" /> Clear
            </Button>
          </div>
        </header>
        {incidents.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 p-8 text-center">
            <BellRing className="h-5 w-5 text-muted-foreground" />
            <p className="text-sm font-medium">No rule incidents yet</p>
            <p className="max-w-md text-caption text-muted-foreground">
              {settings.rules.some((r) => r.enabled)
                ? "Rules are armed. Threshold breaches will appear here with delivery status."
                : "Enable at least one rule to start watching CPU, memory, disk, latency and offline time."}
            </p>
          </div>
        ) : (
          <ol className="relative divide-y divide-border">
            {incidents.map((i) => {
              const meta = ALERT_METRIC_META[i.metric];
              const delivery = i.delivery === "sent" ? "Telegram sent" : i.delivery === "failed" ? "Telegram failed" : i.delivery === "quiet" ? "Quiet hours" : i.resolvedAt ? "Resolved" : "Local only";
              return (
                <li key={i.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                  <span aria-hidden className={cn("mt-1 size-2.5 shrink-0 rounded-full", i.resolvedAt ? "bg-success" : i.severity === "critical" ? "bg-destructive" : "bg-warning")} />
                  <div className="min-w-0 basis-56 grow">
                    <p className="text-xs font-semibold">
                      {i.message}
                      {i.resolvedAt && <span className="ml-2 font-normal text-success">resolved</span>}
                    </p>
                    <p className="text-caption text-muted-foreground">{i.detail} · {meta.label}</p>
                    <div className="mono mt-0.5 flex flex-wrap gap-x-3 text-caption text-muted-foreground">
                      <span>{new Date(i.at).toLocaleString()}</span>
                      {i.resolvedAt && <span>Resolved {new Date(i.resolvedAt).toLocaleTimeString()}</span>}
                      <span className={cn(i.delivery === "failed" && "text-destructive", i.delivery === "sent" && "text-success")}>{delivery}</span>
                    </div>
                  </div>
                  <Link to="/nodes/$id" params={{ id: i.nodeId }} className="shrink-0 text-caption underline-offset-2 hover:underline">Open node</Link>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <AlertRulesDialog open={rulesOpen} onOpenChange={setRulesOpen} settings={settings} onSave={save} />
    </PageBody>
  );
}

function AlertRulesDialog({ open, onOpenChange, settings, onSave }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AlertRuleSettings;
  onSave: (next: AlertRuleSettings) => void;
}) {
  const [draft, setDraft] = useState<AlertRuleSettings>(() => readAlertRules());
  const [testing, setTesting] = useState(false);
  const nodes = useNodes();

  // Reset the draft each time the dialog opens so cancelled edits vanish.
  const onOpenChangeWrapped = (next: boolean) => {
    if (next) setDraft(readAlertRules());
    onOpenChange(next);
  };

  const patchRule = (id: string, patch: Partial<AlertRule>) =>
    setDraft((d) => ({ ...d, rules: d.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
  const removeRule = (id: string) => setDraft((d) => ({ ...d, rules: d.rules.filter((r) => r.id !== id) }));
  const addRule = () => setDraft((d) => ({ ...d, rules: [...d.rules, newAlertRule("cpu", "warning")] }));

  const commit = () => {
    onSave(draft);
    toast.success("Alert rules saved", { important: true });
    onOpenChange(false);
  };

  const testTelegram = async () => {
    setTesting(true);
    try {
      const res = await relayAdminAlert({ severity: "warning", message: "ReignovaX test alert", detail: "Test notification from the alert rules panel." });
      if (res === "sent") toast.success("Test alert relayed to admins", { important: true });
      else toast.error("Relay unavailable — check admin Telegram linking and the admin-notify settings");
    } finally {
      setTesting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChangeWrapped}>
      <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Alert rules</DialogTitle>
          <DialogDescription>
            Thresholds are evaluated in this browser from live node heartbeats and benchmark latency while a panel tab is open.
            Telegram delivery uses the existing admin-notify relay; there is no server-side rule scheduler yet.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={addRule}>
              <Plus className="h-3.5 w-3.5" /> Add rule
            </Button>
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" onClick={() => setDraft(defaultAlertRules())}>
              <RotateCcw className="h-3.5 w-3.5" /> Reset defaults
            </Button>
            <Button size="sm" variant="outline" className="ml-auto h-8 gap-1.5 text-xs" disabled={testing} onClick={() => void testTelegram()}>
              <Send className="h-3.5 w-3.5" /> {testing ? "Sending…" : "Send test"}
            </Button>
          </div>

          {draft.rules.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              No rules yet. Add one to start watching node health.
            </p>
          ) : (
            <ul className="space-y-2">
              {draft.rules.map((rule) => {
                const meta = ALERT_METRIC_META[rule.metric];
                return (
                  <li key={rule.id} className="grid gap-2 rounded-lg border border-border bg-muted/25 p-3 sm:grid-cols-[minmax(0,1fr)_96px_100px_minmax(0,1fr)_auto] sm:items-center">
                    <Select value={rule.metric} onValueChange={(v) => {
                      const nextMeta = ALERT_METRIC_META[v as AlertMetric];
                      patchRule(rule.id, { metric: v as AlertMetric, threshold: nextMeta.defaultThresholds[rule.severity === "critical" ? 1 : 0] });
                    }}>
                      <SelectTrigger className="h-8 text-xs" aria-label="Metric"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {METRICS.map((m) => <SelectItem key={m} value={m} className="text-xs">{ALERT_METRIC_META[m].label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center gap-1">
                      <Input type="number" min={0} step={meta.unit === "min" ? 1 : 5} value={rule.threshold}
                        onChange={(e) => patchRule(rule.id, { threshold: Math.max(0, Number(e.target.value) || 0) })}
                        className="h-8 text-xs tabular-nums" aria-label={`${meta.label} threshold`} />
                      <span className="text-caption text-muted-foreground">{meta.unit}</span>
                    </div>
                    <Select value={rule.severity} onValueChange={(v) => patchRule(rule.id, { severity: v as AlertSeverity })}>
                      <SelectTrigger className="h-8 text-xs" aria-label="Severity"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="warning" className="text-xs">Warning</SelectItem>
                        <SelectItem value="critical" className="text-xs">Critical</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={rule.scope} onValueChange={(v) => patchRule(rule.id, { scope: v })}>
                      <SelectTrigger className="h-8 text-xs" aria-label="Scope"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all" className="text-xs">All nodes</SelectItem>
                        {nodes.filter((n) => !n.deletedAt).map((n) => (
                          <SelectItem key={n.id} value={n.id} className="text-xs">{n.tag || n.ip || n.id}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center justify-end gap-2">
                      <Switch checked={rule.enabled} onCheckedChange={(v) => patchRule(rule.id, { enabled: v })} aria-label={`Enable ${meta.label} rule`} />
                      <Button size="icon" variant="ghost" className="size-8 text-muted-foreground hover:text-destructive" aria-label={`Delete ${meta.label} rule`} onClick={() => removeRule(rule.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="rounded-lg border border-border bg-muted/25 p-3">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <p className="text-xs font-semibold">Quiet hours</p>
              <Switch className="ml-auto" checked={draft.quietHours.enabled}
                onCheckedChange={(v) => setDraft((d) => ({ ...d, quietHours: { ...d.quietHours, enabled: v } }))}
                aria-label="Enable quiet hours" />
            </div>
            <p className="mt-1 text-caption text-muted-foreground">Incidents are still recorded during quiet hours, but toasts, browser notifications and Telegram relays are suppressed.</p>
            {draft.quietHours.enabled && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5">From
                  <Input type="time" value={draft.quietHours.start} className="h-8 w-28 text-xs"
                    onChange={(e) => setDraft((d) => ({ ...d, quietHours: { ...d.quietHours, start: e.target.value } }))} />
                </label>
                <label className="flex items-center gap-1.5">To
                  <Input type="time" value={draft.quietHours.end} className="h-8 w-28 text-xs"
                    onChange={(e) => setDraft((d) => ({ ...d, quietHours: { ...d.quietHours, end: e.target.value } }))} />
                </label>
                <span className="text-caption text-muted-foreground">Local time</span>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
            <label className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1"><strong className="block">Telegram delivery</strong>
                <span className="text-caption text-muted-foreground">Relays new incidents to admins via the admin-notify relay</span></span>
              <Switch checked={draft.telegram} onCheckedChange={(v) => setDraft((d) => ({ ...d, telegram: v }))} aria-label="Telegram delivery" />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1"><strong className="block">Inbox notices</strong>
                <span className="text-caption text-muted-foreground">Add a notification to the inbox when a rule triggers in this tab</span></span>
              <Switch checked={draft.toasts} onCheckedChange={(v) => setDraft((d) => ({ ...d, toasts: v }))} aria-label="Inbox alerts" />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1"><strong className="block">Browser notifications</strong>
                <span className="text-caption text-muted-foreground">Desktop notification while the panel is open (asks permission once)</span></span>
              <Switch checked={draft.browserNotifications} aria-label="Browser notifications"
                onCheckedChange={async (v) => {
                  if (!v) { setDraft((d) => ({ ...d, browserNotifications: false })); return; }
                  if (typeof window !== "undefined" && "Notification" in window) {
                    const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
                    if (perm !== "granted") { toast.error("Browser notifications were blocked"); return; }
                  }
                  setDraft((d) => ({ ...d, browserNotifications: true }));
                }} />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={commit}>Save rules</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
