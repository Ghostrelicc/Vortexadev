import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** Step indicator for multi-step dialogs. Every step stays mounted (hidden
 *  with CSS) so field values survive moving back and forth. */
export function DialogSteps({
  steps,
  current,
  onSelect,
  errorSteps = [],
}: {
  steps: string[];
  current: number;
  onSelect: (i: number) => void;
  errorSteps?: number[];
}) {
  return (
    <ol className="flex items-center gap-1.5" aria-label="Steps">
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        const bad = errorSteps.includes(i);
        return (
          <li key={label} className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelect(i)}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors",
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border/60 text-muted-foreground hover:border-border hover:text-foreground",
                bad && "border-destructive text-destructive",
              )}
            >
              <span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold",
                  active || done ? "border-primary bg-primary text-primary-foreground" : "border-border",
                  bad && "border-destructive bg-destructive text-destructive-foreground",
                )}
              >
                {done && !bad ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              <span className="truncate font-medium">{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
