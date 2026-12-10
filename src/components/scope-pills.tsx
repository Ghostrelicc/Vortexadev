import { cn } from "@/lib/utils";
import { flagFor, countryName, type NodeRow } from "@/lib/nodes-store";
import { Button } from "@/components/ui/button";
import { Globe2 } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Shared scope selector — identical look & behaviour on Routing, Addresses
 * and Hosts. Selecting a pill only changes the scope, never the layout.
 */
export function ScopePill({
  active,
  onClick,
  label,
  hint,
  hasOverride,
}: {
  active: boolean;
  onClick: () => void;
  label: ReactNode;
  hint?: string;
  hasOverride?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={active}
      onClick={onClick}
      title={hint}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition",
        active
          ? "border-primary/60 bg-primary/15 text-primary"
          : "border-border/60 bg-background/40 text-muted-foreground hover:border-primary/40 hover:text-foreground",
      )}
    >
      {label}
      {hasOverride && !active && (
        <span className="h-1.5 w-1.5 rounded-full bg-warning" title="Has override" />
      )}
    </Button>
  );
}

export function ScopeSelector({
  nodes,
  scope,
  onScope,
  includeGlobal = true,
  globalLabel = "Global default",
  title = "Applies to",
  hasOverride,
}: {
  nodes: NodeRow[];
  /** "" = global scope */
  scope: string;
  onScope: (v: string) => void;
  includeGlobal?: boolean;
  globalLabel?: string;
  title?: string;
  hasOverride?: (nodeId: string) => boolean;
}) {
  return (
    <div className="min-w-0 space-y-3">
      <div className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
        {title}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {includeGlobal && (
          <ScopePill active={scope === ""} onClick={() => onScope("")} label={<><Globe2 className="size-3.5" />{globalLabel}</>} />
        )}
        {nodes.map((n) => (
          <ScopePill
            key={n.id}
            active={scope === n.id}
            onClick={() => onScope(n.id)}
            label={`${flagFor(n.country)} ${n.tag || n.id}`}
            hint={countryName(n.country)}
            hasOverride={hasOverride?.(n.id)}
          />
        ))}
        {nodes.length === 0 && (
          <span className="px-1 text-xs text-muted-foreground">No nodes yet.</span>
        )}
      </div>
    </div>
  );
}
