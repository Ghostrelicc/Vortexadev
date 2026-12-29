import { useEffect, useRef, useState } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Props = Omit<React.ComponentProps<typeof Button>, "value"> & {
  text: string | (() => string | Promise<string>);
  label?: string;
  copiedLabel?: string;
  iconOnly?: boolean;
  showIcon?: boolean;
  /** How long the copied state stays visible (ms). */
  feedbackMs?: number;
  /** Toast shown on copy. Defaults to the copied label. Pass null to silence. */
  toastMessage?: string | null;
};

export function CopyButton({
  text,
  label = "Copy",
  copiedLabel = "Copied!",
  iconOnly = false,
  showIcon = true,
  feedbackMs = 2500,
  toastMessage,
  className,
  onClick,
  disabled,
  ...rest
}: Props) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handle = async (e: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(e);
    if (busy || copied) return;
    setBusy(true);
    try {
      const resolved = typeof text === "function" ? await text() : text;
      const value = resolved ?? "";
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        // Fallback for non-secure contexts / older browsers.
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (toastMessage !== null) {
        toast.success(toastMessage ?? copiedLabel, { duration: feedbackMs, important: true });
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), feedbackMs);
    } catch {
      toast.error("Could not copy to clipboard");
    } finally {
      setBusy(false);
    }
  };

  const Icon = copied ? Check : Copy;
  return (
    <Button
      {...rest}
      onClick={handle}
      disabled={disabled || copied}
      aria-live="polite"
      title={copied ? copiedLabel : (rest.title ?? (iconOnly ? label : undefined))}
      className={cn(
        "relative transition-all duration-200",
        copied && "scale-[1.03] bg-success/15 text-success border-success/40 hover:bg-success/15",
        className,
      )}
    >
      {showIcon && <Icon className={cn("h-3.5 w-3.5 transition-transform", !iconOnly && "mr-1.5", copied && "scale-110")} />}
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
      {iconOnly && copied && (
        <span className="pointer-events-none absolute -top-7 left-1/2 z-30 -translate-x-1/2 rounded-md border border-success/40 bg-success/15 px-1.5 py-0.5 text-xs font-medium text-success shadow-sm">
          {copiedLabel}
        </span>
      )}
    </Button>
  );
}
