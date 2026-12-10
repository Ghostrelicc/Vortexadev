// Deleting a user must wipe them from EVERY place at once: the panel database,
// every node's live service config (Xray / SSH / ZIVPN), and the panel-local
// stores that key data by account id or username.
//
// The node agents rebuild their user set from the panel's current account list
// on every `users.apply`, so re-pushing after the DB delete is what actually
// removes the user's credentials from the running services.

import { listNodes, pushNodeUsers } from "./nodes-store";
import { clearScope } from "./account-node-scope-store";
import { clearOutboundScope } from "./account-outbound-store";
import { listAliases, saveAliases } from "./address-aliases-store";
import { invalidateFeed } from "./node-feed";
import { clearActivity } from "./user-activity-store";
import { sshLoginNames } from "./ssh-login";
import { purgeRequest } from "./usage-purge-request";

export type PurgeReport = {
  nodes: { id: string; ok: boolean; detail: string }[];
  localCleared: string[];
  server: { ok: boolean; detail: string; archivedBytes: number };
};

/** Server-side wipe: drop the user out of every node's ledger and the online
 *  lists. The bytes they already moved are folded into the fleet archive, so
 *  combined and per-protocol usage totals stay exactly where they were. */
async function purgeServer(
  username: string | undefined,
  loginUsername: string | undefined,
  group: string | undefined,
  accountId?: string,
): Promise<PurgeReport["server"]> {
  const base = [username, loginUsername].filter(Boolean) as string[];
  // `grvpn-<name>` is the Linux login the node creates for SSH and NOTHING
  // else. Xray (vless/vmess/trojan/shadowsocks) and ZIVPN identities are the
  // plain username, so never send the prefixed name on those planes.
  const usernames =
    group === "ssh"
      ? [...new Set([...base, ...base.flatMap((n) => sshLoginNames(n, accountId))])]
      : [...new Set(base)];
  if (!usernames.length && !accountId) return { ok: true, detail: "no username", archivedBytes: 0 };
  try {
    // `accountIds` is the authoritative identity: the server clears every
    // ledger row keyed by the account id, so a recreated username can never
    // inherit the deleted account's bytes even if a name variant is missed.
    const res = await purgeRequest({ usernames, group, accountIds: accountId ? [accountId] : [] });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; archivedBytes?: number };
    invalidateFeed();
    if (!res.ok || !j.ok) return { ok: false, detail: j.error || `HTTP ${res.status}`, archivedBytes: 0 };
    return { ok: true, detail: "server state cleared", archivedBytes: Number(j.archivedBytes ?? 0) };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "network error", archivedBytes: 0 };
  }
}

/** Drop every panel-local record tied to this account. */
function purgeLocal(accountId: string, username?: string, loginUsername?: string, protocol?: string): string[] {
  const cleared: string[] = [];
  try { clearScope(accountId); cleared.push("node scope"); } catch { /* noop */ }
  // Per-account outbound routing is keyed by account id and used to survive a
  // delete, so a recreated account inherited the old routing rules.
  try {
    let outboundTouched = false;
    if (clearOutboundScope(accountId)) outboundTouched = true;
    if (outboundTouched) cleared.push("outbound scope");
  } catch { /* noop */ }
  try {
    const rows = listAliases();
    const ids = new Set([accountId]);
    let touched = false;
    const next: typeof rows = [];
    for (const r of rows) {
      if (!r.accountIds.some((a) => ids.has(a))) { next.push(r); continue; }
      touched = true;
      const accountIds = r.accountIds.filter((a) => !ids.has(a));
      // An alias that existed only for this user disappears with them.
      if (accountIds.length === 0 && !r.isDefault) continue;
      next.push({ ...r, accountIds });
    }
    if (touched) { saveAliases(next); cleared.push("host aliases"); }
  } catch { /* noop */ }

  const base = [username, loginUsername].filter(Boolean) as string[];
  // SSH-only identity — see purgeServer.
  const names =
    protocol === "ssh"
      ? [...new Set([...base, ...base.flatMap((n) => sshLoginNames(n, accountId))])]
      : [...new Set(base)];
  if (names.length && typeof window !== "undefined") {
    try {
      let activityTouched = false;
      for (const n of names) if (clearActivity(n)) activityTouched = true;
      if (activityTouched) cleared.push("activity cache");
    } catch { /* noop */ }
    try {
      if (clearPresenceFor(names)) cleared.push("presence");
    } catch { /* noop */ }

    // Usernames signalled in the last per-node push status.
    try {
      const raw = localStorage.getItem("grvpn.node-push-status.v1");
      if (raw) {
        const map = JSON.parse(raw) as Record<string, { usernames?: string[] }>;
        let touched = false;
        for (const key of Object.keys(map)) {
          const list = map[key]?.usernames;
          if (!Array.isArray(list) || !list.some((u) => names.includes(u))) continue;
          map[key] = { ...map[key], usernames: list.filter((u) => !names.includes(u)) };
          touched = true;
        }
        if (touched) {
          localStorage.setItem("grvpn.node-push-status.v1", JSON.stringify(map));
          cleared.push("push status");
        }
      }
    } catch { /* noop */ }
  }
  return cleared;
}

/**
 * Purge an account from every node at the same time.
 * Call AFTER the account row is deleted in the database so the re-push carries
 * the post-delete user list. All nodes are pushed in parallel — no debounce —
 * so revocation is immediate rather than eventually consistent.
 */
export async function purgeAccountEverywhere(
  accountId: string,
  username?: string,
  opts?: { loginUsername?: string; protocol?: string },
): Promise<PurgeReport> {
  const localCleared = purgeLocal(accountId, username, opts?.loginUsername, opts?.protocol);
  // EVERY node, including the local/master panel box: the deleted account's
  // system user, xray client and ZIVPN password live there too, so skipping it
  // left a deleted account still able to connect locally.
  const targets = listNodes().filter((n) => n.status !== "disabled");
  const group = opts?.protocol === "ssh" || opts?.protocol === "zivpn" ? opts.protocol : "xray";
  const [nodes, server] = await Promise.all([
    Promise.all(
      targets.map(async (n) => {
        const r = await pushNodeUsers(n, { allowEmpty: true });
        return { id: n.id, ok: r.ok, detail: r.detail };
      }),
    ),
    purgeServer(username, opts?.loginUsername, group, accountId),
  ]);
  return { nodes, localCleared, server };
}

/**
 * Purge MANY accounts at once (bulk delete). Same guarantees as
 * purgeAccountEverywhere, but the node re-push happens ONCE per node after all
 * local/server state is cleared, instead of once per account.
 * Call AFTER the rows are deleted in the database.
 */
export async function purgeAccountsEverywhere(
  accounts: { id: string; username?: string; loginUsername?: string; protocol?: string }[],
): Promise<PurgeReport> {
  const localCleared = new Set<string>();
  for (const a of accounts) {
    for (const c of purgeLocal(a.id, a.username, a.loginUsername, a.protocol)) localCleared.add(c);
  }

  // Clear panel-side ledger/presence per account first, then re-push every node
  // so the running services drop the deleted credentials.
  const servers = await Promise.all(
    accounts.map((a) =>
      purgeServer(
        a.username,
        a.loginUsername,
        a.protocol === "ssh" || a.protocol === "zivpn" ? a.protocol : "xray",
        a.id,
      ),
    ),
  );

  // Local/master box included — see purgeAccountEverywhere.
  const targets = listNodes().filter((n) => n.status !== "disabled");
  const nodes = await Promise.all(
    targets.map(async (n) => {
      const r = await pushNodeUsers(n, { allowEmpty: true });
      return { id: n.id, ok: r.ok, detail: r.detail };
    }),
  );

  const failedServer = servers.find((s) => !s.ok);
  return {
    nodes,
    localCleared: [...localCleared],
    server: {
      ok: !failedServer,
      detail: failedServer ? failedServer.detail : "server state cleared",
      archivedBytes: servers.reduce((sum, s) => sum + s.archivedBytes, 0),
    },
  };
}

/**
 * Wipe every username-keyed leftover for a name that is about to be reused.
 * Deleting an account removes its rows, but a brand-new account created later
 * with the SAME username must start from zero — never inherit the old user's
 * usage, presence, series or fleet IP records. Call this right before/after
 * creating an account.
 *
 * `preserve` keeps sibling identities alive: adding an Xray account for a
 * username that ALREADY has a live SSH account must not purge the SSH login
 * name (`grvpn-<name>`), which used to delete that user's counters — and,
 * when the front door dropped the DELETE body, answered 400 as well.
 */
export async function resetUsernameState(
  username?: string,
  opts?: { preserve?: string[]; protocol?: string; accountId?: string },
): Promise<void> {
  const name = (username ?? "").trim();
  if (!name) return;
  const group = opts?.protocol === "ssh" || opts?.protocol === "zivpn" ? opts.protocol : "xray";
  const preserved = new Set((opts?.preserve ?? []).map((n) => n.trim()).filter(Boolean));
  // The Linux login only exists on the SSH plane; an Xray/ZIVPN account being
  // created must never touch it.
  const candidates = group === "ssh" ? [name, ...sshLoginNames(name, opts?.accountId)] : [name];
  const names = candidates.filter((n) => n && !preserved.has(n));
  if (!names.length) return;
  if (!preserved.has(name)) purgeLocalByName(name, group, opts?.accountId);
  try {
    await purgeRequest({ usernames: names, group, accountIds: opts?.accountId ? [opts.accountId] : [] });
    invalidateFeed();
  } catch { /* offline is fine — local state is already clean */ }
}

/**
 * Wipe presence rows for these usernames in BOTH presence maps.
 * v2 is keyed `${nodeId}::${username}` — the old code only deleted plain
 * username keys from v1, so a re-created user inherited the deleted user's
 * "last connected node / last IP / offline for" card.
 */
function clearPresenceFor(names: string[]): boolean {
  if (typeof window === "undefined" || !names.length) return false;
  const set = new Set(names);
  let touched = false;
  for (const key of ["gr.user.presence.v2", "gr.user.presence.v1"]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const map = JSON.parse(raw) as Record<string, { user?: string }>;
      let hit = false;
      for (const k of Object.keys(map)) {
        const user = key.endsWith("v2") ? (map[k]?.user ?? k.split("::").slice(1).join("::")) : k;
        if (!set.has(user)) continue;
        delete map[k];
        hit = true;
      }
      if (hit) { localStorage.setItem(key, JSON.stringify(map)); touched = true; }
    } catch { /* noop */ }
  }
  return touched;
}

/** Local (browser) stores keyed purely by username. */
function purgeLocalByName(name: string, group?: string, accountId?: string) {
  if (typeof window === "undefined") return;
  const names = group === "ssh" ? [...new Set([name, ...sshLoginNames(name, accountId)])] : [name];
  for (const n of names) { try { clearActivity(n); } catch { /* noop */ } }
  clearPresenceFor(names);
  try {
    const raw = localStorage.getItem("grvpn.node-push-status.v1");
    if (raw) {
      const map = JSON.parse(raw) as Record<string, { usernames?: string[] }>;
      let touched = false;
      for (const key of Object.keys(map)) {
        const list = map[key]?.usernames;
        if (!Array.isArray(list) || !list.some((u) => names.includes(u))) continue;
        map[key] = { ...map[key], usernames: list.filter((u) => !names.includes(u)) };
        touched = true;
      }
      if (touched) localStorage.setItem("grvpn.node-push-status.v1", JSON.stringify(map));
    }
  } catch { /* noop */ }
}
