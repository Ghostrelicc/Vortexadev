import * as React from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface NumberFieldProps
  extends Omit<React.ComponentProps<"input">, "type"> {
  /** Force integer-only validation. Auto-detected from `step` when omitted. */
  integer?: boolean;
  /** Allow blank as valid (treated as unset). Default true. */
  allowEmpty?: boolean;
  /** External error to display (e.g. server-side). */
  errorText?: string;
}

/**
 * Drop-in replacement for `<Input type="number" />` with realtime validation
 * and inline error text. Preserves the native ChangeEvent-based onChange API
 * so existing handlers work unchanged.
 */
export const NumberField = React.forwardRef<HTMLInputElement, NumberFieldProps>(
  ({ className, integer, allowEmpty = true, errorText, min, max, step, onChange, onBlur, ...props }, ref) => {
    const isInt = integer ?? (step === undefined || step === "1" || step === 1);
    const [touched, setTouched] = React.useState(false);
    const [localError, setLocalError] = React.useState<string | null>(null);

    const validate = (raw: string): string | null => {
      if (raw === "" || raw === "-") return allowEmpty ? null : "Required";
      // Allow trailing dot while typing decimals.
      if (!isInt && /^-?\d+\.$/.test(raw)) return null;
      const n = Number(raw);
      if (!Number.isFinite(n)) return "Enter a valid number";
      if (isInt && !Number.isInteger(n)) return "Enter a whole number (integer)";
      if (min !== undefined && n < Number(min)) return `Must be ≥ ${min}`;
      if (max !== undefined && n > Number(max)) return `Must be ≤ ${max}`;
      return null;
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      setLocalError(validate(e.target.value));
      onChange?.(e);
    };
    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      setTouched(true);
      onBlur?.(e);
    };

    const shown = errorText ?? (touched || localError ? localError : null);

    return (
      <div className="w-full">
        <Input
          {...props}
          ref={ref}
          type="number"
          inputMode={isInt ? "numeric" : "decimal"}
          min={min}
          max={max}
          step={step}
          onChange={handleChange}
          onBlur={handleBlur}
          aria-invalid={shown ? true : undefined}
          className={cn(shown && "border-destructive focus-visible:ring-destructive", className)}
        />
        {shown && (
          <p className="mt-1 text-xs text-destructive">{shown}</p>
        )}
      </div>
    );
  },
);
NumberField.displayName = "NumberField";