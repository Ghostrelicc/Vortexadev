import { afterEach, describe, expect, it, vi } from "vitest";
import { Route, isBotRoute } from "@/routes/api/public/bot/api/$";
import { upstreamRaw } from "@/lib/panel-upstream.server";

vi.mock("@/lib/panel-upstream.server", () => ({
  upstreamRaw: vi.fn().mockResolvedValue({ status: 200, body: '{"plans":[]}' }),
}));

const catalog = "https://panel.test/api/public/bot/api/bot/catalog?telegram_id=42";
const get = (request: Request, splat = "bot/catalog") =>
  (Route as unknown as {
    options: { server: { handlers: { GET: (context: {
      request: Request;
      params: { _splat: string };
    }) => Promise<Response> } } };
  }).options.server.handlers.GET({ request, params: { _splat: splat } });

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("Telegram API gateway", () => {
  it("authenticates the bot and preserves the catalog query", async () => {
    vi.stubEnv("BOT_INTERNAL_TOKEN", "test-token");
    expect((await get(new Request(catalog))).status).toBe(401);
    expect(upstreamRaw).not.toHaveBeenCalled();
    const response = await get(new Request(catalog, { headers: { "x-internal-token": "test-token" } }));
    expect(response.status).toBe(200);
    expect(upstreamRaw).toHaveBeenCalledWith("/bot/catalog?telegram_id=42", expect.objectContaining({ method: "GET" }));
  });

  it("allows the exact gift, logs and user operations used by the bot", () => {
    expect(isBotRoute("POST", "/gift-codes/redeem")).toBe(true);
    expect(isBotRoute("GET", "/logs")).toBe(true);
    expect(isBotRoute("PATCH", "/users/42/points")).toBe(true);
    expect(isBotRoute("POST", "/users/42/reset-trial")).toBe(true);
    expect(isBotRoute("POST", "/plans")).toBe(false);
    expect(isBotRoute("DELETE", "/settings")).toBe(false);
    expect(isBotRoute("GET", "/bot/catalog/unused")).toBe(false);
  });

  it("keeps the upstream status and JSON error for an unavailable plan", async () => {
    vi.stubEnv("BOT_INTERNAL_TOKEN", "test-token");
    vi.mocked(upstreamRaw).mockResolvedValueOnce({ status: 404, body: '{"detail":"Plan not found"}' });
    const response = await get(new Request(catalog, { headers: { "x-internal-token": "test-token" } }), "plans");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ detail: "Plan not found" });
  });
});
