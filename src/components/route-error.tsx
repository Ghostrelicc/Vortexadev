import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Home, RotateCcw } from "lucide-react";
import {
  forceReload,
  isStaleChunkError,
  recoverFromStaleChunk,
  recoveryExhausted,
} from "@/lib/chunk-recovery";
import { ErrorState } from "@/components/error-state";

/** Global fallback so a render error never leaves an all-black page.
 *
 *  Stale-deploy errors used to show "Reloading the latest version…" forever —
 *  even after automatic recovery had given up — trapping the user on a message
 *  that would never resolve. Now the reloading state is only shown while a
 *  reload is genuinely in flight; once recovery is exhausted (or the error was
 *  never a stale chunk to begin with) the user gets an honest message and real
 *  controls: a hard cache-busting reload and an escape to the dashboard. */
export function RouteError({ error, reset }: { error: unknown; reset?: () => void }) {
  const router = useRouter();
  const stale = isStaleChunkError(error);
  // Optimistic: if this is a stale error and we haven't burned the attempt cap,
  // a reload is about to start — render the progress state immediately so we
  // don't flash the error card first. The effect confirms with the real result.
  const [reloading, setReloading] = useState(() => stale && !recoveryExhausted());

  useEffect(() => {
    setReloading(stale ? recoverFromStaleChunk(error) : false);
  }, [stale, error]);

  // A reload is genuinely happening: calm progress, not an error card. The
  // manual fallback covers the case where the navigation itself stalls (e.g. a
  // proxy that keeps serving the stale document).
  if (stale && reloading) {
    return (
      <div className="grid min-h-[60vh] place-items-center p-4">
        <div className="flex max-w-sm flex-col items-center text-center">
          <div className="mb-4 h-8 w-8 animate-spin rounded-full border-2 border-primary/30 border-t-primary motion-reduce:animate-none" />
          <p className="text-sm font-medium text-foreground">Updating to the latest version…</p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            The panel was updated on the server. Refreshing now.
          </p>
          <Button
            size="sm"
            variant="ghost"
            className="mt-4 text-muted-foreground"
            onClick={forceReload}
          >
            <RotateCcw className="mr-2 h-3.5 w-3.5" />
            Taking too long? Reload now
          </Button>
        </div>
      </div>
    );
  }

  // Either a non-stale runtime error, or a stale error whose automatic recovery
  // is exhausted. Be honest about which, and hand over real controls.
  const message = stale
    ? "This page was updated on the server, but it couldn't refresh automatically. Reload to load the latest version."
    : (error as Error)?.message ||
      (typeof error === "string" ? error : "") ||
      "Something went wrong while rendering this page.";

  return (
    <div className="p-4">
      <ErrorState
        title={stale ? "Update available" : "This page hit an error"}
        message={message}
        retryLabel={stale ? "Reload now" : "Retry"}
        onRetry={
          stale
            ? forceReload
            : () => {
                void router.invalidate();
                reset?.();
              }
        }
      >
        {!stale && (
          <Button size="sm" variant="outline" onClick={forceReload}>
            <RotateCcw className="mr-2 h-3.5 w-3.5" />
            Hard reload
          </Button>
        )}
        <Button size="sm" variant="outline" asChild>
          <Link to="/">
            <Home className="mr-2 h-3.5 w-3.5" />
            Dashboard
          </Link>
        </Button>
      </ErrorState>
    </div>
  );
}
