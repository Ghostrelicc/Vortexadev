// Demo heartbeat sender for the UI preview.
//
//   node scripts/demo-heartbeats.mjs
//
// The frontend's live fleet (node status, presence, per-account totals, the
// dashboard traffic graph) is built from node heartbeats, not from the mock
// panel API. This posts signed-shape beats for the demo nodes so screenshots
// show a living fleet. It only works with GRVPN_ALLOW_INSECURE_DEV=1 and a
// throwaway preview database; never run it against a real panel.

process.env.MOCK_API_SILENT = "1";

const { demoNodes, demoScopes, demoAccounts, demoConnections } = await import(
  "./mock-panel-api.mjs"
);

const BASE = process.env.PREVIEW_BASE || "http://localhost:8080";
const TICK_MS = 10_000;
const MB = 1024 * 1024;
const GB = 1024 * MB;

const nodes = demoNodes();
const scopes = demoScopes();
const accounts = demoAccounts();
const connections = demoConnections();

const accountById = new Map(accounts.map((a) => [a.id, a]));
const nodeOf = (accountId) => scopes[accountId]?.nodes?.[0] ?? "";

// Only the "healthy" nodes beat; us-nyc-02 stays in maintenance/offline.
const liveNodes = nodes.filter((n) => n.status !== "maintenance");

const sessionsByNode = new Map();
for (const conn of connections) {
  const nodeId = nodeOf(conn.accountId);
  if (!nodeId) continue;
  const list = sessionsByNode.get(nodeId) ?? [];
  list.push(conn);
  sessionsByNode.set(nodeId, list);
}

// Cumulative per-user counters. Start at zero so the ledger books the demo
// traffic from the moment this preview starts; seeding a lifetime total would
// be credited as one giant "current hour" spike.
const totals = new Map(); // nodeId -> user -> { down, up }
for (const node of liveNodes) {
  const ledger = new Map();
  for (const [accountId, scope] of Object.entries(scopes)) {
    if (scope.nodes?.[0] !== node.id) continue;
    const account = accountById.get(accountId);
    if (!account) continue;
    ledger.set(account.username, { down: 0, up: 0 });
  }
  totals.set(node.id, ledger);
}

const runStart = Date.now();
const startedAt = new Map(liveNodes.map((n) => [n.id, Date.now() - 86_400_000]));

function counters(node, ledger) {
  let down = 0;
  let up = 0;
  for (const v of ledger.values()) {
    down += v.down;
    up += v.up;
  }
  return { down, up };
}

function beatFor(node, tick) {
  const ledger = totals.get(node.id);
  const sessions = (sessionsByNode.get(node.id) ?? []).filter((c) => ledger.has(c.username));
  const active = new Set(sessions.map((c) => c.username));
  const onlineUsers = [...active];

  // Each connected user moves a plausible amount between beats.
  const deltaDown = {};
  const deltaUp = {};
  const delta = {};
  for (const user of onlineUsers) {
    const d = Math.round((2.4 + ((user.length * 7 + tick) % 9) * 0.6) * MB);
    const u = Math.round(d * 0.28);
    const row = ledger.get(user) ?? { down: 0, up: 0 };
    row.down += d;
    row.up += u;
    ledger.set(user, row);
    deltaDown[user] = d;
    deltaUp[user] = u;
    delta[user] = d + u;
  }
  const { down, up } = counters(node, ledger);

  const userTotalsByProto = {};
  const userTotalsDirectional = {};
  for (const [user, v] of ledger) {
    const account = accounts.find((a) => a.username === user);
    const plane = account?.protocol === "ssh" ? "ssh" : "xray";
    userTotalsByProto[user] = plane === "ssh"
      ? { ssh: v.down + v.up }
      : { xray: v.down + v.up };
    userTotalsDirectional[user] = { down: v.down, up: v.up };
  }

  const userIps = {};
  const userConns = {};
  for (const s of sessions) {
    const ips = userIps[s.username] ?? [];
    if (!ips.includes(s.ip)) ips.push(s.ip);
    userIps[s.username] = ips;
    userConns[s.username] = { ...(userConns[s.username] ?? {}), [s.ip]: 1 };
  }

  const seed = [...node.id].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  const cpu = 12 + ((seed + tick * 3) % 17);
  const ram = 31 + ((seed + tick) % 11);
  const disk = 22 + (seed % 13);

  return {
    nodeId: node.id,
    nodeUuid: node.uuid,
    version: node.version,
    agentPort: node.agentPort,
    installed: true,
    hello: tick === 1,
    vpnDomain: node.vpnDomain,
    panelDomain: node.panelDomain,
    fingerprint: (node.uuid.replace(/-/g, "") + "0".repeat(64)).slice(0, 64),
    cpu,
    ram,
    disk,
    cores: 8,
    ramTotalBytes: 16 * GB,
    ramUsedBytes: Math.round((16 * GB * ram) / 100),
    diskTotalBytes: 200 * GB,
    diskUsedBytes: Math.round((200 * GB * disk) / 100),
    nicIn: 8_331_000_000 + tick * 41 * MB,
    nicOut: 4_120_000_000 + tick * 18 * MB,
    vpsRxBytes: 8_331_000_000 + tick * 41 * MB,
    vpsTxBytes: 4_120_000_000 + tick * 18 * MB,
    rxBytes: down,
    txBytes: up,
    xrayRxBytes: node.protocols?.includes("xray") ? down : 0,
    xrayTxBytes: node.protocols?.includes("xray") ? up : 0,
    sshRxBytes: node.protocols?.includes("ssh") ? 0 : 0,
    sshTxBytes: node.protocols?.includes("ssh") ? 0 : 0,
    vpnSessions: sessions.length,
    onlineUsers,
    statsSource: "xray",
    sessions: sessions.map((s) => ({
      accountId: s.accountId,
      user: s.username,
      ip: s.ip,
      protocol: s.protocol === "ssh" ? "ssh" : "xray",
      service: s.protocol === "ssh" ? "ssh" : "xray",
      since: startedAt.get(node.id) ?? Date.now() - 3_600_000,
    })),
    userIps,
    userConns,
    userDelta: delta,
    userDeltaDown: deltaDown,
    userDeltaUp: deltaUp,
    userTotalsByProto,
    userTotalsDirectional,
    services: {
      xray: { installed: true, running: true, unit: "xray", state: "running" },
      ssh: { installed: true, running: true, unit: "ssh", state: "running" },
      zivpn: { installed: true, running: true, unit: "zivpn", state: "running" },
      nginx: { installed: true, running: true, unit: "nginx", state: "running" },
      stunnel: { installed: true, running: true, unit: "stunnel", state: "running" },
      agent: { installed: true, running: true, unit: "grvpn-agent", state: "running" },
    },
    nics: [
      {
        name: "eth0",
        up: true,
        speedMbps: 1_000,
        mtu: 1500,
        ip: node.ip,
        rxBytes: 8_331_000_000 + tick * 41 * MB,
        txBytes: 4_120_000_000 + tick * 18 * MB,
        rxBps: 126_400_000,
        txBps: 54_200_000,
      },
    ],
  };
}

async function send(node, tick) {
  const body = beatFor(node, tick);
  try {
    const res = await fetch(`${BASE}/api/public/node-heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`[demo-beats] ${node.id} → HTTP ${res.status} ${text.slice(0, 120)}`);
    }
  } catch (err) {
    console.warn(`[demo-beats] ${node.id} → ${err?.message ?? err}`);
  }
}

let tick = 0;
async function loop() {
  tick += 1;
  await Promise.all(liveNodes.map((n) => send(n, tick)));
  if (tick === 1) {
    console.log(`[demo-beats] beating ${liveNodes.length} nodes every ${TICK_MS / 1000}s (started ${new Date(runStart).toISOString()})`);
  }
  setTimeout(loop, TICK_MS);
}

console.log(`[demo-beats] target ${BASE}`);
await loop();
