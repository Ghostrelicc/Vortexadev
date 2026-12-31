import { useState, type ReactNode } from "react";
import { Rows3, Rows4 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SavedViewsMenu } from "@/components/saved-views";
import { setDensity, useUiPrefs } from "@/lib/ui-prefs";
import { cn } from "@/lib/utils";
import { formatAuditValue, type AuditChange } from "@/lib/audit-diff";

export type LogRow = { id: string; ts: string; icon: ReactNode; title: ReactNode; meta?: ReactNode; right?: ReactNode; changes?: AuditChange[] };

export function FilterBar({
  filters,
  value,
  onChange,
  search,
  onSearch,
  placeholder,
  viewsScope,
}: {
  filters: { key: string; label: string; count: number }[];
  value: string;
  onChange: (k: string) => void;
  search: string;
  onSearch: (s: string) => void;
  placeholder: string;
  /** Enables saved views for this log tab, e.g. "logs-users". */
  viewsScope?: string;
}) {
  const prefs = useUiPrefs();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Log filters">
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={value === f.key}
            onClick={() => onChange(f.key)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
              value === f.key
                ? "border-border bg-secondary font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {f.label} <span className="font-mono text-micro opacity-70">{f.count}</span>
          </button>
        ))}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-8 w-full sm:w-56"
        />
        {viewsScope && (
          <SavedViewsMenu
            scope={viewsScope}
            current={{ f: value, s: search }}
            onApply={(v) => {
              onChange(v.f);
              onSearch(v.s);
            }}
          />
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          aria-pressed={prefs.density === "compact"}
          title={prefs.density === "compact" ? "Comfortable density" : "Compact density"}
          onClick={() => setDensity(prefs.density === "compact" ? "comfortable" : "compact")}
        >
          {prefs.density === "compact" ? <Rows4 className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{prefs.density === "compact" ? "Comfortable" : "Compact"}</span>
        </Button>
      </div>
    </div>
  );
}

export function LogList({
  rows,
  loading,
  error,
  empty,
}: {
  rows: LogRow[];
  loading?: boolean;
  error?: boolean;
  empty: string;
}) {
  const [limit, setLimit] = useState(50);
  if (loading) {
    return (
      <div className="panel space-y-2 p-4">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-9 animate-pulse rounded-md bg-muted/50" />
        ))}
      </div>
    );
  }
  if (error) return <div className="panel p-8 text-center text-sm text-muted-foreground">Couldn't load logs.</div>;
  if (!rows.length) return <div className="panel p-8 text-center text-sm text-muted-foreground">{empty}</div>;

  const groups = new Map<string, LogRow[]>();
  for (const r of rows.slice(0, limit)) {
    const d = new Date(r.ts).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    groups.set(d, [...(groups.get(d) ?? []), r]);
  }

  return (
    <div className="space-y-3">
      <div className="panel operator-table-wrap">
        <table className="operator-table w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="w-[92px] py-2 pl-4 pr-2 font-medium">Time</th>
              <th className="px-2 py-2 font-medium">Event</th>
              <th className="w-[120px] py-2 pr-4 text-right font-medium">Details</th>
            </tr>
          </thead>
          <tbody>
            {[...groups].map(([day, list]) => [
              <tr key={`day-${day}`} className="border-t border-border bg-muted/30">
                <td colSpan={3} className="px-4 py-1.5 text-caption font-medium text-muted-foreground">
                  {day}
                </td>
              </tr>,
              ...list.map((r) => (
                <tr key={r.id} className="border-t border-border/70">
                  <td className="whitespace-nowrap py-2 pl-4 pr-2 align-top font-mono text-micro leading-5 tabular-nums text-muted-foreground">
                    {new Date(r.ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-5 shrink-0 items-center">{r.icon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs leading-5 text-foreground">{r.title}</div>
                        {r.meta && (
                          <div className="mt-0.5 truncate font-mono text-micro leading-4 text-muted-foreground">{r.meta}</div>
                        )}
                        {r.changes && r.changes.length > 0 && (
                          <details className="mt-1.5 text-caption">
                            <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                              View changes ({r.changes.length})
                            </summary>
                            <div className="mt-1.5 space-y-1 rounded-md border border-border/70 bg-muted/25 p-2">
                              {r.changes.map((c) => (
                                <div key={c.field} className="grid gap-1 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)] sm:items-start">
                                  <span className="truncate font-mono text-micro font-medium text-foreground">{c.field}</span>
                                  <span className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-micro">
                                    <span className="max-w-full truncate rounded bg-destructive/10 px-1.5 py-0.5 text-destructive" title={formatAuditValue(c.before)}>
                                      {formatAuditValue(c.before)}
                                    </span>
                                    <span aria-hidden className="text-muted-foreground">→</span>
                                    <span className="max-w-full truncate rounded bg-success/10 px-1.5 py-0.5 text-success" title={formatAuditValue(c.after)}>
                                      {formatAuditValue(c.after)}
                                    </span>
                                  </span>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-4 text-right align-top leading-5">{r.right}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div className="text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}
