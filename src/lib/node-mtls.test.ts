import { expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync, chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { X509Certificate, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { panelClientIdentity } from "./node-mtls.server";

it("enrolls a RSA-4096/SHA-512 public client certificate and proves mutual TLS rejects strangers", async () => {
  const directory = mkdtempSync(`${tmpdir()}/grvpn-mtls-`);
  const old = process.env.PANEL_STATE_DIR;
  process.env.PANEL_STATE_DIR = directory;
  try {
    const identity = await panelClientIdentity("node-a");
    const identityPath = `${directory}/node-mtls/${createHash("sha256").update("node-a").digest("hex")}.json`;
    chmodSync(identityPath, 0o644);
    expect((await panelClientIdentity("node-a")).cert).toBe(identity.cert);
    expect(statSync(identityPath).mode & 0o777).toBe(0o600);
    expect(statSync(`${directory}/node-mtls`).mode & 0o777).toBe(0o700);
    expect((await panelClientIdentity("node-b")).cert).not.toBe(identity.cert);
    expect(new X509Certificate(identity.cert).publicKey.asymmetricKeyDetails?.modulusLength).toBe(4096);
    const result = spawnSync(process.env.CRYPTO_TEST_PYTHON || "python3", ["node/tests/mtls_roundtrip.py", directory], { input: JSON.stringify(identity), encoding: "utf8" });
    expect(result.stderr).not.toContain("Traceback");
    expect(result.status).toBe(0);
    writeFileSync(identityPath, "corrupted");
    await expect(panelClientIdentity("node-a")).rejects.toThrow();
  } finally {
    if (old === undefined) delete process.env.PANEL_STATE_DIR;
    else process.env.PANEL_STATE_DIR = old;
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);