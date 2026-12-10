import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./realtime-client", () => ({ subscribeRealtime: () => () => undefined }));

const KEY = "grvpn.testStore.v1";
// Each test boots a fresh page: drop the storage proxy a previous boot installed.
const originalStorage = window.localStorage;
function freshPage() {
  Object.defineProperty(window, "localStorage", { value: originalStorage, configurable: true, writable: true });
  delete (window as unknown as { __panelStorageProxy?: boolean }).__panelStorageProxy;
}

type Put = { entries: Record<string, string>; removed: string[]; base: Record<string, number> };

function server(opts: { value: string; rev: number; putStatuses: number[]; refuseWith?: string }) {
  const puts: Put[] = [];
  const statuses = [...opts.putStatuses];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (u.includes("panel-identity")) return json({ installId: "install-1" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Put;
      if (u.includes("/api/v2/panel-state") && Object.keys(body.entries).concat(body.removed).includes(KEY)) puts.push(body);
      const status = u.includes("/api/v2/panel-state") ? statuses.shift() ?? 200 : 200;
      if (status !== 200) return json({ ok: false, error: "restarting" }, status);
      if (opts.refuseWith !== undefined && u.includes("/api/v2/panel-state") && KEY in body.entries) {
        return json({ ok: true, changed: 0, revs: { [KEY]: opts.rev + 5 }, rejected: [KEY], current: { [KEY]: opts.refuseWith } });
      }
      return json({ ok: true, changed: 1, revs: { [KEY]: opts.rev + 1 }, rejected: [], current: {} });
    }
    if (u.includes("/api/panel/config")) return json({ ok: true, entries: {}, revs: {} });
    if (u.includes("/api/v2/panel-state")) {
      return json({ ok: true, entries: { [KEY]: opts.value }, revs: { [KEY]: opts.rev } });
    }
    return json({ ok: true });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { puts };
}

async function boot() {
  const mod = await import("./panel-mirror");
  const hydrated = new Promise<void>((resolve) =>
    window.addEventListener(mod.PANEL_MIRROR_HYDRATED, () => resolve(), { once: true }),
  );
  mod.startPanelMirror();
  await hydrated;
  return mod;
}

const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("panel saves are never lost", () => {
  beforeEach(() => {
    vi.resetModules();
    freshPage();
    localStorage.clear();
    localStorage.setItem("panelInstallId.v1", "install-1");
    localStorage.setItem("grvpn.localStamp.v1", String(Date.now()));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("re-sends a save the restarting panel answered with 503", async () => {
    const { puts } = server({ value: "[1]", rev: 3, putStatuses: [503, 200] });
    await boot();
    localStorage.setItem(KEY, "[1,2]");
    await until(() => puts.length >= 2, 4000);
    expect(puts[1]!.entries[KEY]).toBe("[1,2]");
    expect(puts[1]!.base[KEY]).toBe(3);
    await until(() => localStorage.getItem("panelPendingSaves.v1") === null);
  });

  it("keeps an unsent edit across a reload and sends it against the revision it was based on", async () => {
    localStorage.setItem(KEY, "[1,2]");
    localStorage.setItem("panelPendingSaves.v1", JSON.stringify({ [KEY]: 3 }));
    const { puts } = server({ value: "[1]", rev: 3, putStatuses: [200] });
    await boot();
    expect(localStorage.getItem(KEY)).toBe("[1,2]");
    await until(() => puts.length >= 1);
    expect(puts[0]!.entries[KEY]).toBe("[1,2]");
    expect(puts[0]!.base[KEY]).toBe(3);
  });

  it("a fresh browser loads the server copy and sends nothing back", async () => {
    localStorage.clear();
    localStorage.setItem("grvpn.localStamp.v1", String(Date.now()));
    const { puts } = server({ value: "[1,2,3]", rev: 9, putStatuses: [] });
    await boot();
    expect(localStorage.getItem(KEY)).toBe("[1,2,3]");
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.stringify(puts)).toBe("[]");
  });

  it("when the server refuses an outdated save, the browser shows the server copy instead", async () => {
    localStorage.setItem(KEY, "[]");
    localStorage.setItem("panelPendingSaves.v1", JSON.stringify({ [KEY]: 1 }));
    const { puts } = server({ value: "[1,2,3]", rev: 7, putStatuses: [200], refuseWith: "[1,2,3]" });
    await boot();
    await until(() => puts.length >= 1);
    await until(() => localStorage.getItem(KEY) === "[1,2,3]");
    expect(localStorage.getItem(KEY)).toBe("[1,2,3]");
  });
});
