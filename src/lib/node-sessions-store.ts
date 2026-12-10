// Per-node connected users, restoring the pre-node-system "live sessions" view.
//
// Each agent reports the clients it can actually see (username, client IP,
// protocol and transport) with every heartbeat; the master node reports the
// same shape from the panel's own connection table. This store polls that data
// and, when a node has no session detail yet, falls back to the panel's live
// connection list filtered to the accounts scoped to that node — so the table
// is never empty just because an older agent is installed.

import { useEffect, useState } from "react";
import { startStaggeredPoll } from "@/lib/use-staggered-poll";
import { withMasterBeat } from "./master-beat";
import { api, type Account, type LiveConnection } from "./api";
import { listNodes, liveStatus, isNodeUp, nodeServesProtocol } from "./nodes-store";
import { homeNodesFor } from "./account-node-scope-store";
import { getBeats, getFeed, type FleetIps } from "@/lib/node-feed";
import { sshLoginNames } from "./ssh-login";

export interface NodeSessionRow {
  user: string;
  ip: string;
  protocol: string;
  transport: string;
  service: string;
  since: number;
  accountId?: string;
  country?: string;
}

interface RawBeat {
  lastSeenAt?: number;
  sessions?: Array<Partial<NodeSessionRow>>;
  onlineUsers?: string[];
  vpsRxBytes?: number;
  vpsTxBytes?: number;
  vpsNicIn?: number;
  vpsNicOut?: number;
}

export interface NodeVps {
  rxBytes: number;
  txBytes: number;
  nicIn: number;
  nicOut: number;
}

/** OS-level logins that are not VPN customers (your own root SSH shell, etc.).
 *  These belong to the server operator, not to an account, so they never show
 *  up in the connected-users table or in the online counts. */
const SYSTEM_LOGINS = new Set(["root", "ubuntu", "debian", "admin", "administrator", "ec2-user", "azureuser", "centos", "fedora", "opc", "sshd", "unknown", "-", ""]);

export function isSystemLogin(user: string | undefined | null): boolean {
  return SYSTEM_LOGINS.has(String(user ?? "").trim().toLowerCase());
}

/** A disconnected client must disappear from the node view. The backend already
 *  evicts fleet IPs within ~15s; this is the panel-side guard for the other two
 *  sources (a node's own `sessions` array and a node that went silent). */
export const SESSION_STALE_MS = 15_000;

/** Node session rows carry the LOGIN name, which for SSH is `vortexa-<user>`
 *  and for Xray can be the client email. Match all of those shapes so every
 *  row resolves to a real account instead of showing a bare string. */
export function matchAccount(accounts: Account[], user: string): Account | undefined {
  const raw = String(user ?? "").trim();
  if (!raw) return undefined;
  const lc = raw.toLowerCase();
  const stripped = lc.replace(/^vortexa-/, "").split("@")[0];
  return accounts.find((a) => {
    const u = String(a.username ?? "").toLowerCase();
    if (!u) return false;
    return (
      String(a.id) === raw ||
      u === lc ||
      u === stripped ||
      sshLoginNames(a.username, a.id).some((n) => n.toLowerCase() === lc)
    );
  });
}

function clean(rows: Array<Partial<NodeSessionRow>>): NodeSessionRow[] {
  return rows
    .map((r) => ({
      accountId: String(r.accountId ?? ""),
      user: String(r.user ?? ""),
      ip: String(r.ip ?? ""),
      protocol: String(r.protocol ?? ""),
      transport: String(r.transport ?? ""),
      service: String(r.service ?? "xray"),
      since: Number(r.since ?? 0),
    }))
    .filter((r) => (r.user || r.ip) && !isSystemLogin(r.user));
}

/** Panel-side fallback: attribute live connections to the node that serves them. */
export function deriveSessions(
  nodeId: string,
  accounts: Account[],
  live: LiveConnection[],
): NodeSessionRow[] {
  const nodes = listNodes();
  if (!nodes.length) return [];
  const masterId = nodes.find((n) => n.isMaster)?.id ?? nodes[0].id;
  const ids = new Set(nodes.map((n) => n.id));
  const node = nodes.find((n) => n.id === nodeId);
  if (!node || !isNodeUp(liveStatus(node))) return [];

  const homeOf = (accountId: string): string[] =>
    homeNodesFor(accountId, ids, masterId);

  const out: NodeSessionRow[] = [];
  for (const c of live) {
    const svc = c.protocol === "ssh" ? "ssh" : c.protocol === "zivpn" ? "zivpn" : "xray";
    const acct = accounts.find((a) => a.id === c.accountId || a.username === c.username);
    const targets = homeOf(String(acct?.id ?? c.accountId ?? c.username))
      .filter((n) => nodeServesProtocol(n, svc as "ssh" | "zivpn" | "xray"));
    if (!targets.includes(nodeId)) continue;
    out.push({
      user: c.username,
      ip: c.ip,
      protocol: String(c.protocol ?? svc),
      transport: "",
      service: svc,
      since: c.connectedAt ? Math.floor(new Date(c.connectedAt).getTime() / 1000) : 0,
      accountId: String(c.accountId ?? ""),
      country: c.country,
    });
  }
  return out;
}

/** Last resort: the fleet device registry already knows which IP is served by
 *  which node, so a node with no session detail still shows its online IPs. */
export function fleetSessionsFor(
  nodeId: string,
  fleetIps: Record<string, FleetIps>,
  accounts: Account[],
): NodeSessionRow[] {
  const out: NodeSessionRow[] = [];
  const now = Date.now();
  for (const [user, row] of Object.entries(fleetIps ?? {})) {
    if (isSystemLogin(user)) continue;
    for (const d of row?.devices ?? []) {
      if (!d.nodes?.includes(nodeId)) continue;
      // A device the node stopped reporting is a disconnected client: never
      // keep showing its IP on the node.
      if (d.at && now - d.at > SESSION_STALE_MS) continue;
      const acct = matchAccount(accounts, user);
      const service = acct?.protocol === "ssh" ? "ssh" : acct?.protocol === "zivpn" ? "zivpn" : d.svc?.[0] || "xray";
      out.push({
        user: acct?.username || user,
        ip: d.ip,
        protocol: acct?.protocol || service,
        transport: "",
        service,
        since: Math.floor((d.at || Date.now()) / 1000),
        accountId: acct?.id,
      });
    }
  }
  return out;
}

/** Live sessions + raw VPS counters for one node. */
export function useNodeSessions(nodeId: string | null | undefined) {
  const [sessions, setSessions] = useState<NodeSessionRow[]>([]);
  const [vps, setVps] = useState<NodeVps>({ rxBytes: 0, txBytes: 0, nicIn: 0, nicOut: 0 });
  const [source, setSource] = useState<"node" | "panel">("panel");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!nodeId) return;
    let alive = true;
    setLoading(true);
    const pull = async () => {
      try {
        const feed = await getFeed();
        const raw = await getBeats<RawBeat>();
        const merged = await withMasterBeat(raw);
        const beat = merged[nodeId] as RawBeat | undefined;
        if (!alive) return;
        const node = listNodes().find((row) => row.id === nodeId);
        const unavailable = !beat || !node || !isNodeUp(liveStatus(node));
        if (unavailable) {
          setVps({ rxBytes: 0, txBytes: 0, nicIn: 0, nicOut: 0 });
          setSessions([]);
          setSource("node");
          return;
        }
        setVps({
          rxBytes: Number(beat?.vpsRxBytes ?? 0),
          txBytes: Number(beat?.vpsTxBytes ?? 0),
          nicIn: Number(beat?.vpsNicIn ?? 0),
          nicOut: Number(beat?.vpsNicOut ?? 0),
        });
        // Bug 5: `sessions` present but empty is AUTHORITATIVE (node just told
        // us nobody is connected). `sessions` absent means the agent didn't
        // report the field at all — only then may we reconstruct from panel
        // state. Previously both cases collapsed to `reported.length === 0`
        // and the panel-derived list masked a node's real "0 users" answer.
        const nodeReportedSessions = Array.isArray(beat?.sessions);
        // A node that stopped heart-beating is not proof that its last-known
        // clients are still connected — its whole session snapshot expires.
        const beatAt = Number(beat?.lastSeenAt ?? 0);
        const beatStale = beatAt > 0 && Date.now() - beatAt > SESSION_STALE_MS;
        if (beatStale) {
          setSessions([]);
          setSource("node");
          return;
        }
        const reported = clean(beat?.sessions ?? []);
        const [accounts, live] = await Promise.all([
          api.accounts.list().catch(() => [] as Account[]),
          api.connections.list().catch(() => [] as LiveConnection[]),
        ]);
        if (!alive) return;
        if (nodeReportedSessions) {
          // A session with no `ip` is useless in the UI. Backfill from the
          // panel's live table first, then from the fleet device registry the
          // nodes themselves populate (userIps in every heartbeat).
          const fleet = feed.fleetIps ?? {};
          const fleetIpFor = (user: string): string => {
            const row = fleet[user];
            if (!row) return "";
            const onNode = (row.devices ?? []).filter((d) => d.nodes?.includes(nodeId));
            const pick = (onNode.length ? onNode : row.devices ?? [])
              .slice()
              .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
            return pick?.ip || row.ips?.[0] || "";
          };
          const enriched = reported.map((r) => {
            const acct = accounts.find((a) => a.id === r.accountId) ?? matchAccount(accounts, r.user);
            const known = live.find((c) => c.username === r.user || c.username === acct?.username);
            return {
              ...r,
              user: acct?.username || r.user || known?.username || "—",
              ip: r.ip || known?.ip || fleetIpFor(r.user) || "",
              accountId: r.accountId || acct?.id,
              country: known?.country,
            };
          });
          // The node's session list can miss the client IP entirely (older
          // agents, UDP services). Union in the fleet device registry rows for
          // this node so every online user still shows an address, deduped by
          // user+ip.
          const extra = fleetSessionsFor(nodeId, fleet, accounts);
          const seen = new Set(enriched.map((r) => `${r.user}|${r.ip}`));
          const ipLess = new Set(enriched.filter((r) => !r.ip).map((r) => r.user));
          const merged2 = [
            ...enriched.filter((r) => r.ip || !extra.some((e) => e.user === r.user)),
            ...extra.filter((e) => {
              if (seen.has(`${e.user}|${e.ip}`)) return false;
              return true;
            }),
          ];
          setSessions(merged2);
          setSource("node");
          return;
        }
        const derived = deriveSessions(nodeId, accounts, live);
        if (derived.length) {
          setSessions(derived);
          setSource("panel");
          return;
        }
        // Nothing measured on the node and nothing attributed by the panel —
        // fall back to the combined device registry so online IPs still show.
        setSessions(fleetSessionsFor(nodeId, feed.fleetIps ?? {}, accounts));
        setSource("panel");
      } catch { /* keep last snapshot */ }
      finally { if (alive) setLoading(false); }
    };
    const stop = startStaggeredPoll(pull, 4000);
    return () => { alive = false; stop(); };
  }, [nodeId]);

  return { sessions, vps, source, loading };
}

/** Fleet-wide live sessions, measured per node — the same data the node detail
 *  page shows, for every node at once. Everything here comes from what the
 *  nodes actually reported (heartbeat sessions + the panel's fleet IP
 *  registry); nothing is guessed from account assignment, and anything older
 *  than {@link SESSION_STALE_MS} is dropped so a disconnected client leaves
 *  the node view instead of lingering. */
export function useFleetSessions(): {
  byNode: Record<string, NodeSessionRow[]>;
  loading: boolean;
} {
  const [byNode, setByNode] = useState<Record<string, NodeSessionRow[]>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const [feed, raw, accounts] = await Promise.all([
          getFeed(),
          getBeats<RawBeat>(),
          api.accounts.list().catch(() => [] as Account[]),
        ]);
        const merged = await withMasterBeat(raw);
        if (!alive) return;
        const now = Date.now();
        const out: Record<string, NodeSessionRow[]> = {};
        for (const node of listNodes()) {
          if (node.status === "disabled") continue;
          const beat = merged[node.id] as RawBeat | undefined;
          const beatAt = Number(beat?.lastSeenAt ?? 0);
          const stale = beatAt > 0 && now - beatAt > SESSION_STALE_MS;
          const reported = !stale ? clean(beat?.sessions ?? []) : [];
          const fromFleet = stale ? [] : fleetSessionsFor(node.id, feed.fleetIps ?? {}, accounts);
          const rows: NodeSessionRow[] = [];
          const seen = new Set<string>();
          for (const r of [...reported, ...fromFleet]) {
            const acct = accounts.find((a) => a.id === r.accountId) ?? matchAccount(accounts, r.user);
            const row: NodeSessionRow = {
              ...r,
              user: acct?.username || r.user,
              accountId: acct?.id ?? r.accountId,
            };
            const key = `${row.accountId || row.user}|${row.ip}`;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(row);
          }
          out[node.id] = rows;
        }
        setByNode(out);
      } catch { /* keep last snapshot */ }
      finally { if (alive) setLoading(false); }
    };
    const stop = startStaggeredPoll(pull, 5000);
    return () => { alive = false; stop(); };
  }, []);

  return { byNode, loading };
}

