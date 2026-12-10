// Panel <-> node message signatures.
//
// Every signed message carries HMAC-SHA512 (`*-512` header/field) next to the
// legacy HMAC-SHA256 one, so nodes and panels that have not updated yet keep
// working. A receiver verifies SHA-512 whenever it is present. Once a peer has
// sent a valid SHA-512 signature, it is "latched": from then on its SHA-256-only
// messages are refused, so an attacker cannot downgrade an upgraded pair.

import { createHmac, timingSafeEqual } from "node:crypto";

export type SigPair = { sig256: string; sig512: string };

export function hmacHex(alg: "sha256" | "sha512", key: string, msg: string | Buffer): string {
  return createHmac(alg, key).update(msg).digest("hex");
}

export function signBoth(key: string, msg: string | Buffer): SigPair {
  return { sig256: hmacHex("sha256", key, msg), sig512: hmacHex("sha512", key, msg) };
}

function eqHex(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  if (x.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(x), Buffer.from(b));
  } catch {
    return false;
  }
}

export type SigVerdict = { ok: boolean; alg: "sha512" | "sha256" | null; reason?: string };

/**
 * Verify a message signed with `key`. `sig512` wins when present; `sig256`
 * alone is accepted only while the peer is not latched to SHA-512.
 */
export function verifyBoth(
  key: string,
  msg: string | Buffer,
  sig256: string | null | undefined,
  sig512: string | null | undefined,
  latched: boolean,
): SigVerdict {
  if (!key) return { ok: false, alg: null, reason: "no key" };
  if (sig512) {
    return eqHex(sig512, hmacHex("sha512", key, msg))
      ? { ok: true, alg: "sha512" }
      : { ok: false, alg: null, reason: "bad signature" };
  }
  if (latched) return { ok: false, alg: null, reason: "SHA-512 signature required" };
  if (sig256 && eqHex(sig256, hmacHex("sha256", key, msg))) return { ok: true, alg: "sha256" };
  return { ok: false, alg: null, reason: sig256 ? "bad signature" : "missing signature" };
}

// ── SHA-512 latch per node (persisted next to node-secrets.json) ────────────

type FsLike = {
  readFileSync: (p: string, e: string) => string;
  writeFileSync: (p: string, d: string, o?: { mode?: number }) => void;
  renameSync: (a: string, b: string) => void;
  mkdirSync: (p: string, o?: { recursive?: boolean }) => void;
};

function nodeFs(): FsLike | undefined {
  return (globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } }).process?.getBuiltinModule?.("node:fs") as FsLike | undefined;
}

function latchFile(): string {
  const dir = process.env.PANEL_STATE_DIR || "/etc/autoscript";
  return `${dir}/node-sig512.json`;
}

let cache: { at: number; set: Set<string> } | null = null;

function readLatched(): Set<string> {
  if (cache && Date.now() - cache.at < 5_000) return cache.set;
  let set = new Set<string>();
  try {
    const raw = JSON.parse(nodeFs()?.readFileSync(latchFile(), "utf8") || "[]");
    if (Array.isArray(raw)) set = new Set(raw.map(String));
  } catch {
    set = cache?.set ?? new Set();
  }
  cache = { at: Date.now(), set };
  return set;
}

export function isSha512Latched(nodeId: string): boolean {
  return !!nodeId && readLatched().has(nodeId);
}

export function latchSha512(nodeId: string): void {
  if (!nodeId) return;
  const set = readLatched();
  if (set.has(nodeId)) return;
  set.add(nodeId);
  cache = { at: Date.now(), set };
  const fs = nodeFs();
  if (!fs) return;
  const file = latchFile();
  try {
    fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...set]), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    /* in-memory latch still applies for this process */
  }
}

/** Forget a node's latch (used when a node is reinstalled from scratch). */
export function clearSha512Latch(nodeId: string): void {
  const set = readLatched();
  if (!set.delete(nodeId)) return;
  cache = { at: Date.now(), set };
  const fs = nodeFs();
  try {
    fs?.writeFileSync(latchFile(), JSON.stringify([...set]), { mode: 0o600 });
  } catch {
    /* ignore */
  }
}

/** Verify and, on a valid SHA-512 signature, latch the node. */
export function verifyFromNode(
  nodeId: string,
  key: string,
  msg: string | Buffer,
  sig256: string | null | undefined,
  sig512: string | null | undefined,
): SigVerdict {
  const v = verifyBoth(key, msg, sig256, sig512, isSha512Latched(nodeId));
  if (v.ok && v.alg === "sha512") latchSha512(nodeId);
  return v;
}
