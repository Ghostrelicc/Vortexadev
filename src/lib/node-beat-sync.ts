// App-wide node registry sync from pushed heartbeats.
//
// The full row sync (install-complete flip, version, service health, status
// repair, discovery of a brand-new agent) used to live INSIDE the nodes list
// page and the node detail page. A node added from anywhere else therefore sat
// on "pending"/"installing" until an admin actually opened one of those two
// screens — which is why a fresh node only "went online when you clicked it".
//
// That sync now runs on the panel server. This module only notices when the
// browser's cached copy is behind the live feed and pulls the server copy.

import {
  listNodes, refreshNodesFromServer, downServicesOf, isNodeDeleted, noteLiveBeats,
} from "./nodes-store";
import { newestSemver } from "./version-order";

export type BeatLike = {
  lastSeenAt?: number;
  installed?: boolean;
  version?: string;
  agentPort?: number;
  ip?: string;
  fingerprint?: string;
  vpnDomain?: string;
  panelDomain?: string;
  services?: Record<string, { installed?: boolean; running?: boolean }>;
};

/** Pull registry changes the server can persist. Live readings already
 * reach the UI directly, so a heartbeat by itself need not fetch the registry. */
export function syncNodesFromBeats(beats: Record<string, BeatLike>): boolean {
  if (!beats || !Object.keys(beats).length) return false;
  noteLiveBeats(beats);
  const current = new Map(listNodes().map((row) => [row.id, row]));
  const changed = Object.entries(beats).some(([id, beat]) => {
    const row = current.get(id);
    if (!row) return !!beat.installed && !isNodeDeleted(id);
    const down = downServicesOf(beat.services);
    return !!(
      (beat.installed && (!row.installedAt || row.provisioned === false)) ||
      (beat.lastSeenAt && beat.lastSeenAt - (row.lastSeenAt ?? 0) >= 15_000) ||
      (row.downServices ?? []).join(",") !== down.join(",") ||
      (beat.version && newestSemver(row.version, beat.version) !== row.version) ||
      (beat.agentPort && beat.agentPort !== row.agentPort) ||
      (beat.ip && beat.ip !== row.ip) ||
      (!row.vpnDomain && beat.vpnDomain) ||
      (!row.panelDomain && beat.panelDomain) ||
      (!row.mTlsFingerprint && /^[0-9a-f]{64}$/i.test(beat.fingerprint ?? ""))
    );
  });
  if (changed) refreshNodesFromServer();
  return changed;
}
