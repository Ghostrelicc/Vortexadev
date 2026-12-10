import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type LogRow = { id: string; ts: string; icon: ReactNode; title: ReactNode; meta?: ReactNode; right?: ReactNode };

export function FilterBar({ filters, value, onChange, search, onSearch, placeholder }: {
  filters: { key: string; label: string; count: number }[];
  value: string; onChange: (k: string) => void;
  search: string; onSearch: (s: string) => void; placeholder: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {filters.map((f) => (
        <button key={f.key} onClick={() => onChange(f.key)}
          className={cn("rounded-full border px-3 py-1 text-xs transition-colors",
            value === f.key ? "border-primary/50 bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
          {f.label} <span className="mono ml-1 opacity-70">{f.count}</span>
        </button>
      ))}
      <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder={placeholder} className="ml-auto h-8 w-full sm:w-60" />
    </div>
  );
}

export function LogList({ rows, loading, error, empty }: { rows: LogRow[]; loading?: boolean; error?: boolean; empty: string }) {
  const [limit, setLimit] = useState(50);
  if (loading) return <div className="panel p-8 text-center text-sm text-muted-foreground">Loading…</div>;
  if (error) return <div className="panel p-8 text-center text-sm text-muted-foreground">Couldn't load logs.</div>;
  if (!rows.length) return <div className="panel p-8 text-center text-sm text-muted-foreground">{empty}</div>;
  const groups = new Map<string, LogRow[]>();
  for (const r of rows.slice(0, limit)) {
    const d = new Date(r.ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    groups.set(d, [...(groups.get(d) ?? []), r]);
  }
  return (
    <div className="space-y-4">
      {[...groups].map(([day, list]) => (
        <section key={day} className="panel overflow-hidden">
          <div className="stat-label border-b border-border px-4 py-2">{day}</div>
          <ul className="divide-y divide-border">
            {list.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-2.5">
                <div className="mt-0.5 shrink-0">{r.icon}</div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs">{r.title}</div>
                  {r.meta && <div className="mono mt-0.5 truncate text-[10px] text-muted-foreground">{r.meta}</div>}
                </div>
                {r.right}
                <span className="mono shrink-0 text-[10px] text-muted-foreground">
                  {new Date(r.ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {rows.length > limit && (
        <div className="text-center"><Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>Show more</Button></div>
      )}
    </div>
  );
}
