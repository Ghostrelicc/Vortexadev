// Make account delivery failures visible to the admin.
//
// THE SILENT-FAILURE HALF OF "the account only landed on local-01": the panel
// already computes a precise per-node `PushResult.detail` ("node not paired —
// waiting for handshake", "HTTP 502", "queued for first heartbeat", …), and
// `syncAccountToNodes()` already receives it — but the account screens passed
// no `onDone`, so every one of those strings was thrown away. Creation showed
// "Account created" whether or not a selected node actually got the user, and
// the only trace was the node page's push badge.
//
// This helper is the single place that turns those results into an actionable
// toast. It never recomputes a verdict: it only reports what the server said.

import { toast } from "@/lib/toast";

export interface AccountPushOutcome {
  node?: { id?: string } | undefined;
  result?: {
    nodeId?: string;
    ok?: boolean;
    applied?: boolean;
    mirrored?: boolean;
    detail?: string;
  } | undefined;
}

const labelOf = (entry: AccountPushOutcome): string =>
  String(entry.node?.id || entry.result?.nodeId || "unknown node");

/**
 * Report the outcome of an account push to the admin.
 *
 * • any node that failed        -> error toast naming the node(s) and the reason
 * • saved-for-heartbeat only    -> warning: it is not live on the box yet
 * • everything applied          -> stay quiet, the create/save toast covers it
 */
export function reportAccountPushOutcome(
  username: string,
  outcomes: AccountPushOutcome[],
): void {
  const entries = (outcomes ?? []).filter((entry) => entry && (entry.node || entry.result));
  if (!entries.length) return;

  const failed = entries.filter((entry) => entry.result?.ok !== true);
  const pending = entries.filter(
    (entry) => entry.result?.ok === true && entry.result?.applied !== true,
  );

  const who = username ? `"${username}"` : "the account";

  if (failed.length) {
    toast.error(
      `${who} was not delivered to ${failed.length} selected node${failed.length === 1 ? "" : "s"}`,
      {
        description: failed
          .map((entry) => `${labelOf(entry)}: ${entry.result?.detail || "push failed"}`)
          .join("\n"),
        duration: 15_000,
      },
    );
    return;
  }

  if (pending.length) {
    toast.warning(
      `${who} is queued for ${pending.length} node${pending.length === 1 ? "" : "s"}, not live yet`,
      {
        description: pending
          .map((entry) => `${labelOf(entry)}: ${entry.result?.detail || "saved for next heartbeat"}`)
          .join("\n"),
        duration: 12_000,
      },
    );
  }
}
