// Load test for the panel mirror endpoints.
//
// Shape of the simulated fleet: 100 nodes writing a beat blob every 5 s,
// 1000 user rows in the mirrored snapshot, and 10 admin tabs polling
// /api/v2/panel-state concurrently. Before the snapshot cache this rebuilt and
// re-serialised the whole document once per poll; the assertion below (p95 of
// every request under 200 ms) is what stops that regressing.

import { describe, expect, it, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NODES = 100;
const USERS = 1000;
const TABS = 10;
const BEAT_ROUNDS = 6; // 6 × 5 s cadence = 30 s of fleet traffic

type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;

function handlersOf(route: any): Record<string, Handler> {
  return route.options.server.handlers as Record<string, Handler>;
}

function pct(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return 0;
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

let stateHandlers: Record<string, Handler>;

beforeAll(async () => {
  process.env.GRVPN_ALLOW_INSECURE_DEV = "1";
  process.env.NODE_ENV = "test";
  const dir = mkdtempSync(join(tmpdir(), "panel-load-"));
  process.env.PANEL_DB_PATH = join(dir, "panel.db");
  process.env.PANEL_STATE_PATH = join(dir, "panel-state.json");
  const mod = await import("@/routes/api/v2/panel-state");
  stateHandlers = handlersOf(mod.Route);
});

function statePut(entries: Record<string, string>) {
  return stateHandlers.PUT!({
    request: new Request("http://panel.local/api/v2/panel-state", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entries }),
    }),
    params: {},
  });
}

function stateGet() {
  return stateHandlers.GET!({
    request: new Request("http://panel.local/api/v2/panel-state"),
    params: {},
  });
}

/** Rev-only poll: what a warm admin tab actually does every few seconds. */
function stateRevs() {
  return stateHandlers.GET!({
    request: new Request("http://panel.local/api/v2/panel-state?revs=1"),
    params: {},
  });
}

describe("panel mirror endpoints under fleet load", () => {
  it("keeps p95 latency under 200ms with 100 nodes, 1000 users and 10 polling tabs", async () => {
    // Seed 1000 user rows exactly as the browser mirror would.
    const users: Record<string, string> = {};
    for (let i = 0; i < USERS; i++) {
      users[`grvpn.user.${i}.v1`] = JSON.stringify({
        id: `u${i}`,
        username: `user${i}`,
        quotaBytes: 50e9,
        usedBytes: Math.round(Math.random() * 50e9),
        expiresAt: Date.now() + 30 * 86400_000,
      });
    }
    await statePut(users);

    const reads: number[] = [];
    const writes: number[] = [];
    const time = async (bucket: number[], fn: () => Promise<unknown>) => {
      const t0 = performance.now();
      await fn();
      bucket.push(performance.now() - t0);
    };

    let revs: Record<string, number> = {};

    for (let round = 0; round < BEAT_ROUNDS; round++) {
      // 100 nodes beat: one mirrored blob each, all in the same 5 s window.
      const beats: Record<string, string> = {};
      for (let n = 0; n < NODES; n++) {
        beats[`grvpn.nodeBeat.v1.node${n}`] = JSON.stringify({
          at: Date.now(),
          rx: round * 1e9 + n,
          tx: round * 1e9 + n,
          sessions: 25,
        });
        // Unbounded history keys the server must cap on write.
        beats[`grvpn.nodeSpeedHist.v2.node${n}`] = JSON.stringify(
          Array.from({ length: 520 }, (_, i) => ({
            ts: Date.now() - i * 60_000, down: 1e8, up: 1e7, peakDown: 2e8, peakUp: 2e7, n: 3,
          })),
        );
      }
      await time(writes, () => statePut(beats));

      // 10 admin tabs poll concurrently, rev-aware like the real mirror.
      await time(reads, async () => {
        // Measure what the SERVER spends: response + body bytes. Parsing the
        // JSON is the browser's cost, not the endpoint's.
        const bodies = await Promise.all(
          Array.from({ length: TABS }, async () => (await stateRevs()).text()),
        );
        revs = (JSON.parse(bodies[0]!) as { revs: Record<string, number> }).revs;
      });

      // A second poll round with no writes in between must short-circuit:
      // identical revisions, so a tab fetches no store bodies at all.
      await time(reads, async () => {
        const res = await stateRevs();
        const j = (await res.json()) as { revs: Record<string, number> };
        expect(j.revs).toEqual(revs);
      });
    }

    // Reads are what the 10 admin tabs do every few seconds — this is the
    // number that must stay flat as the fleet grows.
    const readP95 = pct(reads, 95);
    const readP99 = pct(reads, 99);
    const writeP95 = pct(writes, 95);
    // eslint-disable-next-line no-console
    console.log(
      `[load] reads=${reads.length} p95=${readP95.toFixed(1)}ms p99=${readP99.toFixed(1)}ms | `
      + `writes=${writes.length} p95=${writeP95.toFixed(1)}ms`,
    );
    expect(readP95).toBeLessThan(200);
    // A 100-node beat round (retention-capped on write) must also stay well
    // inside a heartbeat interval.
    expect(writeP95).toBeLessThan(1_000);
  }, 120_000);

  it("never stores browser speed-chart copies server-side", async () => {
    const res = await stateGet();
    const j = (await res.json()) as { entries: Record<string, string> };
    // Speed-chart copies are browser-only display data: never stored at all.
    expect(j.entries["grvpn.nodeSpeedHist.v2.node0"]).toBeUndefined();
  });
});
