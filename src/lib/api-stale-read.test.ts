import { afterEach, describe, expect, it, vi } from "vitest";

describe("account list after creating an account", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a list read that started before the create does not hide the new account", async () => {
    let accounts = ["alice"];
    let releaseFirst: () => void = () => {};
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        accounts = [...accounts, "bob"];
        return new Response("{}", { status: 200 });
      }
      call++;
      const snapshot = [...accounts];
      if (call === 1) await new Promise<void>((r) => { releaseFirst = r; });
      return new Response(JSON.stringify(snapshot), { status: 200 });
    }));
    const { req } = await import("./api");
    const stale = req<string[]>("/accounts");           // list read starts
    await new Promise((r) => setTimeout(r, 0));
    await req("/accounts", { method: "POST", body: "{}" }); // account created meanwhile
    releaseFirst();
    expect(await stale).toContain("bob");
    expect(await req<string[]>("/accounts")).toContain("bob");
  });
});
