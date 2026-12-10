// Resetting an account's traffic has to happen in THREE places at once or the
// number never actually moves:
//
//  1. the panel DB row (`usedBytes` -> 0)  — done by api.accounts.resetTraffic,
//  2. the server-side per-node measured ledger — otherwise every screen keeps
//     showing max(panel, measured) and the reset looks like it did nothing,
//  3. every node's local quota ledger — pushed as the `usageResetAt` watermark
//     with the user set, so all nodes zero out and stop blocking the account.
//
// This helper does 2 and 3; the caller does 1 first.

import { listNodes, pushNodeUsers } from "./nodes-store";
import { invalidateFeed } from "./node-feed";
import { sshLoginNames } from "./ssh-login";
import { purgeRequest } from "./usage-purge-request";

export type UsageResetReport = { server: boolean; nodes: number };

export async function resetAccountUsageEverywhere(
  username?: string,
  loginUsername?: string,
  group?: string,
  accountId?: string,
): Promise<UsageResetReport> {
  const base = [username, loginUsername].filter(Boolean) as string[];
  // `grvpn-<name>` is the Linux login the node creates for SSH ONLY. Sending it
  // for a vless/vmess/trojan/shadowsocks reset targeted the wrong identity (and
  // was rejected upstream), so the reset never landed.
  const usernames =
    group === "ssh"
      ? [...new Set([...base, ...base.flatMap((n) => sshLoginNames(n, accountId))])]
      : [...new Set(base)];
  let server = false;
  if (usernames.length || accountId) {
    try {
      const res = await purgeRequest({
        usernames,
        group,
        mode: "reset",
        accountIds: accountId ? [accountId] : [],
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
      server = res.ok && !!j.ok;
      invalidateFeed();
    } catch {
      server = false;
    }
  }


  // Re-push so every node picks up the new reset watermark immediately instead
  // of waiting for its next scheduled sync.
  let nodes = 0;
  try {
    // All nodes at once: sequentially this waited out every node's round trip
    // (and every unreachable node's full timeout) before touching the next.
    const { mapNodesParallel } = await import("./node-cache");
    const results = await mapNodesParallel(
      listNodes(),
      async (node) => {
        await pushNodeUsers(node);
        return true;
      },
      { timeoutMs: 20_000, label: "usage-reset push", fallback: () => false },
    );
    nodes = results.filter(Boolean).length;
  } catch {
    /* node list unavailable */
  }
  return { server, nodes };
}
