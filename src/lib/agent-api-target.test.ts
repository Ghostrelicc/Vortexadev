// The server-owned push reads accounts from the FastAPI agent. nginx routes
// /api/ to the TanStack web server, which has no /accounts route, so calling
// our own origin answered 404 and every push shipped an empty user set.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const OLD = { ...process.env };

describe("agent API target", () => {
  beforeEach(() => {
    process.env['AGENT_URL'] = "http://127.0.0.1:37301";
    process.env['JWT_SECRET'] = "test-secret";
  });
  afterEach(() => {
    process.env = { ...OLD };
    vi.restoreAllMocks();
  });

  it("targets AGENT_URL at the ROOT (no /api prefix) for internal calls", async () => {
    const { internalAgentCall, agentFetch } = await import("@/lib/fleet.server");
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(String(url));
      return new Response("[]", { status: 200 });
    });
    await agentFetch(internalAgentCall(), "/accounts");
    expect(seen).toEqual(["http://127.0.0.1:37301/accounts"]);
  });

  it("uses AGENT_URL for browser-initiated calls too, keeping the cookie", async () => {
    const { agentCallFrom, agentFetch } = await import("@/lib/fleet.server");
    const seen: Array<{ url: string; cookie: string }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), cookie: (init.headers as Record<string, string>)["cookie"] ?? "" });
      return new Response("[]", { status: 200 });
    });
    const req = new Request("https://panel.example.com/api/nodes/x/push-users", {
      headers: { cookie: "token=abc" },
    });
    await agentFetch(agentCallFrom(req), "/accounts");
    expect(seen[0]?.url).toBe("http://127.0.0.1:37301/accounts");
    expect(seen[0]?.cookie).toBe("token=abc");
  });

  it("falls back to the panel origin + /api when AGENT_URL is unset", async () => {
    delete process.env['AGENT_URL'];
    const { internalAgentCall, agentFetch } = await import("@/lib/fleet.server");
    process.env.PANEL_ORIGIN = "http://127.0.0.1:8080";
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(String(url));
      return new Response("[]", { status: 200 });
    });
    await agentFetch(internalAgentCall(), "/accounts");
    expect(seen).toEqual(["http://127.0.0.1:8080/api/accounts"]);
  });
});
