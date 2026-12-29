import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Download, FileSpreadsheet, Info, Plus, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { api, type Account } from "@/lib/api";
import { useNodes, liveStatus, type NodeRow } from "@/lib/nodes-store";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { downloadBlob, downloadText, safeFilename, toCsv, toMarkdownTable } from "@/lib/export";
import {
  SCHEDULED_REPORTS_EVENT,
  WEEKDAYS,
  createScheduledReport,
  describeNextRun,
  nextRunAt,
  readScheduledReports,
  writeScheduledReports,
  type ReportCadence,
  type ReportFormat,
  type ScheduledReport,
} from "@/lib/scheduled-reports";

const AUTO_RUN_KEY = "ui:scheduled-reports-autorun:v1";

function useScheduledReports() {
  const [list, setList] = useState<ScheduledReport[]>(() => readScheduledReports());
  useEffect(() => {
    const sync = () => setList(readScheduledReports());
    window.addEventListener(SCHEDULED_REPORTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SCHEDULED_REPORTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return list;
}

function accountRows(accounts: Account[]) {
  return accounts.map((a) => ({
    username: a.username,
    protocol: a.protocol,
    status: a.status,
    plan: a.planId ?? "",
    telegramId: a.telegramId ?? "",
    usedBytes: a.usedBytes,
    quotaGb: a.quotaGb,
    ipLimit: a.ipLimit,
    expiresAt: a.expiresAt,
    createdAt: a.createdAt,
  }));
}

const ACCOUNT_COLUMNS = [
  { key: "username", label: "Username" },
  { key: "protocol", label: "Protocol" },
  { key: "status", label: "Status" },
  { key: "plan", label: "Plan" },
  { key: "telegramId", label: "Telegram ID" },
  { key: "usedBytes", label: "Used bytes" },
  { key: "quotaGb", label: "Quota GB" },
  { key: "ipLimit", label: "IP limit" },
  { key: "expiresAt", label: "Expires at" },
  { key: "createdAt", label: "Created at" },
];

function nodeRows(nodes: NodeRow[]) {
  return nodes.map((n) => ({
    id: n.id,
    tag: n.tag ?? "",
    country: n.country ?? "",
    ip: n.ip ?? "",
    status: liveStatus(n),
    version: n.version ?? "",
    trafficUsedBytes: n.trafficUsedBytes ?? 0,
    trafficLimitGiB: n.trafficLimitGiB ?? 0,
  }));
}

const NODE_COLUMNS = [
  { key: "id", label: "Node" },
  { key: "tag", label: "Tag" },
  { key: "country", label: "Country" },
  { key: "ip", label: "IP" },
  { key: "status", label: "Status" },
  { key: "version", label: "Version" },
  { key: "trafficUsedBytes", label: "Traffic used (bytes)" },
  { key: "trafficLimitGiB", label: "Traffic cap (GiB)" },
];

function buildMarkdown(accounts: Account[], nodes: NodeRow[], at = new Date()): string {
  const active = accounts.filter((a) => a.status === "active").length;
  const online = nodes.filter((n) => liveStatus(n) === "online").length;
  const lines = [
    "# Fleet report",
    "",
    `Generated: ${at.toLocaleString()}`,
    "",
    `- Accounts: ${accounts.length} total, ${active} active`,
    `- Nodes: ${online}/${nodes.length} online`,
    "",
    "## Accounts",
    "",
    toMarkdownTable(accountRows(accounts), ACCOUNT_COLUMNS),
    "",
    "## Nodes",
    "",
    toMarkdownTable(nodeRows(nodes), NODE_COLUMNS),
    "",
  ];
  return lines.join("\n");
}

function buildCsv(accounts: Account[]): string {
  return toCsv(accountRows(accounts), ACCOUNT_COLUMNS);
}

function downloadReport(report: ScheduledReport, accounts: Account[], nodes: NodeRow[]): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `${report.name || "fleet-report"}-${stamp}`;
  if (report.format === "csv") {
    const filename = safeFilename(base, "csv");
    downloadText(filename, buildCsv(accounts), "text/csv;charset=utf-8");
    return filename;
  }
  const filename = safeFilename(base, "md");
  downloadBlob(filename, new Blob([buildMarkdown(accounts, nodes)], { type: "text/markdown;charset=utf-8" }));
  return filename;
}

export function ScheduledReportsCard() {
  const accountsQ = useQuery({ queryKey: ["accounts"], queryFn: () => api.accounts.list() });
  const nodes = useNodes();
  const list = useScheduledReports();
  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data]);

  const [name, setName] = useState("");
  const [cadence, setCadence] = useState<ReportCadence>("weekly");
  const [format, setFormat] = useState<ReportFormat>("markdown");
  const [hour, setHour] = useState(9);
  const [weekday, setWeekday] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [autoRun, setAutoRun] = useState(false);

  useEffect(() => {
    try { setAutoRun(window.localStorage.getItem(AUTO_RUN_KEY) === "1"); } catch { /* ignore */ }
  }, []);

  const toggleAutoRun = (next: boolean) => {
    setAutoRun(next);
    try { window.localStorage.setItem(AUTO_RUN_KEY, next ? "1" : "0"); } catch { /* ignore */ }
  };

  const addSchedule = () => {
    const report = createScheduledReport({
      name: name || "Fleet report",
      cadence,
      format,
      hour,
      weekday: cadence === "weekly" ? weekday : undefined,
      dayOfMonth: cadence === "monthly" ? dayOfMonth : undefined,
    });
    writeScheduledReports([...readScheduledReports(), report]);
    setName("");
    toast.success(`Schedule added — next run ${describeNextRun(report)}`, { important: true });
  };

  const removeSchedule = (id: string) => {
    const target = readScheduledReports().find((r) => r.id === id);
    writeScheduledReports(readScheduledReports().filter((r) => r.id !== id));
    if (!target) return;
    toast.success("Schedule removed", {
      action: {
        label: "Undo",
        onClick: () => writeScheduledReports([...readScheduledReports(), target]),
      },
    });
  };

  const toggleEnabled = (id: string, enabled: boolean) => {
    writeScheduledReports(readScheduledReports().map((r) => (r.id === id ? { ...r, enabled } : r)));
  };

  const generateNow = (report: ScheduledReport, auto = false) => {
    const filename = downloadReport(report, accounts, nodes);
    writeScheduledReports(readScheduledReports().map((r) => (r.id === report.id ? { ...r, lastRunAt: Date.now() } : r)));
    toast.success(auto ? "Scheduled report generated" : "Report downloaded", { description: filename , important: true });
  };

  // Auto-run due schedules only while this console tab is open. There is no
  // server-side scheduler, so missed runs wait until the tab is next opened.
  useEffect(() => {
    if (!autoRun || accountsQ.isPending) return;
    const tick = () => {
      const now = Date.now();
      for (const report of readScheduledReports()) {
        if (!report.enabled) continue;
        const due = nextRunAt(report, report.lastRunAt ?? report.createdAt);
        if (due <= now) generateNow(report, true);
      }
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, accountsQ.isPending, accounts, nodes]);

  return (
    <SectionCard
      icon={CalendarClock}
      title="Scheduled reports"
      subtitle="Local report schedules for this browser"
      meta={<Badge variant="outline" className="text-micro font-normal">Browser-local</Badge>}
    >
      <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-caption text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>
          Schedules are saved in this browser only. No server-side scheduler or email/Telegram delivery endpoint exists yet —
          reports download through this console when generated now or while this tab is open.
        </p>
      </div>

      <div className="grid gap-3 rounded-lg border border-border/70 p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="report-name">Report name</Label>
          <Input
            id="report-name"
            className="h-8"
            value={name}
            maxLength={80}
            placeholder="Weekly fleet report"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Cadence</Label>
          <Select value={cadence} onValueChange={(v) => setCadence(v as ReportCadence)}>
            <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Format</Label>
          <Select value={format} onValueChange={(v) => setFormat(v as ReportFormat)}>
            <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="markdown">Markdown (fleet summary)</SelectItem>
              <SelectItem value="csv">CSV (accounts table)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {cadence === "weekly" && (
          <div className="space-y-1.5">
            <Label>Day of week</Label>
            <Select value={String(weekday)} onValueChange={(v) => setWeekday(Number(v))}>
              <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
              <SelectContent>
                {WEEKDAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        {cadence === "monthly" && (
          <div className="space-y-1.5">
            <Label htmlFor="report-dom">Day of month</Label>
            <Input
              id="report-dom"
              type="number"
              min={1}
              max={28}
              className="h-8"
              value={dayOfMonth}
              onChange={(e) => setDayOfMonth(Math.min(28, Math.max(1, Number(e.target.value) || 1)))}
            />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="report-hour">Hour (local, 0–23)</Label>
          <Input
            id="report-hour"
            type="number"
            min={0}
            max={23}
            className="h-8"
            value={hour}
            onChange={(e) => setHour(Math.min(23, Math.max(0, Number(e.target.value) || 0)))}
          />
        </div>
        <div className="flex items-end">
          <Button size="sm" className="h-8 w-full gap-1.5" onClick={addSchedule}>
            <Plus className="h-3.5 w-3.5" /> Add schedule
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2">
        <div>
          <div className="text-xs font-medium">Auto-run due reports while this tab is open</div>
          <div className="text-caption text-muted-foreground">Off by default; downloads still require the browser to allow them.</div>
        </div>
        <Switch checked={autoRun} onCheckedChange={toggleAutoRun} aria-label="Auto-run due reports while this tab is open" />
      </div>

      {list.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-xs text-muted-foreground">
          No report schedules yet. Add one above or use the dashboard export menu for a one-off snapshot.
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border/70">
          {list.map((report) => (
            <li key={report.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-xs font-semibold">{report.name}</span>
                  <Badge variant="outline" className="text-micro capitalize">{report.cadence}</Badge>
                  <Badge variant="secondary" className="text-micro uppercase">{report.format}</Badge>
                </div>
                <div className="text-caption text-muted-foreground">
                  Next: {describeNextRun(report)}
                  {report.lastRunAt ? ` · last generated ${new Date(report.lastRunAt).toLocaleString()}` : ""}
                  {" · "}
                  {report.cadence === "weekly" ? `${WEEKDAYS[report.weekday ?? 1]} ` : report.cadence === "monthly" ? `day ${report.dayOfMonth ?? 1} ` : ""}
                  at {String(report.hour).padStart(2, "0")}:00
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs"
                disabled={accountsQ.isPending}
                onClick={() => generateNow(report)}
              >
                <Download className="h-3.5 w-3.5" /> Generate now
              </Button>
              <Switch
                checked={report.enabled}
                onCheckedChange={(v) => toggleEnabled(report.id, v)}
                aria-label={`${report.enabled ? "Pause" : "Resume"} ${report.name}`}
              />
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                aria-label={`Delete schedule ${report.name}`}
                onClick={() => removeSchedule(report.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
