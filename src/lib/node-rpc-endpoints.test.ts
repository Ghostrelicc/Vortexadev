import { describe, expect, it, vi } from "vitest";
import { callNodeRpcHosts, nodeRpcHosts } from "./node-rpc-endpoints";

describe("added node control connections", () => {
  it("logs and account pushes dial the direct IPv4 before a CDN hostname", async () => {
    const hosts = nodeRpcHosts("sg-sin01.edge-grvpn.com", "13.212.195.91", "13.212.195.91");
    expect(hosts).toEqual(["13.212.195.91", "sg-sin01.edge-grvpn.com"]);
    const call = vi.fn(async (host: string) => {
      if (host !== "13.212.195.91") throw new Error("HTTP 521");
      return { ok: true, logs: { xray: "running" } };
    });
    expect(await callNodeRpcHosts(hosts, call)).toEqual({ ok: true, logs: { xray: "running" } });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("retries a refused or stale address using the next pinned endpoint", async () => {
    const call = vi.fn(async (host: string) => {
      if (host === "13.212.195.90") throw new Error("connect ECONNREFUSED 13.212.195.90:8443");
      return { ok: true };
    });
    expect(await callNodeRpcHosts(["13.212.195.90", "13.212.195.91"], call)).toEqual({ ok: true });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("does not retry a certificate mismatch or authentication failure", async () => {
    for (const message of ["fingerprint mismatch", "unauthorized"]) {
      const call = vi.fn(async () => { throw new Error(message); });
      await expect(callNodeRpcHosts(["13.212.195.91", "node.example.com"], call)).rejects.toThrow(message);
      expect(call).toHaveBeenCalledTimes(1);
    }
  });
});