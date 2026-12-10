import { AlertCircle } from "lucide-react";

/** Inline, per-field validation message. Renders nothing when there is no error. */
export function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p className="mt-1 flex items-start gap-1.5 text-xs text-destructive">
      <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

/**
 * Summary of everything that is still missing/invalid in a form.
 * Shown at the bottom of a dialog so nothing ever fails silently.
 */
export function FormErrorSummary({
  errors,
  title = "Fix these before continuing",
}: {
  errors: Record<string, string>;
  title?: string;
}) {
  const list = Object.entries(errors).filter(([, v]) => !!v);
  if (list.length === 0) return null;
  return (
    <div
      role="alert"
      aria-live="polite"
      className="rounded-lg border border-destructive/40 bg-destructive/10 p-3"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-destructive">
        <AlertCircle className="h-4 w-4" /> {title}
      </div>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-7 text-xs text-destructive/90">
        {list.map(([k, v]) => (
          <li key={k}>{v}</li>
        ))}
      </ul>
    </div>
  );
}

/** Adds a red ring to an input that owns an error. */
export function errorRing(message?: string) {
  return message ? "border-destructive focus-visible:ring-destructive" : "";
}
