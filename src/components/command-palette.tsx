import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";

export type PaletteItem = {
  id?: string;
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Right-aligned secondary text (a path, protocol, node address). */
  hint?: string;
  /** Entity items navigate with params, so they supply their own handler. */
  onSelect?: () => void;
};
export type PaletteGroup = { label: string; items: PaletteItem[] };

/**
 * Global ⌘K / Ctrl+K navigator. One implementation — pages must not build
 * their own search-to-navigate affordance.
 */
export function CommandPalette({
  groups,
  onSearch,
  open,
  onOpenChange,
}: {
  groups: PaletteGroup[];
  onSearch?: (value: string) => void;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput onValueChange={onSearch} maxLength={80} placeholder="Search pages, accounts and nodes…" />
      <CommandList>
        <CommandEmpty>No matches.</CommandEmpty>
        {groups.map((g, i) => (
          <div key={g.label + i}>
            {i > 0 && <CommandSeparator />}
            <CommandGroup heading={g.label}>
              {g.items.map((item) => (
                <CommandItem
                  key={item.id ?? item.to}
                  value={`${g.label} ${item.label} ${item.to} ${item.hint ?? ""} ${item.id ?? ""}`}
                  onSelect={() => {
                    onOpenChange(false);
                    if (item.onSelect) item.onSelect();
                    else navigate({ to: item.to });
                  }}
                >
                  <item.icon className="mr-2 h-4 w-4 text-muted-foreground" />
                  <span className="text-xs">{item.label}</span>
                  <span className="mono ml-auto truncate text-[10px] text-muted-foreground/70">{item.hint ?? item.to}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </div>
        ))}
      </CommandList>
    </CommandDialog>
  );
}

/** Small hook so the shell owns a single piece of palette state. */
export function useCommandPalette() {
  const [open, setOpen] = useState(false);
  return { open, setOpen };
}
