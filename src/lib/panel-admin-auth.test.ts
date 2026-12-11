import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin } from "@/lib/panel-security";
import panelServer from "@/server";
import { Route as KvRoute } from "@/routes/api/panel/kv.$key";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { Route as TrafficRoute } from "@/routes/api/traffic";

const secret = "test-panel-jwt-secret";

function session(claims: object) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

describe("admin API authentication", () => {
  beforeEach(() => {
    vi.stubEnv("JWT_SECRET", secret);
    vi.stubEnv("GRVPN_ALLOW_INSECURE_DEV", "0");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("rejects anonymous traffic requests before invoking the ledger", async () => {
    const route = TrafficRoute as unknown as {
      options: { server: { handlers: { GET: (context: { request: Request }) => Promise<Response> } } };
    };
    const request = new Request("https://panel.example/api/traffic");
    const response = await route.options.server.handlers.GET({ request });
    expect(response.status).toBe(401);
  });

  it("requires authentication on the traffic totals fallback at both mount paths", async () => {
    for (const path of ["/api/traffic/totals", "/dash/api/traffic/totals"]) {
      const response = await panelServer.fetch(new Request(`https://panel.example${path}`), {}, {});
      expect(response.status).toBe(401);
    }
  });

  it.each(["nodeConfigs.v1", "accountConfigs.v1"])("patches %s without clearing unrelated rows", async (key) => {
    const token = session({ sub: "operator", exp: Date.now() / 1000 + 60 });
    const storageKey = `panel:kv:${key}`;
    const previous = kvGet(storageKey);
    kvPut(storageKey, { first: ["first-profile"] });
    const route = KvRoute as unknown as {
      options: { server: { handlers: { PUT: (context: {
        request: Request;
        params: { key: string };
      }) => Promise<Response> } } };
    };
    const put = (patch: object, remove: string[] = []) => route.options.server.handlers.PUT({
      params: { key },
      request: new Request(`https://panel.example/api/panel/kv/${key}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ patch, remove }),
      }),
    });
    try {
      const responses = await Promise.all([put({ second: ["second-profile"] }), put({ third: ["third-profile"] })]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      expect(kvGet(storageKey)).toEqual({
        first: ["first-profile"], second: ["second-profile"], third: ["third-profile"],
      });
      const removal = await put({}, ["second"]);
      expect((await removal.json()).value).toEqual({ first: ["first-profile"], third: ["third-profile"] });
    } finally {
      kvPut(storageKey, previous);
    }
  });

  it("accepts a current admin cookie or bearer session", () => {
    const token = session({ sub: "operator", exp: Date.now() / 1000 + 60 });
    expect(requireAdmin(new Request("https://panel.example", { headers: { cookie: `token=${token}` } }))).toBeNull();
    expect(requireAdmin(new Request("https://panel.example", { headers: { authorization: `Bearer ${token}` } }))).toBeNull();
  });

  it("requires a subject and an expiry on signed credentials", () => {
    for (const claims of [{ sub: "operator" }, { exp: Date.now() / 1000 + 60 }, { sub: "operator", exp: 1 }]) {
      const request = new Request("https://panel.example", { headers: { authorization: `Bearer ${session(claims)}` } });
      expect(requireAdmin(request)?.status).toBe(401);
    }
  });

  it("keeps production closed even if preview mode is set", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("GRVPN_ALLOW_INSECURE_DEV", "1");
    expect(requireAdmin(new Request("https://panel.example"))?.status).toBe(401);
  });
});
