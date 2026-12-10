// Local-only mock of the legacy FastAPI panel API (port 8002).
//
// Purpose: make the UI reviewable with realistic data when the real Python
// agent is not running. It is never bundled into the app and is only started
// by `scripts/preview-demo.mjs` (or manually: `node scripts/mock-panel-api.mjs`).
//
// The frontend resolves `panelApiBase(..., development)` to
// http://localhost:8002 on loopback, so this server is what the browser talks
// to during a demo preview. Reads are deterministic-ish (dates relative to the
// process start) so screenshots stay stable.

import http from "node:http";

const PORT = Number(process.env.MOCK_API_PORT || 8002);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const giB = (n) => Math.round(n * 1024 ** 3);

export const DEMO_NODE_IDS = ["nl-ams-01", "de-fra-01", "sg-sin-01", "us-nyc-01", "us-nyc-02"];

export function demoNodes() {
  const t = Date.now();
  const base = {
    agentPort: 8443,
    sshPort: 22,
    sshWsTlsPorts: [443, 2053, 2083, 2087, 2096, 8443],
    sshWsPlainPorts: [80, 8080, 8880, 2052, 2082, 2086, 2095],
    allowedPanelIps: [],
    bearerSecret: "demo-secret-not-real",
    mTlsFingerprint: "",
    protocols: ["xray", "ssh"],
    addonProtocols: ["wireguard", "mtproto"],
    xrayTransports: ["vless-reality-tcp", "vless-ws", "vless-xhttp", "vmess-ws", "trojan-ws"],
    xhttpMode: ["auto", "stream-one"],
    trafficLimitGiB: 0,
    status: "enabled",
    lastSeenAt: t - 21_000,
    installedAt: t - 84 * DAY,
    downServices: [],
    lastError: "",
    version: "2.49.3",
    isMaster: false,
    provisioned: true,
    createdAt: t - 92 * DAY,
    adminEditedAt: t - 20_000,
  };
  return [
    {
      ...base,
      id: "nl-ams-01",
      uuid: "8f1f0b93-2e10-4a6a-8a1a-14a8b8f2c101",
      country: "NL",
      city: "ams",
      seq: 1,
      tag: "ams01",
      ip: "203.0.113.21",
      panelDomain: "ams01.panel.vortexa.io",
      vpnDomain: "vpn.vortexa.io",
      trafficUsedBytes: giB(780),
      providerId: "prov-leaseweb",
      providerPlanId: "ls-1",
    },
    {
      ...base,
      id: "de-fra-01",
      uuid: "5a3c96c1-7f37-4d20-9f40-4c4a6f2d6b42",
      country: "DE",
      city: "fra",
      seq: 1,
      tag: "fra01",
      ip: "203.0.113.34",
      panelDomain: "fra01.panel.vortexa.io",
      vpnDomain: "vpn.vortexa.io",
      trafficUsedBytes: giB(412),
      providerId: "prov-hetzner",
      providerPlanId: "cx22",
    },
    {
      ...base,
      id: "sg-sin-01",
      uuid: "2d2dfc48-9c43-4b5b-b9c6-5d7bf1a4e233",
      country: "SG",
      city: "sin",
      seq: 1,
      tag: "sin01",
      ip: "203.0.113.58",
      panelDomain: "sin01.panel.vortexa.io",
      vpnDomain: "vpn.vortexa.io",
      xrayTransports: ["vless-reality-tcp", "vless-ws", "vless-grpc", "vmess-ws"],
      trafficUsedBytes: giB(226),
      providerId: "prov-vultr",
      providerPlanId: "vc2-1c-1gb",
    },
    {
      ...base,
      id: "us-nyc-01",
      uuid: "a6d5c2e8-77a2-4b6f-9f3c-1e0a2b3c4d05",
      country: "US",
      city: "nyc",
      seq: 1,
      tag: "nyc01",
      ip: "198.51.100.24",
      panelDomain: "nyc01.panel.vortexa.io",
      vpnDomain: "vpn.vortexa.io",
      isMaster: true,
      lastSeenAt: t,
      trafficUsedBytes: giB(1_280),
    },
    {
      ...base,
      id: "us-nyc-02",
      uuid: "b7e6d3f9-88b3-4c70-8a4d-2f1b3c4d5e16",
      country: "US",
      city: "nyc",
      seq: 2,
      tag: "nyc02",
      ip: "198.51.100.25",
      panelDomain: "nyc02.panel.vortexa.io",
      vpnDomain: "vpn.vortexa.io",
      status: "maintenance",
      lastSeenAt: t - 31 * 60_000,
      downServices: [],
      trafficUsedBytes: giB(96),
    },
  ];
}

export function demoAccounts() {
  return accounts();
}

export function demoConnections() {
  return connections();
}

/** Account → node assignments used by the preview seed. */
export function demoScopes() {
  const map = {
    "acct-aurora": "nl-ams-01",
    "acct-nightjar": "de-fra-01",
    "acct-cobalt": "us-nyc-01",
    "acct-atlaslynx": "us-nyc-01",
    "acct-silverbrook": "nl-ams-01",
    "acct-emberfox": "nl-ams-01",
    "acct-quietharbor": "nl-ams-01",
    "acct-northwind": "de-fra-01",
    "acct-lumenbee": "sg-sin-01",
    "acct-driftwood": "sg-sin-01",
    "acct-kestrelco": "nl-ams-01",
    "acct-wavelength": "de-fra-01",
    "acct-frostbyte": "de-fra-01",
    "acct-ambertrail": "de-fra-01",
    "acct-pixeltide": "sg-sin-01",
    "acct-monsoonjay": "us-nyc-02",
  };
  const out = {};
  for (const [accountId, nodeId] of Object.entries(map)) {
    out[accountId] = {
      accountId,
      nodes: [nodeId],
      earningsNodeHistory: [nodeId],
      restricted: true,
      protoByNode: {},
    };
  }
  return out;
}

const PLANS = [
  {
    id: "plan-starter",
    name: "Starter",
    mode: "quota",
    priceCents: 500,
    priceUsdCents: 500,
    durationDays: 30,
    quotaGb: 50,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 2,
    active: true,
    protocol: "vless",
    showRaw: false,
  },
  {
    id: "plan-standard",
    name: "Standard",
    mode: "quota",
    priceCents: 900,
    priceUsdCents: 900,
    durationDays: 30,
    quotaGb: 150,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 3,
    active: true,
    protocol: "vless",
    showRaw: true,
  },
  {
    id: "plan-pro",
    name: "Pro",
    mode: "quota",
    priceCents: 1_500,
    priceUsdCents: 1_500,
    durationDays: 30,
    quotaGb: 300,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 5,
    active: true,
    protocol: "",
    showRaw: true,
  },
  {
    id: "plan-elite",
    name: "Elite",
    mode: "unlimited",
    priceCents: 2_500,
    priceUsdCents: 2_500,
    durationDays: 30,
    quotaGb: 0,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 8,
    active: true,
    protocol: "",
    showRaw: true,
  },
  {
    id: "plan-trial",
    name: "Trial 3 days",
    mode: "quota",
    priceCents: 0,
    durationDays: 3,
    quotaGb: 5,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 1,
    active: true,
    protocol: "vless",
    showRaw: false,
  },
  {
    id: "plan-legacy",
    name: "Legacy 100 GB",
    mode: "quota",
    priceCents: 700,
    durationDays: 30,
    quotaGb: 100,
    speedUpKbps: 0,
    speedDnKbps: 0,
    ipLimit: 2,
    active: false,
    protocol: "vmess",
    showRaw: false,
  },
];

function accounts() {
  const t = Date.now();
  const rows = [
    ["acct-aurora", "vless", "Aurora", 186, 300, 12, "active", "plan-pro", 3, 4],
    ["acct-nightjar", "vmess", "Nightjar", 92, 200, 25, "active", "plan-standard", 3, 2],
    ["acct-cobalt", "trojan", "Cobalt", 240, 300, 4, "active", "plan-pro", 5, 1],
    ["acct-atlaslynx", "ssh", "AtlasLynx", 34, 100, 18, "active", "plan-standard", 2, 1],
    ["acct-silverbrook", "ssh", "SilverBrook", 51, 100, 29, "active", "plan-standard", 2, 0],
    ["acct-emberfox", "vless", "EmberFox", 6, 30, 1.4, "trial", "plan-trial", 1, 0],
    ["acct-quietharbor", "vless", "QuietHarbor", 44, 150, 33, "active", "plan-standard", 3, 1],
    ["acct-northwind", "vmess", "Northwind", 118, 150, 8, "suspended", "plan-standard", 3, 0],
    ["acct-lumenbee", "vless", "LumenBee", 300, 300, -2, "expired", "plan-pro", 5, 0],
    ["acct-driftwood", "trojan", "Driftwood", 73, 200, 21, "active", "plan-pro", 5, 1],
    ["acct-kestrelco", "ssh", "KestrelCo", 68, 100, 15, "active", "plan-standard", 2, 1],
    ["acct-wavelength", "vless", "Wavelength", 12, 100, 41, "active", "plan-starter", 2, 1],
    ["acct-frostbyte", "wireguard", "FrostByte", 25, 100, 7, "active", "plan-starter", 2, 1],
    ["acct-ambertrail", "amneziawg", "AmberTrail", 41, 150, 14, "active", "plan-standard", 2, 0],
    ["acct-pixeltide", "vless", "PixelTide", 88, 150, 6, "active", "plan-standard", 3, 1],
    ["acct-monsoonjay", "ssh", "MonsoonJay", 99, 100, 0.5, "locked", "plan-standard", 1, 0],
  ];
  return rows.map(([id, protocol, username, usedGb, quotaGb, days, status, planId, ipLimit, online], i) => ({
    id,
    protocol,
    username,
    password: protocol === "ssh" ? `pw-${i + 1}-${id.slice(-4)}` : undefined,
    uuid: protocol === "xray" || protocol === "vless" || protocol === "vmess" || protocol === "trojan"
      ? `d0e1f2a3-b4c5-4d6e-8f90-a1b2c3d4${String(i).padStart(4, "0")}`
      : undefined,
    accountUuid: id,
    expiresAt: iso(t + days * DAY),
    createdAt: iso(t - (90 - i * 3) * DAY),
    ipLimit,
    speedUpKbps: 0,
    speedDnKbps: 0,
    quotaGb,
    usedBytes: giB(usedGb),
    online,
    status,
    planId,
    telegramId: `72${1000000 + i * 137}`,
    note: i === 5 ? "3-day trial, no renewal" : i === 8 ? "Expired 2 days ago" : undefined,
    transports: protocol === "ssh" || protocol === "wireguard" || protocol === "amneziawg"
      ? undefined
      : ["vless-ws", "vless-reality-tcp"],
    flow: "",
    subscriptionToken: `sub_${id.replace("acct-", "")}_${i}9x`,
    xhttpMode: "auto",
    dailyQuotaGb: 0,
    trial: status === "trial",
    showRaw: true,
    cdnIds: i % 5 === 0 ? ["cdn-cloudflare"] : [],
    cdnOnly: false,
    resetEnabled: false,
    resetIntervalDays: 0,
    lastResetAt: iso(t - (i + 1) * DAY),
    localUsedBytes: 0,
  }));
}

function connections() {
  const t = Date.now();
  const rows = [
    ["conn-001", "Aurora", "vless", "203.0.113.77", "NL", "Amsterdam", "iPhone 15 Pro", "acct-aurora", 18, 5, 25],
    ["conn-002", "Nightjar", "vmess", "203.0.113.84", "DE", "Frankfurt", "MacBook Pro", "acct-nightjar", 42, 7, 61],
    ["conn-003", "QuietHarbor", "vless", "203.0.113.91", "NL", "Amsterdam", "Pixel 9", "acct-quietharbor", 36, 3, 9],
    ["conn-004", "Driftwood", "trojan", "203.0.113.102", "SG", "Singapore", "Windows 11", "acct-driftwood", 55, 11, 120],
    ["conn-005", "Wavelength", "vless", "203.0.113.118", "DE", "Frankfurt", "iPad Air", "acct-wavelength", 28, 4, 15],
    ["conn-006", "KestrelCo", "ssh", "203.0.113.126", "NL", "Amsterdam", "Linux", "acct-kestrelco", 12, 2, 240],
    ["conn-007", "AtlasLynx", "ssh", "203.0.113.133", "US", "New York", "MikroTik", "acct-atlaslynx", 8, 1, 420],
    ["conn-008", "PixelTide", "vless", "203.0.113.141", "SG", "Singapore", "Galaxy S24", "acct-pixeltide", 16, 6, 19],
    ["conn-009", "Cobalt", "trojan", "203.0.113.156", "US", "New York", "MacBook Air", "acct-cobalt", 47, 13, 83],
    ["conn-010", "FrostByte", "wireguard", "203.0.113.164", "DE", "Frankfurt", "Windows 11", "acct-frostbyte", 22, 9, 51],
  ];
  return rows.map(([id, username, protocol, ip, country, city, device, accountId, rx, tx, mins]) => ({
    id,
    username,
    protocol,
    ip,
    country,
    city,
    device,
    accountId,
    connectedAt: iso(t - mins * 60_000),
    lastSeenAt: iso(t - 4_000),
    at: t - 4_000,
    rxBytes: giB(rx) + 420_000_000,
    txBytes: giB(tx) + 180_000_000,
    upBps: 120_000 + rx * 13_000,
    downBps: 680_000 + tx * 27_000,
    sharedRate: 0,
  }));
}

function traffic(range) {
  const t = Date.now();
  const out = [];
  const push = (ts, rx, tx) =>
    out.push({
      t: iso(ts),
      rxBytes: Math.round(rx),
      txBytes: Math.round(tx),
      xrayRxBytes: Math.round(rx * 0.78),
      xrayTxBytes: Math.round(tx * 0.78),
      sshRxBytes: Math.round(rx * 0.22),
      sshTxBytes: Math.round(tx * 0.22),
      zivpnRxBytes: 0,
      zivpnTxBytes: 0,
      nicRxBytes: Math.round(rx * 1.14),
      nicTxBytes: Math.round(tx * 1.14),
    });
  if (range === "24h") {
    for (let i = 23; i >= 0; i--) {
      const hour = new Date(t - i * HOUR).getHours();
      const wave = 0.55 + 0.45 * Math.sin(((hour - 4) / 24) * Math.PI * 2);
      push(t - i * HOUR, giB(0.49 * wave), giB(0.16 * wave));
    }
  } else if (range === "7d") {
    for (let i = 6; i >= 0; i--) {
      push(t - i * DAY, giB(11.4 + (i % 3) * 2.1), giB(3.8 + (i % 2) * 0.9));
    }
  } else if (range === "30d") {
    for (let i = 29; i >= 0; i--) {
      push(t - i * DAY, giB(10.2 + ((i * 7) % 5) * 1.4), giB(3.4 + ((i * 3) % 4) * 0.7));
    }
  } else {
    for (let i = 11; i >= 0; i--) {
      push(t - i * 30 * DAY, giB(280 + ((i * 41) % 90)), giB(94 + ((i * 17) % 36)));
    }
  }
  return out;
}

/** A believable transfer receipt for the pending-payment demo cards. */
function demoProof(amount, ref) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="540" viewBox="0 0 720 540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1120"/><stop offset="1" stop-color="#111a2e"/>
    </linearGradient>
    <linearGradient id="ok" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#22c55e"/><stop offset="1" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="720" height="540" fill="url(#bg)"/>
  <rect x="36" y="32" width="648" height="476" rx="22" fill="#0f172a" stroke="#24324c"/>
  <circle cx="92" cy="96" r="24" fill="#12351f" stroke="#22c55e" stroke-width="2"/>
  <path d="M80 96 l9 9 l17 -19" fill="none" stroke="url(#ok)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="132" y="92" fill="#e8eefb" font-family="'Segoe UI',sans-serif" font-size="21" font-weight="600">Transfer confirmed</text>
  <text x="132" y="116" fill="#8896b5" font-family="'Segoe UI',sans-serif" font-size="13">Bank transfer · instant settlement</text>
  <line x1="64" y1="148" x2="656" y2="148" stroke="#1e293b"/>
  <text x="64" y="192" fill="#8896b5" font-family="'Segoe UI',sans-serif" font-size="13">AMOUNT</text>
  <text x="64" y="228" fill="#f8fafc" font-family="ui-monospace,monospace" font-size="34" font-weight="700">$${amount.toFixed(2)}</text>
  <text x="64" y="282" fill="#8896b5" font-family="'Segoe UI',sans-serif" font-size="13">REFERENCE</text>
  <text x="64" y="306" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="16">${ref}</text>
  <text x="64" y="356" fill="#8896b5" font-family="'Segoe UI',sans-serif" font-size="13">PAID TO</text>
  <text x="64" y="380" fill="#cbd5e1" font-family="'Segoe UI',sans-serif" font-size="16">Vortexa Networks</text>
  <text x="64" y="430" fill="#8896b5" font-family="'Segoe UI',sans-serif" font-size="13">DATE</text>
  <text x="64" y="454" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="16">${new Date().toISOString().slice(0, 10)}</text>
  <rect x="452" y="424" width="204" height="44" rx="10" fill="#12351f" stroke="#22c55e40"/>
  <text x="554" y="452" fill="#4ade80" text-anchor="middle" font-family="'Segoe UI',sans-serif" font-size="14" font-weight="600">Receipt verified</text>
</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function payments(status) {
  const t = Date.now();
  const rows = [
    ["pay-901", "7250171", "Sable Fox", 2500, "approved", "Elite", "plan-elite", "USDT", 2, "acct-cobalt"],
    ["pay-902", "7254104", "Mira K.", 1500, "approved", "Pro", "plan-pro", "USDT", 5, "acct-aurora"],
    ["pay-903", "7256890", "Jonas Weber", 900, "pending", "Standard", "plan-standard", "Card", 0, undefined],
    ["pay-904", "7257732", "Leila Haddad", 500, "pending", "Starter", "plan-starter", "USDT", 0, undefined],
    ["pay-905", "7259120", "Owen Park", 900, "approved", "Standard", "plan-standard", "Card", 9, "acct-nightjar"],
    ["pay-906", "7260448", "Tanvir Ahmed", 1500, "approved", "Pro", "plan-pro", "bKash", 12, "acct-driftwood"],
    ["pay-907", "7261311", "Sofia Rossi", 500, "rejected", "Starter", "plan-starter", "Card", 15, undefined],
    ["pay-908", "7262287", "Noah Smith", 2500, "approved", "Elite", "plan-elite", "USDT", 18, "acct-pixeltide"],
  ];
  return rows
    .filter((r) => !status || r[4] === status)
    .map(([id, telegramId, telegramName, amountCents, st, planName, planId, method, daysAgo, accountId]) => ({
      id,
      telegramId,
      telegramName,
      amountCents,
      status: st,
      planName,
      planId,
      method,
      accountId,
      createdAt: iso(t - daysAgo * DAY),
      note: st === "rejected" ? "Wrong amount transferred" : undefined,
      proofUrl: st === "pending" ? demoProof(amountCents / 100, `TXN-${id.slice(4)}-${telegramId.slice(-4)}`) : undefined,
      username: telegramName.split(" ")[0].toLowerCase(),
    }));
}

const ALERTS = [
  {
    id: "alert-1",
    ts: iso(Date.now() - 2 * HOUR),
    level: "warning",
    message: "Sin01 disk usage reached 78% — consider expanding storage.",
    acknowledged: false,
    source: "sg-sin-01",
  },
  {
    id: "alert-2",
    ts: iso(Date.now() - 5 * HOUR),
    level: "info",
    message: "Nightly backup completed (2.4 GB) to S3 mirror.",
    acknowledged: false,
    source: "backup",
  },
  {
    id: "alert-3",
    ts: iso(Date.now() - 26 * HOUR),
    level: "error",
    message: "Node us-nyc-02 stopped heartbeating — entered maintenance.",
    acknowledged: true,
    source: "us-nyc-02",
  },
];

const SYSTEM = {
  uptimeSeconds: 1_183_620,
  cpuPercent: 18.4,
  memoryPercent: 43.8,
  memoryUsedMb: 7_176,
  memoryTotalMb: 16_384,
  diskPercent: 37.2,
  diskUsedGb: 74.4,
  diskTotalGb: 200,
  netRxMbps: 126.4,
  netTxMbps: 54.2,
  hostname: "vortexa-panel",
  os: "Ubuntu 24.04.1 LTS",
  kernel: "6.8.0-51-generic",
  ipv4: "198.51.100.24",
  nics: [
    { name: "eth0", rx: 8_331_000_000, tx: 4_120_000_000, rxBps: 126_400_000, txBps: 54_200_000 },
  ],
  services: [
    { name: "xray", status: "running", uptime: "12d 4h", running: true },
    { name: "ssh", status: "running", uptime: "12d 4h", running: true },
    { name: "zivpn", status: "running", uptime: "12d 4h", running: true },
    { name: "nginx", status: "running", uptime: "12d 4h", running: true },
    { name: "agent", status: "running", uptime: "12d 4h", running: true },
    { name: "stunnel", status: "running", uptime: "12d 4h", running: true },
  ],
  loadAvg: [0.42, 0.36, 0.31],
  cores: 8,
};

const SETTINGS = {
  domain: "panel.vortexa.io",
  vpnDomain: "vpn.vortexa.io",
  brandName: "Vortexa",
  contactTelegram: "@vortexa_support",
  contactWhatsapp: "",
  paymentCurrency: "USD",
  currencySymbol: "$",
  pkrPerUsd: 280,
  port: 443,
  tlsMode: "reality",
  bbr: true,
  autoSuspend: true,
  xrayUpdateAlerts: true,
  referralEnabled: true,
  pointsPerSignup: 50,
  pointsPerReferrer: 500,
  pointsPerReferee: 250,
  pointValueCents: 1,
  pointsPerUnit: 100,
  maxPointsPerUser: 200_000,
  maxReferralsPerUser: 50,
  trialsEnabled: true,
  trialDurationHours: 72,
  trialQuotaGb: 5,
  trialIpLimit: 1,
  trialProtocol: "vless",
  subscriptionEnabled: true,
  subscriptionTitle: "Vortexa",
  subscriptionUpdateHours: 12,
  subscriptionIncludeUsage: true,
  subscriptionIncludeExpiry: true,
  subscriptionShowRaw: true,
  subscriptionSupportUrl: "https://t.me/vortexa_support",
  subscriptionLandingUrl: "",
  subscriptionPublicDomain: "sub.vortexa.io",
  subscriptionPublicPort: 443,
  subscriptionPublicPath: "/sub",
  panelEdition: "advanced",
  sshBanner: "Welcome to Vortexa",
  sshBannerEnabled: true,
  sshServerMessage: "Allowed. Stay safe.",
  sshServerMessageEnabled: true,
  ipLimitAction: "kill",
  ipLimitMaxWarnings: 3,
  ipLimitGraceTimeMins: 2,
  ipBanMinutes: 30,
  dnsProvider: "cloudflare",
  timezone: "UTC",
  tlsPorts: [443, 2053, 2083, 2087, 2096, 8443],
  plainPorts: [80, 8080, 8880, 2052, 2082, 2086, 2095],
  endpoints: [],
  paymentQrUrl: "",
  paymentInstructions: "Send the exact amount, then upload the receipt in the bot.",
  supportBotUsername: "vortexa_support_bot",
  panelDataLimitGiB: 20,
  repoUrl: "https://github.com/vortexa/panel",
  cloudflareToken: "",
};

const CDNS = [
  {
    id: "cdn-cloudflare",
    name: "Cloudflare edge",
    host: "edge.vortexa.io",
    type: "cloudflare",
    enabled: true,
    protocols: ["vless", "vmess", "trojan"],
    nodeIds: ["nl-ams-01", "de-fra-01"],
    tlsOnly: true,
  },
  {
    id: "cdn-bunny",
    name: "Bunny CDN",
    host: "bunny.vortexa.io",
    type: "bunny",
    enabled: false,
    nodeIds: ["sg-sin-01"],
    tlsOnly: true,
  },
];

function logs() {
  const t = Date.now();
  const rows = [
    ["Account created", "Aurora · vless · Pro plan"],
    ["Scope updated", "Nightjar → de-fra-01"],
    ["Config pushed", "8 accounts acknowledged by nl-ams-01"],
    ["Payment approved", "Leila Haddad · $5.00 · Starter"],
    ["Node maintenance", "us-nyc-02 entered maintenance"],
    ["Plan updated", "Standard · 150 GB · $9.00"],
    ["Backup completed", "panel.db · 2.4 GB → S3"],
    ["Subscription rotated", "PixelTide"],
    ["Account suspended", "Northwind · daily quota"],
    ["Login", "admin from 198.51.100.24"],
    ["Gift redeemed", "SPRING25 · +25 points"],
    ["Node heartbeat", "sg-sin-01 · 18 users online"],
  ];
  return rows.map(([action, message], i) => ({
    id: `log-${1000 + i}`,
    ts: iso(t - i * 37 * 60_000),
    type: i === 9 ? "auth" : i === 3 || i === 6 ? "audit" : "service",
    level: i === 4 ? "warning" : "info",
    action,
    message,
    actor: i === 9 ? "admin" : "system",
  }));
}

function botUsers() {
  const t = Date.now();
  const names = ["Sable Fox", "Mira K.", "Jonas Weber", "Leila Haddad", "Owen Park", "Tanvir Ahmed", "Sofia Rossi", "Noah Smith", "Ava Chen", "Lucas Meyer", "Ines Costa", "Yuki Tanaka"];
  return names.map((name, i) => ({
    telegramId: String(7250000 + i * 137),
    telegramName: name,
    username: name.split(" ")[0].toLowerCase(),
    referralCode: `VX${1000 + i}`,
    points: 250 + ((i * 173) % 900),
    referredBy: i > 2 ? "7250000" : undefined,
    referralsCount: i % 4,
    joinedAt: iso(t - (i + 2) * 9 * DAY),
    firstPurchaseAt: i % 3 === 0 ? iso(t - i * 4 * DAY) : undefined,
    trialUsedAt: i % 2 === 0 ? iso(t - i * 5 * DAY) : undefined,
    trialResetAllowed: false,
  }));
}

function invoices() {
  const t = Date.now();
  return [1, 2, 3, 4, 5, 6].map((n) => ({
    id: `inv-${n}`,
    number: `VX-2026-${String(140 + n).padStart(4, "0")}`,
    telegramId: String(7250000 + n * 137),
    planName: n % 2 === 0 ? "Pro" : "Standard",
    amountCents: n % 2 === 0 ? 1500 : 900,
    method: n % 3 === 0 ? "Card" : "USDT",
    issuedAt: iso(t - n * 4 * DAY),
    paidAt: iso(t - n * 4 * DAY),
    pdfUrl: "#",
    username: ["sable", "mira", "jonas", "leila", "owen", "tanvir"][n - 1],
  }));
}

function gifts() {
  const t = Date.now();
  return [
    { code: "SPRING25", points: 25, maxUses: 100, usedCount: 42, createdAt: iso(t - 8 * DAY), active: true, expiresAt: iso(t + 22 * DAY), kind: "coupon" },
    { code: "WELCOME10", points: 10, maxUses: 500, usedCount: 388, createdAt: iso(t - 41 * DAY), active: true, kind: "coupon" },
    { code: "LEGACY5", points: 5, maxUses: 50, usedCount: 50, createdAt: iso(t - 90 * DAY), active: false, kind: "redeem" },
  ];
}

function referrals() {
  const users = botUsers();
  return {
    settings: { enabled: true, pkrPerUsd: 280, pointsPerUnit: 100 },
    stats: { totalUsers: 412, totalReferred: 168, totalReferrers: 97, totalPointsPaid: 84_500, logEntries: 168 },
    topReferrers: users.slice(0, 5).map((u, i) => ({
      telegramId: u.telegramId,
      telegramName: u.telegramName,
      referralCode: u.referralCode,
      referralsCount: 18 - i * 2,
      pointsEarned: 4_200 - i * 520,
      joinedAt: u.joinedAt,
    })),
    logs: users.slice(0, 8).map((u, i) => {
      const mate = users[(i + 3) % users.length];
      const kinds = ["purchase", "trial", "referee-bonus", "admin"];
      return {
        id: `ref-${i + 1}`,
        ts: iso(Date.now() - i * 6 * HOUR),
        referrer: {
          telegramId: u.telegramId,
          telegramName: u.telegramName,
          referralCode: u.referralCode,
        },
        referee: i % 5 === 4 ? undefined : {
          telegramId: mate.telegramId,
          telegramName: mate.telegramName,
        },
        kind: kinds[i % kinds.length],
        points: 250 + i * 50,
        reason: i % 5 === 4 ? "Referred user never connected" : undefined,
        capped: i === 6,
      };
    }),
    referredBy: users.slice(0, 12).reduce((acc, u, i) => {
      acc[u.telegramId] = i > 2 ? [{
        telegramId: users[i % 3].telegramId,
        telegramName: users[i % 3].telegramName,
        joinedAt: u.joinedAt,
        firstPurchaseAt: i % 2 === 0 ? u.joinedAt : undefined,
        hasConnected: i % 2 === 0,
        accounts: [],
      }] : [];
      return acc;
    }, {}),
  };
}

function walletSummary() {
  const users = botUsers();
  return {
    users: users.slice(0, 6).map((u, i) => ({
      telegramId: u.telegramId,
      points: u.points,
      moneyCents: 2_500 + i * 1_250,
      prepaidCount: i % 3,
    })),
    pending: { topup: 2, prepaid: 1 },
    recent: users.slice(0, 6).map((u, i) => ({
      id: 800 + i,
      ts: iso(Date.now() - i * 3 * HOUR),
      telegram_id: u.telegramId,
      track: i % 2 ? "points" : "money",
      delta: i % 2 ? 250 : 1_000,
      balance_after: 4_500 + i * 250,
      kind: i % 2 ? "referral" : "topup",
      ref: `REF-${800 + i}`,
      note: i % 2 ? "Referral reward" : "Manual top-up",
      admin_actor: "admin",
    })),
  };
}

function detail(id) {
  const account = accounts().find((a) => a.id === id);
  if (!account) return null;
  const t = Date.now();
  const daily = Array.from({ length: 14 }, (_, i) => ({
    ts: iso(t - (13 - i) * DAY),
    rxBytes: giB(0.4 + (i % 5) * 0.18),
    txBytes: giB(0.12 + (i % 3) * 0.06),
  }));
  return {
    account,
    planName: account.planId === "plan-pro" ? "Pro" : account.planId === "plan-starter" ? "Starter" : "Standard",
    subscriptionUrl: `https://sub.vortexa.io/sub/${account.subscriptionToken}`,
    daysRemaining: Math.max(0, Math.round((new Date(account.expiresAt).getTime() - t) / DAY)),
    loginUsername: account.username,
    usage: {
      totalGb: account.quotaGb,
      usedGb: +(account.usedBytes / 1024 ** 3).toFixed(2),
      percent: account.quotaGb ? Math.min(100, (account.usedBytes / giB(account.quotaGb)) * 100) : 0,
      limitBytes: giB(account.quotaGb),
    },
    traffic: { daily, hourly: daily, today: giB(0.7), week: giB(4.8), month: giB(18.4) },
    liveRate: { upBps: 128_000, downBps: 940_000 },
    host: "vpn.vortexa.io",
    connectionProfiles: [],
    activeIps: [{ ip: "203.0.113.77", at: t - 60_000, nodes: ["nl-ams-01"] }],
    configLink: `vless://d0e1f2a3-b4c5-4d6e-8f90-a1b2c3d4abcd@vpn.vortexa.io:443?security=reality&sni=www.microsoft.com&type=tcp#Vortexa-${account.username}`,
    configText: "",
    cdns: CDNS,
  };
}

function route(pathname, url) {
  const range = url.searchParams.get("range") || "24h";
  const status = url.searchParams.get("status");
  if (pathname === "/api/status") return SYSTEM;
  if (pathname === "/api/accounts") {
    const proto = url.searchParams.get("protocol");
    const rows = accounts();
    return proto ? rows.filter((a) => a.protocol === proto) : rows;
  }
  if (pathname.startsWith("/api/accounts/")) {
    const rest = pathname.slice("/api/accounts/".length);
    const [id, sub] = rest.split("/");
    if (sub === "detail") return detail(id);
    if (sub === "rate-history") {
      return Array.from({ length: 48 }, (_, i) => ({
        ts: iso(Date.now() - (47 - i) * 30 * 60_000),
        upBps: 90_000 + ((i * 37) % 120) * 1_000,
        downBps: 400_000 + ((i * 71) % 180) * 3_000,
      }));
    }
    if (sub === "subscription") {
      return { url: `https://sub.vortexa.io/sub/sub_${id.slice(-4)}`, token: `sub_${id.slice(-4)}` };
    }
    if (sub === "subscription/hits") return [];
    if (sub === "config") return { configs: [], links: [] };
    const row = accounts().find((a) => a.id === id);
    return row ?? null;
  }
  if (pathname === "/api/connections") return connections();
  if (pathname === "/api/plans") return PLANS;
  if (pathname === "/api/payments") return payments(status);
  if (pathname === "/api/alerts") return ALERTS;
  if (pathname === "/api/traffic") return traffic(range);
  if (pathname === "/api/traffic/totals") {
    const all = traffic("365d");
    return {
      rxBytes: all.reduce((n, p) => n + p.rxBytes, 0),
      txBytes: all.reduce((n, p) => n + p.txBytes, 0),
    };
  }
  if (pathname === "/api/settings") return SETTINGS;
  if (pathname === "/api/settings/bot") {
    return {
      enabled: true,
      token: "123456789:AA••••••••••••••••••••••••••••••••",
      tokenIsSecret: true,
      running: true,
      welcomeText: "Welcome to Vortexa. Pick a plan to get connected.",
      paymentInstructions: "Send the exact amount, then upload the receipt in the bot.",
      autoDeleteMinutes: 30,
      supportBotUsername: "vortexa_support_bot",
      supportMode: { autoReply: true, replyMode: "bot", forwardToAdmin: true },
      adminControls: { enabled: true, allowUsage: true, allowRestart: true, allowStatus: true, allowLogs: true, notifyNewAccount: true, notifyNewPayment: true, notifyNewTicket: true },
      welcomeBonus: { enabled: true, points: 50 },
      referralRewards: { perReferrer: { points: 500, topupCents: 0 }, milestones: [], enabled: true },
    };
  }
  if (pathname === "/api/settings/backups/remote") {
    return { enabled: true, provider: "s3", hasSecret: true, endpoint: "s3.eu-central-1.amazonaws.com", region: "eu-central-1", bucket: "vortexa-backups", prefix: "panel/", pathStyle: false };
  }
  if (pathname === "/api/users") return botUsers();
  if (pathname === "/api/invoices") return invoices();
  if (pathname === "/api/gifts") return gifts();
  if (pathname === "/api/gifts/redemptions") return [];
  if (pathname === "/api/gifts/chats") return [];
  if (pathname === "/api/wallet") return walletSummary().recent;
  if (pathname === "/api/wallet/balance") return { balanceCents: 48_250 };
  if (pathname === "/api/wallet/summary") return walletSummary();
  if (pathname === "/api/wallet/requests") return [];
  if (pathname === "/api/wallet/txns") return walletSummary().recent;
  if (pathname === "/api/referrals/overview") return referrals();
  if (pathname === "/api/logs") return logs();
  if (pathname === "/api/logs/strikes") return [];
  if (pathname === "/api/cdns") return CDNS;
  if (pathname === "/api/outbounds") return [];
  if (pathname === "/api/outbounds/policy") return { default: null, byProtocol: {} };
  if (pathname === "/api/backups") {
    return [
      { id: "bk-1", createdAt: iso(Date.now() - HOUR), sizeBytes: 2_467_000_000, kind: "scheduled", destination: "s3", status: "ok" },
      { id: "bk-2", createdAt: iso(Date.now() - DAY), sizeBytes: 2_401_000_000, kind: "scheduled", destination: "s3", status: "ok" },
    ];
  }
  if (pathname === "/api/routing/ports") {
    return { tcp: ["443", "2053", "2083", "2087", "2096", "8443"], udp: ["443", "80"] };
  }
  if (pathname === "/api/routing/dns") return { primary: "1.1.1.1", secondary: "1.0.0.1", block_doh: true };
  if (pathname === "/api/routing/torrent") return { block: true };
  if (pathname === "/api/routing/wireguard") {
    return { wgPort: 51820, awgPort: 51821, serverMtu: 1420, clientMtu: 1420, dns1: "1.1.1.1", dns2: "1.0.0.1", keepalive: 25, allowedIps: "0.0.0.0/0, ::/0" };
  }
  if (pathname === "/api/routing/mtproto") {
    return { port: 993, tlsDomain: "www.cloudflare.com", adTag: "", tls: true, secure: true, connsPerDevice: 4, nodes: {}, servers: [] };
  }
  if (pathname === "/api/version") {
    return { current: "2.49.3", latest: "2.49.3", updateAvailable: false, panelVersion: "2.49.3", nodeVersion: "2.49.3", currentDate: iso(Date.now()) };
  }
  if (pathname === "/api/version/build") return { commit: "a1b2c3d", branch: "main", builtAt: iso(Date.now() - 3 * DAY) };
  if (pathname === "/api/version/history") return { commits: [], total: 0 };
  // The support surface lives on the legacy agent under /admin/support/*.
  if (pathname === "/api/admin/support/threads" || pathname === "/api/support/threads") {
    const threads = [
      { id: "7250171", telegramId: "7250171", name: "Sable Fox", telegramName: "Sable Fox", username: "sable", unread: 2, lastText: "My config stopped working after the update.", lastSender: "user", lastAt: iso(Date.now() - 11 * 60_000) },
      { id: "7254104", telegramId: "7254104", name: "Mira K.", telegramName: "Mira K.", username: "mira", unread: 0, lastText: "Thank you!", lastSender: "user", lastAt: iso(Date.now() - 3 * HOUR) },
      { id: "7256890", telegramId: "7256890", name: "Jonas Weber", telegramName: "Jonas Weber", username: "jonas", unread: 1, lastText: "Can I switch to yearly billing?", lastSender: "user", lastAt: iso(Date.now() - 6 * HOUR) },
    ];
    return { threads };
  }
  if (pathname.startsWith("/api/admin/support/thread/") || pathname.startsWith("/api/support/messages")) {
    return {
      messages: [
        { id: "m1", ts: iso(Date.now() - 20 * 60_000), text: "My config stopped working after the update.", sender: "user", type: "text", createdAt: iso(Date.now() - 20 * 60_000) },
        { id: "m2", ts: iso(Date.now() - 12 * 60_000), text: "Thanks for the report — I'm checking the node now. Please try re-importing the subscription.", sender: "admin", type: "text", createdAt: iso(Date.now() - 12 * 60_000), deliveredAt: iso(Date.now() - 12 * 60_000) },
        { id: "m3", ts: iso(Date.now() - 11 * 60_000), text: "That worked. Thank you!", sender: "user", type: "text", createdAt: iso(Date.now() - 11 * 60_000) },
      ],
    };
  }
  if (pathname === "/api/nodes/applied-report") return { nodes: [], fleetPushed: 0 };
  if (pathname === "/api/xray/versions") return { current: "25.9.2", available: ["25.9.2", "25.8.3"] };
  if (pathname === "/api/blocklist") return [];
  if (pathname === "/api/nodes") return [];
  if (pathname === "/api/admin/users") return botUsers();
  if (pathname === "/api/admin/users/wallet-summary") return walletSummary();
  if (pathname === "/api/panel/session-ip") return { ip: "198.51.100.24" };
  if (pathname === "/api/auth/me") return { username: "admin" };
  if (pathname === "/api/auth/login") return { ok: true };
  if (pathname === "/api/auth/logout") return { ok: true };
  return null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const origin = req.headers.origin || "http://localhost:8080";
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("access-control-allow-credentials", "true");
  res.setHeader("access-control-allow-headers", "content-type, authorization, x-internal-token, x-requested-with");
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("cache-control", "no-store");
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  if (req.method !== "GET") {
    // Writes are accepted and forgotten: the preview is about reading the UI.
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  let body;
  try {
    body = route(url.pathname, url);
  } catch (err) {
    console.error("[mock-panel-api]", url.pathname, err);
    body = null;
  }
  if (body === null || body === undefined) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ detail: "not found" }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
});

if (process.env.MOCK_API_SILENT !== "1") {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[mock-panel-api] listening on http://localhost:${PORT}`);
  });
}
