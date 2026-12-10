import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";

/** Friendly inline error with a retry action — used both for full-page route
 * errors and smaller in-page fetch failures. */
export function ErrorState({
  title = "Something went wrong",
  message,
  onRetry,
  retryLabel = "Retry",
  className,
  children,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className={cn("mx-auto max-w-xl border-border/60 bg-card/60 p-6 backdrop-blur", className)}>
      <div className="flex items-center gap-2 text-warning">
        <AlertTriangle className="h-4 w-4" />
        <span className="text-sm font-semibold">{title}</span>
      </div>
      {message && <p className="mt-3 break-words text-sm text-muted-foreground">{message}</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        {onRetry && (
          <Button size="sm" onClick={onRetry}>
            <RotateCcw className="mr-2 h-3.5 w-3.5" />
            {retryLabel}
          </Button>
        )}
        {children}
      </div>
    </Card>
  );
}
