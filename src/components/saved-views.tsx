import { useEffect, useState } from "react";
import { Bookmark, Check, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type SavedView<T> = { id: string; name: string; state: T };

function storageKey(scope: string) {
  return `ui:saved-views:${scope}`;
}

function readViews<T>(scope: string): SavedView<T>[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(storageKey(scope));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((v) => v && typeof v.id === "string" && typeof v.name === "string" && "state" in v)
      : [];
  } catch {
    return [];
  }
}

/**
 * Persisted operator views for a table or list. The scope should be stable per
 * page (e.g. "accounts"); state must be plain JSON (filters, sort, columns).
 */
export function useSavedViews<T>(scope: string) {
  const [views, setViews] = useState<SavedView<T>[]>([]);

  useEffect(() => {
    setViews(readViews<T>(scope));
    const sync = () => setViews(readViews<T>(scope));
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [scope]);

  const persist = (next: SavedView<T>[]) => {
    setViews(next);
    try { localStorage.setItem(storageKey(scope), JSON.stringify(next)); } catch { /* quota/private */ }
  };

  const save = (name: string, state: T) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = [
      ...views.filter((v) => v.name.toLowerCase() !== trimmed.toLowerCase()),
      { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: trimmed, state },
    ];
    persist(next);
  };

  const remove = (id: string) => persist(views.filter((v) => v.id !== id));

  return { views, save, remove };
}

export function SavedViewsMenu<T>({
  scope,
  current,
  onApply,
  className,
}: {
  scope: string;
  current: T;
  onApply: (state: T) => void;
  className?: string;
}) {
  const { views, save, remove } = useSavedViews<T>(scope);
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);

  const submit = () => {
    if (!name.trim()) return;
    save(name, current);
    setName("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn("h-8 gap-1.5", className)}>
          <Bookmark className="h-3.5 w-3.5" />
          Views
          {views.length > 0 && <span className="mono text-[10px] text-muted-foreground">{views.length}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <div className="border-b border-border px-3 py-2.5">
          <div className="text-xs font-semibold text-foreground">Saved views</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">Filters and layout for this list</div>
        </div>
        <div className="max-h-56 overflow-y-auto p-1.5">
          {views.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">No saved views yet.</p>
          ) : (
            views.map((view) => (
              <div key={view.id} className="group flex items-center gap-1 rounded-md hover:bg-muted/60">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs text-foreground"
                  onClick={() => { onApply(view.state); setOpen(false); }}
                >
                  <Check className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
                  <span className="truncate">{view.name}</span>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="h-7 w-7 shrink-0 text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100"
                  aria-label={`Delete saved view ${view.name}`}
                  onClick={() => remove(view.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))
          )}
        </div>
        <div className="flex items-center gap-1.5 border-t border-border p-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
            placeholder="Save current view as…"
            className="h-8 text-xs"
            maxLength={40}
          />
          <Button type="button" size="icon-sm" className="h-8 w-8 shrink-0" disabled={!name.trim()} onClick={submit} aria-label="Save view">
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
