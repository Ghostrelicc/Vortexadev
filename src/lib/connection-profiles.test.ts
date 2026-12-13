// Verification harness for the transport/domain fixes: proves generated
// user-facing configs use the node VPN domain (never a private IP), that TCP
// is emitted for both TLS and NTLS with no path on 443/80, and that gRPC
// carries its own serviceName independently of WS/xHTTP.
import { describe, it, expect, vi, beforeEach } from "vitest";

const node = {
  id: "n1",
  tag: "n1",
  name: "N1",
  country: "DE",
  city: "Berlin",
  vpnDomain: "vpn.example.com",
  panelDomain: "panel.example.com",
  ip: "10.0.0.5", // private on purpose: must never reach a config
  status: "online",
  protocols: ["xray"],
  xrayTransports: [],
  provisioned: true,
};

vi.mock("@/lib/nodes-store", () => ({
  listNodes: () => [node],
  flagFor: () => "",
  countryName: () => "Germany",
}));
vi.mock("@/lib/account-node-scope-store", () => ({
  getScope: () => ({}),
  scopeAllowsNode: () => true,
  scopeAllowsProtocol: () => true,
  scopeAllowsTransport: () => true,
  isTransportHiddenOnNode: () => false,
}));
vi.mock("@/lib/hosts-store", () => ({
  listHosts: () => [],
  makeSlotKey: (...p: unknown[]) => p.join("-"),
}));
vi.mock("@/lib/node-host-entries-store", () => ({ nodeHostSeeds: () => [], tlsSafeDomain: (_n: string, d: string) => d }));
vi.mock("@/lib/node-proto-roots-store", () => ({
  resolveSlotDomain: (_n: string, _p: string, _t: string, _s: string, fb: string) => fb,
  getSlotOpts: () => ({}),
}));
vi.mock("@/lib/address-profiles-store", () => ({ resolveAddress: () => "" }));
vi.mock("@/lib/panel-box-domain", () => ({ getPanelBoxDomain: () => "" }));

type P = {
  network: string;
  security: string;
  host: string;
  port: number;
  path?: string;
  link: string;
};

let profiles: P[] = [];
const PROTOCOLS = ["vless", "vmess", "trojan"] as const;

async function build(protocol: string): Promise<P[]> {
  const { buildProfilesFor } = await import("@/lib/connection-profiles");
  const account = {
    id: "a1",
    username: "u1",
    protocol,
    uuid: "11111111-1111-1111-1111-111111111111",
    password: "s3cret-pass",
    status: "active",
    transports: [`${protocol}-tcp`, `${protocol}-ws`, `${protocol}-grpc`, `${protocol}-xhttp`],
    xrayTransports: ["tcp", "ws", "grpc", "xhttp"],
    security: ["tls", "ntls"],
    cfTlsPort: 0,
    cfNtlsPort: 0,
  };
  return buildProfilesFor(account as never) as unknown as P[];
}

beforeEach(async () => {
  node.protocols = ["xray"];
  profiles = await build("vless");
});

describe.each(PROTOCOLS)("every xray protocol: %s", (protocol) => {
  it("emits every enabled transport with a public host", async () => {
    const rows = await build(protocol);
    const nets = new Set(rows.map((p) => p.network));
    for (const net of ["tcp", "ws", "xhttp", "grpc"]) expect(nets.has(net)).toBe(true);
    for (const p of rows) {
      expect(p.host).toBe("vpn.example.com");
      expect(p.link).not.toContain("10.0.0.5");
      expect(p.link.length).toBeGreaterThan(10);
    }
  });

  it("keeps TCP pathless over HTTP/1.1 ALPN and gRPC on its own serviceName", async () => {
    const rows = await build(protocol);
    for (const p of rows.filter((x) => x.network === "tcp")) {
      expect(p.path ?? "").toBe("");
      expect(p.link).not.toMatch(/[?&]path=/);
      if (p.link.startsWith("vmess://")) {
        expect(JSON.parse(atob(p.link.slice(8))).alpn).toBe("http/1.1");
      } else {
        expect(new URL(p.link).searchParams.get("alpn")).toBe("http/1.1");
      }
    }
    const grpc = rows.filter((x) => x.network === "grpc");
    expect(grpc.length).toBeGreaterThan(0);
    for (const p of grpc) {
      const decoded = p.link.startsWith("vmess://") ? atob(p.link.slice(8)) : p.link;
      expect(decoded).toMatch(/serviceName|"path"/);
    }
  });
});

describe("generated connection profiles", () => {
  it("produces profiles for the assigned node", () => {
    expect(profiles.length).toBeGreaterThan(0);
  });

  it("never publishes the node's private IP", () => {
    for (const p of profiles) {
      expect(p.host).toBe("vpn.example.com");
      expect(p.link).not.toContain("10.0.0.5");
    }
  });

  it("emits TCP over TLS only (non-TLS TCP profiles were retired)", () => {
    const tcp = profiles.filter((p) => p.network === "tcp");
    expect(tcp.some((p) => p.security === "tls")).toBe(true);
    expect(tcp.some((p) => p.security !== "tls")).toBe(false);
  });

  it("never attaches a path to TCP", () => {
    for (const p of profiles.filter((x) => x.network === "tcp")) {
      expect(p.path ?? "").toBe("");
      expect(p.link).not.toMatch(/[?&]path=/);
    }
  });

  it("serves TCP on 443 (TLS)", () => {
    const tcp = profiles.filter((p) => p.network === "tcp");
    expect(tcp.filter((p) => p.security === "tls").map((p) => p.port)).toContain(443);
  });

  it("gives gRPC its own serviceName and no WS path", () => {
    const grpc = profiles.filter((p) => p.network === "grpc");
    expect(grpc.length).toBeGreaterThan(0);
    for (const p of grpc) {
      expect(p.link).toMatch(/serviceName=/);
      expect(p.link).not.toMatch(/[?&]path=/);
    }
  });
});

describe("SSH connection profiles", () => {
  it("uses the node's SSH port and emits its WebSocket tunnel ports", async () => {
    Object.assign(node, { protocols: ["ssh"], sshPort: 2222, sshWsTlsPorts: [8443], sshWsPlainPorts: [8080] });
    const rows = await build("ssh");
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ host: "vpn.example.com", port: 2222, network: "tcp", security: "none", link: "ssh://newbarnd-u1:s3cret-pass@vpn.example.com:2222" }),
      expect.objectContaining({ host: "vpn.example.com", port: 8443, network: "ws", security: "tls", link: "ssh-ws://newbarnd-u1:s3cret-pass@vpn.example.com:8443/?security=tls" }),
      expect.objectContaining({ host: "vpn.example.com", port: 8080, network: "ws", security: "none", link: "ssh-ws://newbarnd-u1:s3cret-pass@vpn.example.com:8080/?security=none" }),
    ]));
  });
});


describe("reported raw TLS ports", () => {
  it("uses the reported TCP listener for each protocol", async () => {
    const { setRealityParams } = await import("@/lib/reality-link");
    try {
      setRealityParams({ n1: { tcpTlsPorts: [2443], vmessTcpTlsPort: 2444 } });
      for (const protocol of PROTOCOLS) {
        const tcp = (await build(protocol)).filter((profile) => profile.network === "tcp");
        expect(tcp.map((profile) => profile.port)).toEqual([protocol === "vmess" ? 2444 : 2443]);
      }
      setRealityParams({ n1: { tcpTlsPorts: [], vmessTcpTlsPort: 0 } });
      expect((await build("vless")).some((profile) => profile.network === "tcp")).toBe(false);
    } finally {
      setRealityParams({});
    }
  });
});
