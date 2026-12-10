/**
 * Last config-push result per node.
 *
 * pushNodeUsers() records here whenever the panel signals a node's selected
 * protocols + user set, so the UI can show "Xray config pushed ✓" with the
 * exact counts and the usernames/ids that were included.
 */
export interface NodePushStatus {
  ok: boolean;
  /** Confirmed live on the node (as opposed to only saved on the panel). */
  applied?: boolean;
  /** Saved to the panel mirror; delivered on the node's next heartbeat. */
  mirrored?: boolean;
  at: number;
  /** The node kept its last good set on purpose (wipe protection), rather than
   *  failing to deliver. Retrying an unchanged state cannot help. */
  held?: boolean;
  /** The hold is caused purely by accounts with no node assignment — the UI
   *  can offer to assign them to this node. */
  needsAssignment?: boolean;
  /** Usernames of accounts assigned to no node at all. */
  unassigned?: string[];
  detail: string;
  counts: { xray: number; ssh: number; zivpn: number };
  /** Usernames that were part of the pushed set (per plane). */
  users: { xray: string[]; ssh: string[]; zivpn: string[] };
}

const KEY = "grvpn.node-push-status.v1";

function readAll(): Record<string, NodePushStatus> {
  if (typeof localStorage === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}") as Record<string, NodePushStatus>;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, NodePushStatus>) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent("grvpn:node-push-status"));
  } catch { /* quota / private mode */ }
}

export function getPushStatus(nodeId: string): NodePushStatus | null {
  return readAll()[nodeId] ?? null;
}

export function recordPushStatus(nodeId: string, s: Omit<NodePushStatus, "at">): NodePushStatus {
  const all = readAll();
  const next: NodePushStatus = { ...s, at: Date.now() };
  all[nodeId] = next;
  writeAll(all);
  return next;
}

export function onPushStatusChange(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("grvpn:node-push-status", fn);
  return () => window.removeEventListener("grvpn:node-push-status", fn);
}
