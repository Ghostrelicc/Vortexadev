// Public fleet camouflage settings only; REALITY private keys stay on nodes.
import { createHash, randomBytes } from "node:crypto";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { canonicalNodeId } from "@/lib/heartbeat/node-alias.server";
import { getNodeSecret } from "@/lib/panel-security";
import { sealWith } from "@/lib/node-seal.server";
import { DEFAULT_REALITY_DESTS, parseRealityDests, type RealityDest } from "@/lib/reality-destinations";
export { DEFAULT_REALITY_DESTS } from "@/lib/reality-destinations";

const KEY = "reality.keys.v1";
// Full-length short IDs only (8 bytes = 16 hex, the Xray maximum). Short or
// empty IDs are trivially guessable and are rejected.
const SID_RE = /^[0-9a-f]{16}$/;
const DEST_RE = /^[a-z0-9.-]{1,253}:\d{1,5}$/;
const SPX_RE = /^\/[-A-Za-z0-9._~%/?=&]{0,120}$/;
const SNI_RE = /^[a-z0-9.-]{0,253}$/;

export interface RealityKeys {
  rev: string;
  publicKey: string;
  shortId: string;
  serverName: string;
  fingerprint: string;
  /** Extra short IDs accepted by every node (each 16 hex). */
  extraShortIds?: string[];
  /** Extra SNI names accepted by every node. */
  extraServerNames?: string[];
  /** Camouflage target host:port. Blank = the node's own TLS listener. */
  dest?: string;
  xver?: number;
  spiderX?: string;
  /** Allowed client clock skew in ms (0 = off). */
  maxTimeDiff?: number;
  /** Camouflage destinations for ports 443 and 80, each with its SNI names.
   *  Applied to both REALITY-TCP and REALITY-xHTTP. */
  dests?: RealityDest[];
  /** Send non-REALITY :443 traffic to the :443 dest (breaks plain TLS on 443). */
  forwardToDest?: boolean;
  updatedAt: number;
}

function destsOf(k: RealityKeys): RealityDest[] {
  return Array.isArray(k.dests) ? k.dests : DEFAULT_REALITY_DESTS;
}

/** The one SNI every client link and every node must agree on.
 *  REALITY only authenticates when the client's SNI is in the node's
 *  serverNames; otherwise the connection falls back to the camouflage dest
 *  and the client gets that site's real certificate (x509 mismatch). The
 *  dest's own hostname is always covered by its certificate, so when the
 *  configured server name is not accepted by the active :443 dest, the
 *  dest's first server name wins. */
export function effectiveServerName(k: RealityKeys): string {
  const sni = (k.serverName ?? "").trim().toLowerCase();
  const d443 = destsOf(k).find((d) => d.port === 443 && !d.dest.endsWith(":80"));
  if (sni) {
    if (d443 && !d443.serverNames.includes(sni)) return d443.serverNames[0] ?? sni;
    return sni;
  }
  // Blank = node domain, unless the admin explicitly configured destinations.
  if (Array.isArray(k.dests) && d443) return d443.serverNames[0] ?? "";
  return "";
}

export type RealityPublic = Omit<RealityKeys, "privateKey">;

function defaultServerName(): string {
  // Blank = each node keeps its own VPN domain as the REALITY server name.
  const v = (process.env.REALITY_SERVER_NAME || "").trim().toLowerCase();
  return SNI_RE.test(v) ? v : "";
}

function mint(serverName?: string, fingerprint?: string): RealityKeys {
  return {
    rev: `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    publicKey: "",
    shortId: randomBytes(8).toString("hex"),
    spiderX: "/" + randomBytes(8).toString("hex"),
    serverName: serverName ?? defaultServerName(),
    fingerprint: fingerprint || "chrome",
    updatedAt: Date.now(),
  };
}

/** Lazily scrub the obsolete fleet private key without rotating node keys. */
export function getRealityKeys(): RealityKeys {
  const stored = kvGet(KEY) as Record<string, unknown> | undefined;
  if (stored && typeof stored.rev === "string") {
    const { privateKey: discarded, ...remaining } = stored;
    const publicSettings = { ...remaining, publicKey: "" };
    if (discarded !== undefined || remaining.publicKey) kvPut(KEY, publicSettings);
    return publicSettings as unknown as RealityKeys;
  }
  const fresh = mint();
  kvPut(KEY, fresh);
  return fresh;
}

const NODE_FIELDS = ["fingerprint", "xver", "maxTimeDiff", "dests", "forwardToDest"] as const;
type NodeRealityPatch = Partial<Pick<RealityKeys, typeof NODE_FIELDS[number]>>;
const nodeKey = (nodeId: string) => "reality.node.v1:" + canonicalNodeId(nodeId);

function nodeRealityPatch(nodeId: string): NodeRealityPatch {
  const value = kvGet(nodeKey(nodeId));
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(NODE_FIELDS.filter((field) => Object.hasOwn(value, field))
    .map((field) => [field, (value as NodeRealityPatch)[field]]));
}

function effectiveRealityKeys(nodeId?: string): RealityKeys {
  const global = getRealityKeys();
  const patch = nodeId ? nodeRealityPatch(nodeId) : {};
  if (!Object.keys(patch).length) return global;
  const rev = createHash("sha256").update(JSON.stringify([global.rev, patch])).digest("hex").slice(0, 32);
  return { ...global, ...patch, rev };
}

export function realityPublic(nodeId?: string): RealityPublic & { overrideFields?: string[] } {
  const pub = effectiveRealityKeys(nodeId);
  return { ...pub, serverName: effectiveServerName(pub), dests: destsOf(pub), forwardToDest: pub.forwardToDest === true,
    ...(nodeId ? { overrideFields: Object.keys(nodeRealityPatch(nodeId)) } : {}) };
}

export interface RealityUpdate {
  rotate?: boolean;
  privateKey?: string;
  shortId?: string;
  serverName?: string;
  fingerprint?: string;
  extraShortIds?: string[];
  extraServerNames?: string[];
  dest?: string;
  xver?: number;
  spiderX?: string;
  maxTimeDiff?: number;
  dests?: unknown;
  forwardToDest?: boolean;
  /** Re-send the current set to every node even when nothing changed. */
  push?: boolean;
}

function list(v: string[] | undefined, re: RegExp, what: string): string[] | undefined {
  if (v === undefined) return undefined;
  const out = [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  for (const x of out) if (!re.test(x)) throw new Error(`invalid ${what}: ${x}`);
  if (out.length > 16) throw new Error(`too many ${what}s (max 16)`);
  return out;
}

export function updateRealityKeys(u: RealityUpdate, nodeId?: string, inherit = false): RealityKeys {
  if (u.rotate || u.privateKey?.trim()) throw new Error("REALITY private keys are managed on each node");
  if (nodeId && inherit) {
    kvPut(nodeKey(nodeId), null);
    return getRealityKeys();
  }
  const cur = effectiveRealityKeys(nodeId);
  const sni = u.serverName?.trim().toLowerCase();
  if (sni !== undefined && !SNI_RE.test(sni)) throw new Error("invalid server name");
  const sid = u.shortId?.trim().toLowerCase();
  if (sid !== undefined && !SID_RE.test(sid)) throw new Error("short id must be exactly 16 hex characters (full strength)");
  const extraSids = list(u.extraShortIds, SID_RE, "short id (16 hex)");
  const extraSnis = list(u.extraServerNames, /^[a-z0-9.-]{1,253}$/, "server name");
  const dest = u.dest?.trim().toLowerCase();
  if (dest && !DEST_RE.test(dest)) throw new Error("dest must look like host:443");
  const spx = u.spiderX?.trim();
  if (spx && !SPX_RE.test(spx)) throw new Error("spiderX must start with /");
  if (u.xver !== undefined && ![0, 1, 2].includes(u.xver)) throw new Error("xver must be 0, 1 or 2");
  if (u.maxTimeDiff !== undefined && !(Number.isInteger(u.maxTimeDiff) && u.maxTimeDiff >= 0 && u.maxTimeDiff <= 600000)) throw new Error("max time diff must be 0-600000 ms");
  const dests = parseRealityDests(u.dests);
  if (u.forwardToDest ?? cur.forwardToDest) {
    const active = (dests ?? destsOf(cur)).find((row) => row.port === 443);
    if (!active || active.dest.endsWith(":80")) throw new Error("Active REALITY camouflage requires a TLS target, not HTTP port 80");
  }
  const extras = (base: RealityKeys): Partial<RealityKeys> => ({
    extraShortIds: extraSids ?? base.extraShortIds ?? [],
    extraServerNames: extraSnis ?? base.extraServerNames ?? [],
    dest: dest ?? base.dest ?? "",
    xver: u.xver ?? base.xver ?? 0,
    spiderX: spx ?? base.spiderX ?? "",
    maxTimeDiff: u.maxTimeDiff ?? base.maxTimeDiff ?? 0,
    dests: dests ?? destsOf(base),
    forwardToDest: u.forwardToDest ?? base.forwardToDest ?? false,
  });
  const fp = u.fingerprint?.trim();
  if (fp !== undefined && !/^[a-z0-9_]{2,20}$/.test(fp)) throw new Error("invalid fingerprint");
  const next: RealityKeys = {
    ...cur,
    shortId: sid ?? cur.shortId,
    serverName: sni ?? cur.serverName,
    fingerprint: fp || cur.fingerprint,
    ...extras(cur),
    rev: `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    updatedAt: Date.now(),
  };
  if (nodeId) {
    const global = realityPublic();
    const previous = nodeRealityPatch(nodeId);
    const patch = Object.fromEntries(NODE_FIELDS.flatMap((key) =>
      u[key] !== undefined && JSON.stringify(global[key]) !== JSON.stringify(next[key])
        ? [[key, next[key]]]
        : u[key] === undefined && Object.hasOwn(previous, key) ? [[key, next[key]]] : [],
    ));
    kvPut(nodeKey(nodeId), patch);
    return effectiveRealityKeys(nodeId);
  }
  kvPut(KEY, next);
  return next;
}

/** Node-owned REALITY keys must never be replaced by a panel key bundle. */
export function realityAckFor(nodeId: string, nodeRev: unknown): Record<string, unknown> | null {
  const keys = effectiveRealityKeys(nodeId);
  const secret = getNodeSecret(nodeId);
  if (!secret || String(nodeRev ?? "") === keys.rev) return null;
  const { publicKey: _publicKey, ...settings } = keys;
  return { rev: keys.rev, settingsSealed: sealWith(secret, "reality-settings", `reality-settings:${nodeId}`, JSON.stringify({ ...settings, serverName: effectiveServerName(keys), dests: destsOf(keys) })) };
}
