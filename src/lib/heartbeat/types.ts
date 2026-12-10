

export type NodeUserSet = {
  xray: unknown[];
  ssh: unknown[];
  zivpn: unknown[];
  /** WireGuard / AmneziaWG peers (public key + address slot only). */
  wireguard?: unknown[];
  /** Telegram MTProto proxy users (accountId + 32-hex secret + limits). */
  mtproto?: unknown[];
  /** Node-wide enforcement policy: ports, DNS, blocklist, outbounds. */
  policy?: Record<string, unknown> | null;
};

export interface Beat {
  nodeId?: string;
  /** Supported control-plane crypto advertised by the node. */
  caps?: string[];
  /** Stable, random primary key issued by the panel at node creation and
   *  echoed by the agent on every beat. When this changes for a given
   *  `nodeId` label, the panel treats it as a fresh node reusing an old id
   *  and wipes any stale server-side ledger/pin/user-set state first. */
  nodeUuid?: string;
  cpu?: number;
  ram?: number;
  disk?: number;

  nicIn?: number;
  nicOut?: number;
  rxBytes?: number;
  txBytes?: number;
  /** Per-protocol cumulative counters — new agents split what used to be one
   *  combined rxBytes/txBytes number so the panel can compute a REAL Xray /
   *  SSH / ZIVPN breakdown instead of guessing "remainder is Xray". Legacy
   *  agents omit these and only send the combined pair. */
  xrayRxBytes?: number;
  xrayTxBytes?: number;
  sshRxBytes?: number;
  sshTxBytes?: number;
  zivpnRxBytes?: number;
  zivpnTxBytes?: number;
  vpnSessions?: number;
  agentPort?: number;
  version?: string;
  /** sha256 of the agent server cert PEM — lets us re-pin without a handshake. */
  fingerprint?: string;
  onlineUsers?: string[];
  userDelta?: Record<string, number>;
  userDeltaDown?: Record<string, number>;
  userDeltaUp?: Record<string, number>;
  statsSource?: string;
  sessions?: NodeSession[];
  vpsRxBytes?: number;
  vpsTxBytes?: number;
  vpsNicIn?: number;
  vpsNicOut?: number;
  /** True once install.sh finished every provisioning phase on the node. */
  installed?: boolean;
  /** Domains chosen during the node's install (reported on every beat). */
  vpnDomain?: string;
  panelDomain?: string;
  /** Live systemd state per service plane, measured on the node. */
  services?: Record<string, NodeServiceState>;
  /** The node's own uplink benchmark, run once after install. */
  bench?: NodeSelfBench | null;
  /** Physical NIC inventory measured on the node (no estimation). */
  nics?: NodeNic[];
  /** Journal tails pushed with the connect beat + a ~10 min refresh. */
  logs?: Record<string, string>;
  /** Set on the very first beat after the agent (re)connects. */
  hello?: boolean;
  /** Node-local events queued since the last beat (alerts + Telegram). */
  events?: { kind?: string; ts?: number; user?: string; service?: string; reason?: string }[];
  /** Real hardware inventory measured on the node. */
  cores?: number;
  ramTotalBytes?: number;
  ramUsedBytes?: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  /** Revision of the authoritative user set currently applied on the node. */
  usersRev?: string;
  /** Accounts of `usersRev` the node could NOT create (node 2.33.2+). The
   *  revision is still acknowledged; only these accounts stay undelivered. */
  usersFailed?: { ssh?: string[]; xray?: string[]; zivpn?: string[] };
  /** Revision of the SSH banner template currently applied on the node.
   *  Follows the exact same "only push when stale" pattern as usersRev. */
  bannerRev?: string;
  realityRev?: string;
  /** username -> client IPs seen active on THIS node in the last window.
   *  Used to enforce the IP limit across the whole fleet, not per node. */
  userIps?: Record<string, string[]>;
  /** username -> ip -> live connection count on THIS node. Several devices
   *  behind one NAT share an IP; without this the panel showed "1 device". */
  userConns?: Record<string, Record<string, number>>;
  /** Measured session bytes per account and client IP, never quota accrual. */
  userIpBytes?: Record<string, Record<string, { up?: number; down?: number }>>;
  /** Cumulative per-user bytes split by protocol (new agents). Same idea as
   *  the node-level per-protocol counters above: real attribution instead of
   *  "everything is Xray". Legacy agents omit this. */
  userTotalsByProto?: Record<string, { xray?: number; ssh?: number; zivpn?: number }>;
  /** Durable cumulative direction counters; each side is diffed independently. */
  userTotalsDirectional?: Record<string, { down?: number; up?: number }>;
  /** Per-user bytes moved during THIS beat interval, split by protocol. */
  userDeltaByProto?: Record<string, { xray?: number; ssh?: number; zivpn?: number }>;
}

/** One physical network interface as reported by the kernel on the node. */
export interface NodeNic {
  name?: string;
  up?: boolean;
  speedMbps?: number;
  mtu?: number;
  duplex?: string;
  ip?: string;
  rxBytes?: number;
  txBytes?: number;
  rxBps?: number;
  txBps?: number;
  errIn?: number;
  errOut?: number;
  dropIn?: number;
  dropOut?: number;
}

/** systemd-derived state for one service plane (ssh / xray / zivpn / nginx). */
export interface NodeSelfBench {
  ok: boolean;
  downMbps: number;
  upMbps: number;
  linkMbps: number;
  iface: string;
  measuredAt: number;
  error: string;
  capacity?: { usableMbps: number; monthlyTiB: number; dutyCycle: number; monthlyBytes: number; concurrentUsers: number; perUserMbps: number };
  /** pending = waiting for install/settle, running = measuring now, done = result below. */
  state?: "pending" | "running" | "done";
  /** When the current run started (ms), while state is "running". */
  startedAt?: number;
  /** Panel request id the shown result answers ("" = automatic run). */
  reqId?: string;
  /** Per-server download results from the last run. */
  servers?: { name: string; ok: boolean; downMbps: number; error?: string }[];
}

export interface NodeServiceState {
  installed?: boolean;
  running?: boolean;
  unit?: string;
  state?: string;
  uptime?: number;
}

/** One connected client as measured on the node itself. */
export interface NodeSession {
  accountId?: string;
  user?: string;
  ip?: string;
  protocol?: string;
  transport?: string;
  service?: string;
  since?: number;
}

export interface Entry {
  lastSeenAt: number;
  /** Random primary key echoed by the agent — see Beat.nodeUuid. Persisted so
   *  a process restart still knows which uuid the currently-held state
   *  belongs to. Empty string on legacy pre-migration beats. */
  nodeUuid: string;
  cpu: number;
  ram: number;
  disk: number;
  nicIn: number;
  nicOut: number;
  rxBytes: number;
  txBytes: number;
  vpnSessions: number;

  agentPort: number;
  version: string;
  /** Usernames the node measured real traffic for during the last interval. */
  onlineUsers: string[];
  /** Per-user bytes moved during that interval (>= 1 KiB to be listed). */
  userDelta: Record<string, number>;
  /** "xray" when counts come from Xray stats, "sockets" when estimated. */
  statsSource: string;
  /** When the online list was last refreshed by a full (non-idle) beat. */
  onlineAt: number;
  /** Connected clients with IP + protocol/transport, straight from the node. */
  sessions: NodeSession[];
  /** Raw VPS interface counters — server bandwidth, NOT customer VPN traffic. */
  vpsRxBytes: number;
  vpsTxBytes: number;
  vpsNicIn: number;
  vpsNicOut: number;
  /** Node reported a completed install (nginx · Xray · SSH · ZIVPN · certs). */
  installed: boolean;
  /** Root VPN domain + API/RPC domain the node was installed with. */
  vpnDomain: string;
  panelDomain: string;
  /** Live per-service systemd state pushed by the agent. */
  services: Record<string, NodeServiceState>;
  bench?: NodeSelfBench;
  /** Real per-interface counters + link speed straight from the node kernel. */
  nics: NodeNic[];
  /** Last journal bundle the node pushed (unit -> tail), plus when it landed. */
  logs: Record<string, string>;
  logsAt: number;
  configStatus?: { id: string; rev: number; ok: boolean; error: string }[];
  configStatusAt?: number;
  /** Agent server certificate pin used by panel → node RPC. */
  fingerprint: string;
  /** Real hardware inventory (0 when an older agent never reported it). */

  cores: number;
  ramTotalBytes: number;
  ramUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
}


/** Aggregate bytes that survive a delete. Deleting a node or a user removes
 *  every record that identifies them, but the traffic they already moved still
 *  happened — it is folded into this fleet-wide archive so the combined and
 *  per-protocol usage figures (and any over-usage accounting) never drop. */
export interface ArchivedUsage {
  total: number;
  xray: number;
  ssh: number;
  zivpn: number;
}

// nodeId -> user -> the LAST RAW cumulative SSH lifetime the node reported.
// The node's own counter file (/var/lib/autoscript-node/ssh-usage.json) is
// wiped by an agent reinstall, so its "lifetime" can legitimately restart from
// a small number. Comparing the raw report against the panel's accrued SSH
// plane (as we used to) then made every later report look like a rollback and
// SSH usage froze forever — the "usage reset and never moves again" symptom.
// Tracking the raw series separately lets us rebase instead of freeze.
// Stored per direction, because billing is `down + up` (that is what the host
// invoices) and the hourly buckets need the real split, not a ratio guess.
export type SshRawSplit = { down: number; up: number };

// nodeId -> user -> the RAW cumulative per-plane totals a node had reported for
// a username at the moment that username was DELETED in the panel.
//
// The node keeps its own cumulative per-user ledger and echoes it on every
// heartbeat. Older agents never pruned a deleted user from it, so the panel —
// which had just wiped its own row — saw "first sighting of this user, previous
// total 0" and adopted the deleted holder's whole lifetime as the brand-new
// account's starting usage. Keeping the watermark makes the panel measure the
// GAIN above it instead, so a recreated username always starts from zero.
//
// Both directions stay correct: an updated agent that pruned the row reports a
// LOWER total, which is detected as a node-side reset and clears the watermark.
export type RawProtoSplit = { xray: number; ssh: number; zivpn: number };

// ── Retired usage, attributed per node ───────────────────────────────────
// `archived` is the fleet-wide bucket. This map keeps the same bytes broken
// down by the node that actually carried them, so a node page can show the
// traffic of users that have since been deleted. Durable via the KV loop.
export type RetiredSplit = { total: number; xray: number; ssh: number; zivpn: number };

/** One hour of node traffic, per protocol. Times are ISO for JSON friendliness. */
export interface NodeHourlyBucket {
  t: string;
  rxBytes: number;
  txBytes: number;
  xrayRxBytes: number;
  xrayTxBytes: number;
  sshRxBytes: number;
  sshTxBytes: number;
  zivpnRxBytes: number;
  zivpnTxBytes: number;
  /** Physical NIC (wire) bytes moved in this hour, from vpsRx/TxBytes deltas. */
  nicRxBytes?: number;
  nicTxBytes?: number;
  /** Attributed account bytes with no measured direction, e.g. local/master node. */
  undirectedBytes?: number;
}

export interface CounterSnap {
  rx: number;
  tx: number;
  xrayRx: number;
  xrayTx: number;
  sshRx: number;
  sshTx: number;
  zivpnRx: number;
  zivpnTx: number;
  /** Cumulative physical interface counters, kept out of VPN accounting. */
  vpsRx?: number;
  vpsTx?: number;
  at: number;
}

/** One thing worth telling a human about, measured on a node. */
export interface NodeEvent {
  id: string;
  nodeId: string;
  kind: string;
  ts: number;
  user?: string;
  service?: string;
  reason?: string;
}

/** Per-user traffic history measured on the nodes.
 *  `m` = 1-minute buckets (kept ~6 h, powers "last hour" + live speed),
 *  `h` = 1-hour buckets (kept ~400 days, powers day/week/month/year cards).
 *  Each bucket is [downBytes, upBytes, undirectedBytes] as seen by the customer.
 *  The third tuple item is present only when the source has no real direction. */
export interface UserSeries {
  m: Record<number, [number, number, number?]>;
  h: Record<number, [number, number, number?]>;
}

export type ProtoLedger = Record<string, { xray: number; ssh: number; zivpn: number }>;
