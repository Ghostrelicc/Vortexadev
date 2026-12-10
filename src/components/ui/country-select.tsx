import * as React from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { COUNTRIES } from "@/lib/nodes-store";
import { CountryFlag } from "@/components/ui/country-flag";

interface CountrySelectProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

export function CountrySelect({ value, onChange, className }: CountrySelectProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const countries = React.useMemo(
    () => COUNTRIES.map((c) => ({ value: c.code, label: c.name })),
    [],
  );

  // Rendering ~250 rows (each with a flag image) on open made the popover take
  // a visible beat to appear. Filter ourselves and cap the rendered slice.
  const visible = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? countries.filter(
          (c) => c.label.toLowerCase().includes(q) || c.value.toLowerCase().includes(q),
        )
      : countries;
    return list.slice(0, 50);
  }, [countries, query]);

  const selectedCountry = countries.find((c) => c.value === value);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("w-full justify-between font-normal", className)}
        >
          <div className="flex items-center gap-2 truncate">
            {selectedCountry ? (
              <>
                <CountryFlag code={selectedCountry.value} className="h-4 w-6 shrink-0 rounded-sm" />
                <span className="truncate">{selectedCountry.label}</span>
              </>
            ) : (
              "Select country..."
            )}
          </div>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search country..."
            className="h-9"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>No country found.</CommandEmpty>
            <CommandGroup>
              {visible.map((country) => (
                <CommandItem
                  key={country.value}
                  value={country.label}
                  onSelect={() => {
                    onChange(country.value);
                    setOpen(false);
                  }}
                >
                  <div className="flex w-full items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CountryFlag
                        code={country.value}
                        className="h-4 w-6 shrink-0 rounded-sm"
                      />
                      <span>{country.label}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="mono text-[10px] text-muted-foreground opacity-50">
                        {country.value}
                      </span>
                      <Check
                        className={cn(
                          "h-4 w-4",
                          value === country.value ? "opacity-100" : "opacity-0",
                        )}
                      />
                    </div>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
