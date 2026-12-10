import { expect, it, vi } from "vitest";
const saved = vi.hoisted(() => ({ rev: "public-r1", publicKey: "public", shortId: "0123456789abcdef", serverName: "vpn.test", fingerprint: "chrome", updatedAt: 1 }));
vi.mock("@/lib/panel-store.server", () => ({ kvGet: vi.fn(() => saved), kvPut: vi.fn() }));
vi.mock("@/lib/panel-security", () => ({ getNodeSecret: () => "test-key" }));
import { realityAckFor } from "./reality-keys.server";

it("heartbeat never distributes panel REALITY private keys", () => {
  const reply = realityAckFor("node-a", "stale-rev");
  expect(reply).toHaveProperty("settingsSealed");
  expect(reply).not.toHaveProperty("privateKey");
  expect(reply).not.toHaveProperty("sealed");
  expect(realityAckFor("node-a", "public-r1")).toBeNull();
});