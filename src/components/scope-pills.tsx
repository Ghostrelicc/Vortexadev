import { CountryFlag } from "@/components/ui/country-flag";
import { cn } from "@/lib/utils";
import { flagFor, countryName, type NodeRow } from "@/lib/nodes-store";
import { Button } from "@/components/ui/button";
import { Check, ChevronsUpDown, Globe2, Server } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";

export function ProfileScopePicker({ nodes, scope, onScope, includeGlobal = true, compact = false }: {
  nodes: NodeRow[]; scope: string; onScope: (value: string) => void; includeGlobal?: boolean; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = nodes.find((node) => node.id === scope);
  const choose = (value: string) => {
    onScope(value);
    setOpen(false);
  };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" aria-label={includeGlobal ? "Choose profile scope" : "Choose a node"} aria-expanded={open}
        className={cn(
          "justify-start text-left",
          compact
            ? "h-9 w-full gap-2 px-2.5 sm:w-auto sm:min-w-[190px] sm:max-w-[280px]"
            : "h-auto min-h-14 w-full gap-3 px-3 py-2 sm:w-80",
        )}>
        <span className={cn("grid shrink-0 place-items-center rounded-md bg-primary/10 text-primary", compact ? "size-6" : "size-8")}>
          {selected || !includeGlobal
            ? <Server className={compact ? "size-3.5" : "size-4"} />
            : <Globe2 className={compact ? "size-3.5" : "size-4"} />}
        </span>
        {compact ? (
          <span className="min-w-0 flex-1 truncate text-body-sm font-medium">
            {selected?.tag || selected?.id || (includeGlobal ? "Global profiles" : "Choose a node")}
          </span>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{selected?.tag || selected?.id || (includeGlobal ? "Global profiles" : "Choose a node")}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">{selected ? selected.vpnDomain || selected.id : includeGlobal ? "Defaults shared across nodes" : "Select a certificate destination"}</span>
          </span>
        )}
        <ChevronsUpDown className={cn("shrink-0 text-muted-foreground", compact ? "size-3.5" : "size-4")} />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
      <Command>
        <CommandInput placeholder="Search nodes or domains" />
        <CommandList>
          <CommandEmpty>No matching nodes.</CommandEmpty>
          {includeGlobal && <CommandGroup heading="Scope">
            <CommandItem value="global profiles fleet default" onSelect={() => choose("")}>
              <Globe2 className="size-4" /> Global profiles
              {!scope && <Check className="ml-auto size-4 text-primary" />}
            </CommandItem>
          </CommandGroup>}
          <CommandGroup heading="Nodes">
            {nodes.map((node) => <CommandItem key={node.id}
              value={[node.id, node.tag, node.vpnDomain, node.country].filter(Boolean).join(" ")}
              onSelect={() => choose(node.id)}>
              <span><CountryFlag code={node.country} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{node.tag || node.id}</span>
                <span className="block truncate text-xs text-muted-foreground">{node.vpnDomain || node.id}</span>
              </span>
              {scope === node.id && <Check className="size-4 text-primary" />}
            </CommandItem>)}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}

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
      <div className="mb-1.5 px-1 text-caption font-medium text-muted-foreground">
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
