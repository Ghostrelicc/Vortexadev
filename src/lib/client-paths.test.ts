import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CLIENT_PATH_TABLE, ALL_CLIENT_PATHS, pathsForMode } from "./client-paths";

// The generator and the nginx template must never silently diverge: a path the
// panel can put in a client profile with no matching nginx location is exactly
// the failure that produced "unexpected response version. Expecting 0 but
// actually 111" on a vless xHTTP auto profile hitting /gateway.
const TPL = readFileSync(resolve(process.cwd(), "backend/nginx/panel.conf.tpl"), "utf8");

// Every server block that fronts VPN traffic must carry the whole table, so
// the check runs per block rather than once over the file.
function vpnServerBlocks(): string[] {
  return TPL.split(/\nserver\s*\{/).filter((b) => b.includes("location") && b.includes("proxy_pass"));
}

describe("client path table", () => {
  it("covers ws, httpupgrade and all four xHTTP modes for all three protocols", () => {
    expect(CLIENT_PATH_TABLE).toHaveLength(18);
    for (const mode of ["auto", "stream-up", "stream-one", "packet-up"] as const) {
      expect(pathsForMode(mode)).toHaveLength(3);
    }
  });

  it("uses a distinct path per xHTTP mode+protocol pair", () => {
    const xhttp = CLIENT_PATH_TABLE.filter((p) => p.transport === "xhttp");
    const keyed = new Map<string, string>();
    for (const p of xhttp) {
      const prev = keyed.get(p.path);
      // /upload & co. are shared by plain xhttp and stream-up on purpose;
      // no other mode may reuse another mode's path.
      if (prev) expect([prev, p.mode].sort()).toEqual(["stream-up", "stream-up"]);
      keyed.set(p.path, p.mode);
    }
    expect(xhttp.map((p) => p.path)).toContain("/gateway");
  });

  it("has an nginx location block for every path the generator can produce", () => {
    const missing = ALL_CLIENT_PATHS.filter(
      (p) => !new RegExp(`location\\s+(=|\\^~)\\s+${p}(\\s|\\{)`).test(TPL),
    );
    expect(missing).toEqual([]);
  });

  it("proxies every path to an upstream that the template actually defines", () => {
    for (const path of ALL_CLIENT_PATHS) {
      const m = TPL.match(new RegExp(`location\\s+(?:=|\\^~)\\s+${path}(?:\\s|\\{)[\\s\\S]{0,300}?proxy_pass\\s+http://([^;\\s]+)`));
      expect(m, `no proxy_pass for ${path}`).toBeTruthy();
      const target = m![1];
      if (!target.startsWith("127.0.0.1:")) {
        expect(TPL, `undefined upstream ${target} for ${path}`).toContain(`upstream ${target} `);
      }
    }
  });

  it("repeats the full table in every VPN-facing server block (http and TLS)", () => {
    for (const block of vpnServerBlocks()) {
      if (!block.includes("/gateway")) continue; // panel-only blocks
      const missing = ALL_CLIENT_PATHS.filter(
        (p) => !new RegExp(`location\\s+(=|\\^~)\\s+${p}(\\s|\\{)`).test(block),
      );
      expect(missing).toEqual([]);
    }
  });

  it("keeps the shell audit script in sync with the table", () => {
    const sh = readFileSync(resolve(process.cwd(), "scripts/verify-xhttp-paths.sh"), "utf8");
    for (const p of ALL_CLIENT_PATHS) expect(sh).toContain(`"${p}|`);
  });

  it("keeps the node agent audit in sync with the table", () => {
    const py = readFileSync(resolve(process.cwd(), "node/agent/services/pathaudit.py"), "utf8");
    for (const p of ALL_CLIENT_PATHS) expect(py).toContain(`("${p}"`);
  });
});
