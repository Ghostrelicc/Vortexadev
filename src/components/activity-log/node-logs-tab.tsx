import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info, Server, XCircle } from "lucide-react";
import { api, type LogEntry } from "@/lib/api";
import { extractAuditChanges } from "@/lib/audit-diff";
import { FilterBar, LogList } from "./log-list";

const lvl = (l: LogEntry) => /err|crit|fail/.test(l.level) ? "error" : /warn/.test(l.level) ? "warn" : "info";

export function NodeLogsTab() {
  const q = useQuery({ queryKey: ["logs", "nodes"], queryFn: () => api.logs.list(undefined, 1000) });
  const [f, setF] = useState("all");
  const [s, setS] = useState("");
  const all = useMemo(() => (q.data ?? []).filter((l) => /node|service|xray|ssh|nginx|agent|push|sync/.test(`${l.action} ${l.type} ${l.target ?? ""}`.toLowerCase()))
    .sort((a, b) => +new Date(b.ts) - +new Date(a.ts)), [q.data]);
  const rows = all.filter((l) => (f === "all" || lvl(l) === f) &&
    (!s || `${l.message} ${l.target ?? ""}`.toLowerCase().includes(s.toLowerCase())));
  const c = (k: string) => all.filter((l) => lvl(l) === k).length;
  return (
    <div className="space-y-3">
      <FilterBar value={f} onChange={setF} search={s} onSearch={setS} placeholder="Search node or message" viewsScope="logs-nodes"
        filters={[{ key: "all", label: "All", count: all.length }, { key: "error", label: "Errors", count: c("error") },
          { key: "warn", label: "Warnings", count: c("warn") }, { key: "info", label: "Info", count: c("info") }]} />
      <LogList loading={q.isLoading} error={q.isError} empty="No node activity yet."
        rows={rows.map((l) => {
          const k = lvl(l);
          const icon = k === "error" ? <XCircle className="h-4 w-4 text-destructive" /> : k === "warn" ? <AlertTriangle className="h-4 w-4 text-warning" />
            : l.target ? <Server className="h-4 w-4 text-primary" /> : <Info className="h-4 w-4 text-muted-foreground" />;
          return { id: l.id, ts: l.ts, icon, title: l.message || l.action, meta: [l.target, l.action, l.actor].filter(Boolean).join(" · "), changes: extractAuditChanges(l) };
        })} />
    </div>
  );
}
