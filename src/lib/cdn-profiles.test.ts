import { describe, it, expect, vi } from "vitest";

const nodes = [
  { id: "sg1", tag: "SIN01", country: "SG", vpnDomain: "sg-sin01.edge.example.com", status: "online", protocols: ["xray"], provisioned: true },
  { id: "de1", tag: "FRA01", country: "DE", vpnDomain: "de-fra01.edge.example.com", status: "online", protocols: ["xray"], provisioned: true },
];

vi.mock("@/lib/nodes-store", () => ({
  listNodes: () => nodes,
  flagFor: () => "",
  countryName: (cc: string) => (cc === "SG" ? "Singapore" : "Germany"),
}));
vi.mock("@/lib/account-node-scope-store", () => ({
  getScope: () => ({}),
  scopeAllowsNode: () => true,
  scopeAllowsProtocol: () => true,
  scopeAllowsTransport: () => true,
  isTransportHiddenOnNode: () => false,
}));
vi.mock("@/lib/hosts-store", () => ({ listHosts: () => [], makeSlotKey: (...p: unknown[]) => p.join("-") }));
vi.mock("@/lib/node-host-entries-store", () => ({ nodeHostSeeds: () => [], tlsSafeDomain: (_n: string, d: string) => d }));
vi.mock("@/lib/node-proto-roots-store", () => ({
  resolveSlotDomain: (_n: string, _p: string, _t: string, _s: string, fb: string) => fb,
  getSlotOpts: () => ({}),
}));
vi.mock("@/lib/address-profiles-store", () => ({ resolveAddress: () => ({}) }));
vi.mock("@/lib/panel-box-domain", () => ({ getPanelBoxDomain: () => "" }));
vi.mock("@/lib/node-configs-store", () => ({ accountConfigIds: () => [], listNodeConfigs: () => [] }));

const account = {
  id: "a1",
  username: "ali",
  protocol: "vless",
  uuid: "11111111-1111-1111-1111-111111111111",
  status: "active",
  transports: ["vless-ws"],
  cfTlsPort: 0,
  cfNtlsPort: 0,
};

describe("CDN connection strings", () => {
  it("builds one full link per assigned node that dials the CDN and keeps the node as host and SNI", async () => {
    const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
    const out = buildCdnProfilesFor(account as never, [{ id: "c1", name: "TENGINE", url: "163.181.166.224" }]);
    expect(out).toHaveLength(2);
    const sg = out.find((p) => p.nodeId === "sg1")!;
    expect(sg.link.startsWith("vless://11111111-1111-1111-1111-111111111111@163.181.166.224:443?")).toBe(true);
    const q = new URL(sg.link.replace("vless://", "http://")).searchParams;
    expect(q.get("host")).toBe("sg-sin01.edge.example.com");
    expect(q.get("sni")).toBe("sg-sin01.edge.example.com");
    expect(q.get("security")).toBe("tls");
    expect(sg.label).toContain("Singapore SIN01");
    expect(sg.label.endsWith("TENGINE cdn")).toBe(true);
    expect(sg.cdn).toBe("TENGINE");
  });

  it("respects a CDN restricted to one node", async () => {
    const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
    const out = buildCdnProfilesFor(account as never, [{ id: "c1", name: "CF", url: "cf.example.net", nodeIds: ["de1"] }]);
    expect(out.map((p) => p.nodeId)).toEqual(["de1"]);
  });

  it("builds only non-TLS links on port 80 when the CDN selects non-TLS", async () => {
    const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
    const out = buildCdnProfilesFor(account as never, [{ id: "c1", name: "CF", url: "cf.example.net", tlsOnly: false, nodeIds: ["sg1"] }]);
    expect(out.map((p) => `${p.security}:${p.port}`)).toEqual(["none:80"]);
    expect(new URL(out[0].link.replace("vless://", "http://")).searchParams.get("security")).toBe("none");
  });
});

describe("CDN transports", () => {
  it("only builds WebSocket and xHTTP links, never HTTPUpgrade", async () => {
    const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
    const acc = { ...account, transports: ["vless-ws", "vless-httpupgrade", "vless-xhttp"] };
    const out = buildCdnProfilesFor(acc as never, [
      { id: "c1", name: "CF", url: "cf.example.net", nodeIds: ["sg1"], transports: ["ws", "httpupgrade", "xhttp"] },
    ]);
    expect(new Set(out.map((p) => p.network))).toEqual(new Set(["ws", "xhttp"]));
  });

  it("builds nothing for a CDN limited to HTTPUpgrade", async () => {
    const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
    const acc = { ...account, transports: ["vless-httpupgrade"] };
    const out = buildCdnProfilesFor(acc as never, [{ id: "c1", name: "CF", url: "cf.example.net", transports: ["httpupgrade"] }]);
    expect(out).toHaveLength(0);
  });
});

describe("CDN on a node without its own domain", () => {
  it("still builds links when the CDN has an origin domain", async () => {
    nodes.push({ id: "sg2", tag: "SIN02", country: "SG", vpnDomain: "", status: "online", protocols: ["xray"], provisioned: true } as never);
    try {
      const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
      const out = buildCdnProfilesFor(account as never, [
        { id: "c1", name: "Tengine", url: "163.181.166.224", address: "sg-sin05-tengine.cdn-gr.com", nodeIds: ["sg2"] },
      ]);
      expect(out).toHaveLength(1);
      const q = new URL(out[0].link.replace("vless://", "http://")).searchParams;
      expect(q.get("host")).toBe("sg-sin05-tengine.cdn-gr.com");
    } finally {
      nodes.pop();
    }
  });

  it("skips the node when the CDN has no origin domain either", async () => {
    nodes.push({ id: "sg2", tag: "SIN02", country: "SG", vpnDomain: "", status: "online", protocols: ["xray"], provisioned: true } as never);
    try {
      const { buildCdnProfilesFor } = await import("@/lib/connection-profiles");
      const out = buildCdnProfilesFor(account as never, [{ id: "c1", name: "Tengine", url: "163.181.166.224", nodeIds: ["sg2"] }]);
      expect(out).toHaveLength(0);
    } finally {
      nodes.pop();
    }
  });
});
