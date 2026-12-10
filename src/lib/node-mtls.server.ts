import "reflect-metadata";
import { webcrypto, createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync, chmodSync } from "node:fs";
import { X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags, ExtendedKeyUsageExtension, PemConverter } from "@peculiar/x509";

export type PanelClientIdentity = { cert: string; key: string };
const pending = new Map<string, Promise<PanelClientIdentity>>();

/** Panel-owned client identity; node server/REALITY private keys never enter the panel. */
export function panelClientIdentity(nodeId: string): Promise<PanelClientIdentity> {
  const directory = `${process.env.PANEL_STATE_DIR || "/etc/autoscript"}/node-mtls`;
  const id = createHash("sha256").update(nodeId).digest("hex");
  const path = `${directory}/${id}.json`;
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")) as PanelClientIdentity;
    if (!saved.cert?.includes("BEGIN CERTIFICATE") || !saved.key?.includes("BEGIN PRIVATE KEY")) throw new Error("Invalid stored panel client identity; restore its backup rather than replace enrolled keys");
    // Tightening permissions is best-effort: a file owned by another user
    // (e.g. created by root during install) must not break enrollment.
    try { chmodSync(directory, 0o700); chmodSync(path, 0o600); } catch { /* keep the enrolled identity */ }
    return Promise.resolve(saved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return Promise.reject(error);
  }
  const current = pending.get(path);
  if (current) return current;
  const task = (async () => {
    const crypto = webcrypto as unknown as Crypto;
    const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-512" }, true, ["sign", "verify"]);
    const certificate = await X509CertificateGenerator.createSelfSigned({
      name: `CN=grvpn-panel-${id.slice(0, 16)}`,
      keys,
      signingAlgorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" },
      notBefore: new Date(Date.now() - 300_000),
      notAfter: new Date(Date.now() + 3650 * 86400_000),
      extensions: [new BasicConstraintsExtension(true, undefined, true), new KeyUsagesExtension(KeyUsageFlags.digitalSignature | KeyUsageFlags.keyCertSign, true), new ExtendedKeyUsageExtension(["1.3.6.1.5.5.7.3.2"])],
    }, crypto);
    const identity = { cert: certificate.toString("pem"), key: PemConverter.encode(await crypto.subtle.exportKey("pkcs8", keys.privateKey), "PRIVATE KEY") };
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try { chmodSync(directory, 0o700); } catch { /* directory owned by another user */ }
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(identity), { mode: 0o600, flag: "wx" });
    // Publish without replacing a sibling process's enrolled identity.
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return JSON.parse(readFileSync(path, "utf8")) as PanelClientIdentity;
    } finally {
      unlinkSync(temporary);
    }
    return identity;
  })();
  pending.set(path, task);
  void task.finally(() => pending.delete(path)).catch(() => {});
  return task;
}