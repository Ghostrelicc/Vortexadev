import { useMemo, useRef, useState } from "react";
import { ChevronDown, Lock, LockOpen } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { NodeDomainOption } from "@/lib/node-host-entries-store";

export function DomainCombobox({
  value,
  onChange,
  options,
  placeholder,
  className,
  inputClassName,
}: {
  value: string;
  onChange: (v: string) => void;
  options: NodeDomainOption[];
  placeholder?: string;
  className?: string;
  inputClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const q = value.trim().toLowerCase();
  const filtered = useMemo(
    () => (q && !options.some((o) => o.domain === q) ? options.filter((o) => o.domain.includes(q)) : options),
    [options, q],
  );
  const current = options.find((o) => o.domain === q);
  const isCustom = !!q && !current;

  return (
    <div className={cn("relative min-w-0", className)}>
      <div className="relative">
        <Input
          value={value}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            blurTimer.current = setTimeout(() => setOpen(false), 120);
          }}
          className={cn("pr-24 font-mono", inputClassName)}
          aria-autocomplete="list"
          role="combobox"
          aria-expanded={open}
        />
        <div className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1">
          {current ? (
            <TlsBadge tls={current.tls} />
          ) : isCustom ? (
            <Badge variant="outline" className="text-micro">custom</Badge>
          ) : null}
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </div>
      </div>
      {open && filtered.length > 0 && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1 max-h-64 overflow-auto rounded-md border border-border bg-popover p-1 shadow-[var(--elevation-2)]"
          onMouseDown={() => {
            if (blurTimer.current) clearTimeout(blurTimer.current);
          }}
        >
          {filtered.map((o) => (
            <button
              key={o.domain}
              type="button"
              role="option"
              aria-selected={o.domain === q}
              onClick={() => {
                onChange(o.domain);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent",
                o.domain === q && "bg-accent",
              )}
            >
              <span className="truncate font-mono">{o.domain}</span>
              <span className="flex shrink-0 items-center gap-1">
                {o.source === "root" && <Badge variant="outline" className="text-micro">root</Badge>}
                <TlsBadge tls={o.tls} />
              </span>
            </button>
          ))}
          {isCustom && (
            <div className="px-2 py-1.5 text-caption text-muted-foreground">
              Custom domain — TLS uses this node's default certificate, SNI stays this domain.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function TlsBadge({ tls }: { tls: boolean }) {
  return tls ? (
    <Badge variant="secondary" className="gap-1 text-micro">
      <Lock className="h-2.5 w-2.5" /> TLS
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1 text-micro">
      <LockOpen className="h-2.5 w-2.5" /> non-TLS
    </Badge>
  );
}
