import { Loader2, RotateCw } from "lucide-react";
import { usePanelRestartWatcher } from "@/hooks/use-panel-restart-watcher";
import { forceReload } from "@/lib/chunk-recovery";

/**
 * Shared banner used whenever the panel backend is temporarily unreachable
 * (restarting, applying an update, or the computer's network just changed).
 * Purely informational — it never blocks the UI, and disappears on its own the
 * instant the API answers again. After a short while it also offers a reload.
 */
export function PanelStatusOverlay() {
  const { restarting, offerReload } = usePanelRestartWatcher();
  if (!restarting) return null;
  return (
    <div className="fixed inset-x-0 top-0 z-[100] flex justify-center px-4 pt-3 pointer-events-none">
      <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2.5 text-sm font-medium text-warning elev-2 backdrop-blur-md">
        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        <span>Reconnecting…</span>
        {offerReload && (
          <button
            type="button"
            onClick={() => forceReload()}
            className="ml-2 inline-flex items-center gap-1 rounded-md border border-warning/40 px-2 py-0.5 text-xs font-semibold hover:bg-warning/15"
          >
            <RotateCw className="h-3 w-3" />
            Reload
          </button>
        )}
      </div>
    </div>
  );
}
