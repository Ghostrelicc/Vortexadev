import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSqliteState } from "./panel-store.server";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("panel update recovery", () => {
  it("recovers node domains and the 2048 GiB traffic limit from sqlite KV", () => {
    const dir = mkdtempSync(join(tmpdir(), "update-recovery-"));
    dirs.push(dir);
    const path = join(dir, "panel.db");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, json TEXT NOT NULL)");
    const nodes = [{ id: "it-mil-01", vpnDomain: "vpn.example.com", trafficLimitGiB: 2048 }];
    const hosts = { "it-mil-01": [{ id: "domain-1", address: "extra.example.com", tls: true }] };
    const put = db.prepare("INSERT INTO kv (key, json) VALUES (?, ?)");
    put.run("panel:kv:nodes.v1", JSON.stringify(nodes));
    put.run("panel:kv:nodeHostEntries.v1", JSON.stringify(hosts));
    put.run("panelInstallId.v1", JSON.stringify("same-install"));
    db.close();
    const recovered = readSqliteState(path);
    expect(recovered?.kv["panel:kv:nodes.v1"]).toEqual(nodes);
    expect(recovered?.kv["panel:kv:nodeHostEntries.v1"]).toEqual(hosts);
    expect(recovered?.kv["panelInstallId.v1"]).toBe("same-install");
  });

  it("panel cleanup preserves units shipped by the installed node", () => {
    const dir = mkdtempSync(join(tmpdir(), "update-units-"));
    dirs.push(dir);
    const units = join(dir, "units");
    mkdirSync(units);
    for (const name of ["autoscript-node.service", "autoscript-node-ssh-ws.service", "autoscript-node-stunnel.service", "autoscript-node-logclean.timer", "autoscript-obsolete.service"]) {
      writeFileSync(join(units, name), "unit");
    }
    const source = readFileSync("backend/cli.sh", "utf8");
    const start = source.indexOf("purge_legacy_runtime() {");
    const end = source.indexOf("systemctl daemon-reload", start);
    const cleanup = source.slice(start, end).replaceAll("/etc/systemd/system", units.replace(/\\/g, "/"));
    execFileSync("bash", ["-c", `say() { :; }; warn() { :; }; systemctl() { :; }; INSTALL_ROOT="$1"; ${cleanup}\n}\npurge_legacy_runtime`, "test", dir.replace(/\\/g, "/")]);
    expect(existsSync(join(units, "autoscript-node.service"))).toBe(true);
    expect(existsSync(join(units, "autoscript-node-ssh-ws.service"))).toBe(true);
    expect(existsSync(join(units, "autoscript-node-stunnel.service"))).toBe(true);
    expect(existsSync(join(units, "autoscript-node-logclean.timer"))).toBe(true);
    expect(existsSync(join(units, "autoscript-obsolete.service"))).toBe(false);
  });
});