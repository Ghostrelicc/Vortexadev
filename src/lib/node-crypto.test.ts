import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { signBoth, verifyBoth } from "./node-sig.server";
import { sealWith, usersFragment } from "./node-seal.server";

describe("node control-plane cryptography", () => {
  it("signs with SHA-512 and rejects SHA-256 after upgrade", () => {
    const pair = signBoth("test-node-key", "123.body");
    expect(pair.sig512).toHaveLength(128);
    expect(verifyBoth("test-node-key", "123.body", pair.sig256, pair.sig512, true).ok).toBe(true);
    expect(verifyBoth("test-node-key", "123.body", pair.sig256, undefined, true).ok).toBe(false);
    expect(verifyBoth("test-node-key", "123.changed", pair.sig256, pair.sig512, false).ok).toBe(false);
  });

  it("sends ciphertext, not plaintext account passwords, to upgraded nodes", () => {
    const out = usersFragment("node-a", "test-node-key", ["seal-a256gcm"], "r1", { ssh: [{ password: "fictional-password" }] });
    expect(out.users).toBeUndefined();
    expect(out.usersSealed).toMatchObject({ alg: "A256GCM", kdf: "HKDF-SHA512", v: 2 });
    expect(JSON.stringify(out)).not.toContain("fictional-password");
  });

  it("never falls back to plaintext credentials for legacy or misconfigured nodes", () => {
    expect(usersFragment("old-node", "test-key", [], "r1", { ssh: [{ password: "secret" }] })).toEqual({ usersUpgradeRequired: true });
    expect(usersFragment("new-node", "", ["seal-a256gcm"], "r1", { ssh: [{ password: "secret" }] })).toEqual({ usersUpgradeRequired: true });
  });

  it("Python node decrypts panel AES-256-GCM and rejects another key or node identity", () => {
    const env = sealWith("test-node-key", "users", "users:node-a", '{"ssh":[]}');
    const python = process.env.CRYPTO_TEST_PYTHON || "python3";
    const result = spawnSync(python, ["-c", `
import sys,json
sys.path.insert(0, 'node')
from agent.nodecrypto import unseal
env=json.loads(sys.stdin.read())
assert unseal('test-node-key','users','users:node-a',env)==b'{"ssh":[]}'
assert unseal('another-key','users','users:node-a',env) is None
assert unseal('test-node-key','users','users:node-b',env) is None
`], { input: JSON.stringify(env), encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});