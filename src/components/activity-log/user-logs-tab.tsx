import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Ban, CalendarX, CreditCard, Database, Globe, LogIn, Pencil, Trash2, UserPlus } from "lucide-react";
import { api, type LogEntry } from "@/lib/api";
import { extractAuditChanges } from "@/lib/audit-diff";
import { FilterBar, LogList } from "./log-list";

const KINDS: { key: string; label: string; test: (a: string) => boolean; icon: typeof UserPlus; tone: string }[] = [
  { key: "created", label: "Created", test: (a) => /creat|add|new/.test(a), icon: UserPlus, tone: "text-success" },
  { key: "expired", label: "Expired", test: (a) => /expir/.test(a), icon: CalendarX, tone: "text-warning" },
  { key: "quota", label: "Data limit", test: (a) => /quota|data/.test(a), icon: Database, tone: "text-warning" },
  { key: "ip", label: "IP limit", test: (a) => /ip|strike/.test(a), icon: Globe, tone: "text-destructive" },
  { key: "suspended", label: "Suspended", test: (a) => /suspend|lock|disable/.test(a), icon: Ban, tone: "text-destructive" },
  { key: "deleted", label: "Deleted", test: (a) => /delet|remov|purge/.test(a), icon: Trash2, tone: "text-destructive" },
  { key: "purchase", label: "Purchases", test: (a) => /pay|plan|purchase|promo|redeem/.test(a), icon: CreditCard, tone: "text-primary" },
  { key: "auth", label: "Admin sign-ins", test: (a) => /login|auth|sign/.test(a), icon: LogIn, tone: "text-muted-foreground" },
  { key: "changed", label: "Changed", test: () => true, icon: Pencil, tone: "text-muted-foreground" },
];
const USER_RE = /account|user|trial|payment|plan|promo|points|referral|auth|login|strike|expir|quota/;
const kindOf = (l: LogEntry) => KINDS.find((k) => k.test(`${l.action} ${l.type}`.toLowerCase()))!;

export function UserLogsTab() {
  const q = useQuery({ queryKey: ["logs", "users"], queryFn: () => api.logs.list(undefined, 1000) });
  const [f, setF] = useState("all");
  const [s, setS] = useState("");
  const all = useMemo(() => (q.data ?? []).filter((l) => USER_RE.test(`${l.action} ${l.type}`.toLowerCase()))
    .sort((a, b) => +new Date(b.ts) - +new Date(a.ts)), [q.data]);
  const rows = all.filter((l) => (f === "all" || kindOf(l).key === f) &&
    (!s || `${l.message} ${l.actor ?? ""} ${l.target ?? ""}`.toLowerCase().includes(s.toLowerCase())));
  return (
    <div className="space-y-3">
      <FilterBar value={f} onChange={setF} search={s} onSearch={setS} placeholder="Search user or message" viewsScope="logs-users"
        filters={[{ key: "all", label: "All", count: all.length }, ...KINDS.map((k) => ({ key: k.key, label: k.label, count: all.filter((l) => kindOf(l).key === k.key).length }))]} />
      <LogList loading={q.isLoading} error={q.isError} empty="No user activity yet."
        rows={rows.map((l) => { const k = kindOf(l); return {
          id: l.id, ts: l.ts, icon: <k.icon className={`h-4 w-4 ${k.tone}`} />, title: l.message || l.action,
          meta: [l.target, l.actor && `by ${l.actor}`].filter(Boolean).join(" · "),
          changes: extractAuditChanges(l),
        }; })} />
    </div>
  );
}
