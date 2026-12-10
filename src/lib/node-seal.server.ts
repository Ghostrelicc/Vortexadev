// AES-256-GCM sealing for data the panel sends to ONE node.
//
// key = HKDF-SHA512(node secret, salt "grvpn-seal/v2", info = purpose), 32 bytes.
// Only the node holding that secret can open the envelope, so a CDN or proxy
// in front of the panel sees ciphertext only. Mirrors node/agent/nodecrypto.py
// and backend/agent/main.py (_seal_for_node).

import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";

export const SEAL_CAP = "seal-a256gcm";

export type SealedEnvelope = { v: 2; alg: "A256GCM"; kdf: "HKDF-SHA512"; iv: string; ct: string; tag: string };

const SALT = Buffer.from("grvpn-seal/v2");

function b64u(b: Buffer): string {
  return b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sealKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha512", Buffer.from(secret), SALT, Buffer.from(purpose), 32));
}

export function sealWith(secret: string, purpose: string, aad: string, plain: string | Buffer): SealedEnvelope {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(secret, purpose), iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(typeof plain === "string" ? Buffer.from(plain) : plain), c.final()]);
  return { v: 2, alg: "A256GCM", kdf: "HKDF-SHA512", iv: b64u(iv), ct: b64u(ct), tag: b64u(c.getAuthTag()) };
}

export function nodeCanUnseal(caps: unknown): boolean {
  return Array.isArray(caps) && caps.map(String).includes(SEAL_CAP);
}

/**
 * Heartbeat reply fragment for the account list: sealed when the node
 * advertises AES-256-GCM support; legacy nodes must upgrade (no plaintext fallback).
 */
export function usersFragment(
  nodeId: string,
  secret: string,
  caps: unknown,
  rev: string,
  users: unknown,
): Record<string, unknown> {
  if (secret && nodeCanUnseal(caps)) {
    return { usersRev: rev, usersSealed: sealWith(secret, "users", `users:${nodeId}`, JSON.stringify(users)) };
  }
  return { usersUpgradeRequired: true };
}
