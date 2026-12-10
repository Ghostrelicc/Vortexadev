import { BRAND_ICONS } from "@/lib/brand";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Gauge,
  Link2,
  MessageCircle,
  QrCode,
  KeyRound,
  RefreshCw,
  Send,
  Server,
} from "lucide-react";

/**
 * Public subscription page.
 *
 * Data comes from the panel agent: GET /sub/{token}/data (page payload with the
 * daily / hourly traffic series and period totals) and the same path with
 * ?stats=1 (polled counters, period sums and series). No panel auth is
 * involved — the token is the credential. The
 * visual language is its own dark surface (see `.sub-*` in styles.css) and
 * shares nothing with the admin panel.
 */
export const Route = createFileRoute("/sub/$token")({
  // ?view=webview is what the Telegram in-app browser lands on
  // (/sub/webview/<token> proxies here). Same live data, usage-only chrome.
  validateSearch: (search: Record<string, unknown>) => ({
    view: search["view"] === "webview" ? ("webview" as const) : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Your subscription" },
      { name: "description", content: "Your VPN subscription: usage, traffic charts and one-tap setup." },
      { property: "og:title", content: "Your subscription" },
      { property: "og:description", content: "Usage, traffic history and one-tap setup for your VPN." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
    links: BRAND_ICONS,
  }),
  component: SubscriptionPage,
});

type Profile = {
  label: string;
  node: string;
  host: string;
  port: number;
  network: string;
  security: string;
  protocol?: string;
  link: string;
  text: string;
  /** Node identity resolved by the agent from the panel's fleet mirror. */
  nodeId?: string;
  country?: string;
  countryName?: string;
  flag?: string;
  city?: string;
  provider?: string;
  providerLogo?: string;
  index?: number;
  total?: number;
  nodeLabel?: string;
  /** Xray only: the CDN this config rides and the edge address it dials. */
  cdn?: string;
  address?: string;
  mode?: string;
  path?: string;
  nodeHost?: string;
};

type SubNode = {
  nodeId: string;
  host: string;
  country: string;
  countryName: string;
  flag: string;
  city: string;
  provider: string;
  providerLogo: string;
  index: number;
  total: number;
  nodeLabel: string;
  configs: number;
};

type Point = { rxBytes: number; txBytes: number };
type DailyPoint = Point & { day: string; totalBytes: number };
type RatePoint = Point & { t: string };

type PeriodTotals = { bytes: number; downBytes: number; upBytes: number };
type Periods = {
  hour: PeriodTotals;
  lastHour: PeriodTotals;
  today: PeriodTotals;
  yesterday: PeriodTotals;
  week: PeriodTotals;
  lastWeek: PeriodTotals;
  month: PeriodTotals;
  lastMonth: PeriodTotals;
  last24h: PeriodTotals;
  previous24h: PeriodTotals;
  days7: PeriodTotals;
  previousDays7: PeriodTotals;
  days30: PeriodTotals;
  previousDays30: PeriodTotals;
};

/** Live counters + period totals. Returned by /sub/{token}/data?stats=1 and
 *  embedded verbatim in the full payload, so both paths agree by construction. */
type SubStats = {
  online: boolean;
  onlineIps: number;
  ipLimit: number;
  downBps: number;
  upBps: number;
  speedDownBps?: number;
  speedUpBps?: number;
  usedBytes: number;
  todayBytes: number;
  weekBytes: number;
  monthBytes: number;
  quotaBytes: number;
  status: string;
  periods: Periods;
  fine?: RatePoint[];
  hourly?: RatePoint[];
  daily?: DailyPoint[];
};

type SubData = SubStats & {
  title: string;
  brandLogoUrl?: string;
  token: string;
  subUrl: string;
  username: string;
  password?: string;
  /** SSH system login (may differ from the panel username). */
  sshUsername?: string;
  protocol: string;
  status: string;
  trial: boolean;
  planName: string;
  createdAt: string;
  expiresAt: string;
  daily: DailyPoint[];
  fine: RatePoint[];
  bihour: RatePoint[];
  hourly: RatePoint[];
  updateHours: number;
  showRaw: boolean;
  profiles: Profile[];
  nodes?: SubNode[];
  /** WireGuard / AmneziaWG accounts: one ready config per server. */
  wireguard?: WgEntry[];
  /** Telegram proxy accounts: proxy links per server. */
  mtproto?: MtpEntry[];
  contacts: { kind: string; label: string; url: string }[];
};

type ServerMeta = { nodeId: string; node: string; country: string; countryName: string; flag: string; city: string };
type WgEntry = ServerMeta & {
  kind: "wg" | "awg";
  flavor: string;
  endpoint: string;
  address: string;
  mtu: number;
  dns: string[];
  conf: string;
  filename: string;
  vpnLink: string;
};
type MtpEntry = ServerMeta & {
  host: string;
  port: number;
  running: boolean;
  tlsDomain: string;
  links: { mode: string; label: string; tg: string; https: string; secret: string }[];
};

/** Human protocol names for the page copy. */
const PROTOCOL_NAME: Record<string, string> = {
  vless: "VLESS", vmess: "VMess", trojan: "Trojan", ssh: "SSH", zivpn: "ZIVPN",
  wireguard: "WireGuard", amneziawg: "AmneziaWG", mtproto: "Telegram proxy",
};

const EMPTY_TOTALS: PeriodTotals = { bytes: 0, downBytes: 0, upBytes: 0 };
const EMPTY_PERIODS: Periods = {
  hour: EMPTY_TOTALS,
  lastHour: EMPTY_TOTALS,
  today: EMPTY_TOTALS,
  yesterday: EMPTY_TOTALS,
  week: EMPTY_TOTALS,
  lastWeek: EMPTY_TOTALS,
  month: EMPTY_TOTALS,
  lastMonth: EMPTY_TOTALS,
  last24h: EMPTY_TOTALS,
  previous24h: EMPTY_TOTALS,
  days7: EMPTY_TOTALS,
  previousDays7: EMPTY_TOTALS,
  days30: EMPTY_TOTALS,
  previousDays30: EMPTY_TOTALS,
};



function fmtBytes(n: number, digits = 1): string {
  if (!n || n < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i <= 1 ? 0 : digits)} ${units[i]}`;
}

function daysLeft(iso: string): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - Date.now()) / 86_400_000);
}

function useCopy() {
  const [copied, setCopied] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return;
    }
    setCopied(key);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(""), 1600);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return { copied, copy };
}

/* ---------------- charts ---------------- */

/** Stacked download/upload bars — the daily history chart. */
function BarChart({ rows, labels }: { rows: Point[]; labels: string[] }) {
  const w = 720;
  const h = 160;
  if (!rows.length) return <EmptyChart />;
  const max = Math.max(1, ...rows.map((r) => r.txBytes + r.rxBytes));
  const slot = w / rows.length;
  const bw = Math.max(2, Math.min(26, slot - 5));
  return (
    <>
      <svg className="sub-chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Daily traffic">
        {[0.25, 0.5, 0.75, 1].map((g) => (
          <line key={g} className="sub-grid-line" x1={0} x2={w} y1={h - h * g} y2={h - h * g} />
        ))}
        {rows.map((r, i) => {
          const x = i * slot + (slot - bw) / 2;
          const dh = ((r.txBytes / max) * (h - 6)) | 0;
          const uh = ((r.rxBytes / max) * (h - 6)) | 0;
          return (
            <g key={i}>
              <title>{`${labels[i] ?? "Traffic"}: ${fmtBytes(r.txBytes)} download · ${fmtBytes(r.rxBytes)} upload · ${fmtBytes(r.txBytes + r.rxBytes)} total`}</title>
              <rect className="sub-bar-ul" x={x} y={h - uh} width={bw} height={Math.max(uh, 1)} rx={2} />
              <rect className="sub-bar-dl" x={x} y={h - uh - dh} width={bw} height={Math.max(dh, 1)} rx={2} />
            </g>
          );
        })}
      </svg>
      <div className="sub-chart-x">
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
    </>
  );
}

/** Two-line area chart — the 60min / 24h rate history. */
function LineChart({ rows, labels }: { rows: Point[]; labels: string[] }) {
  const w = 720;
  const h = 160;
  if (rows.length < 2) return <EmptyChart />;
  const max = Math.max(1, ...rows.flatMap((r) => [r.txBytes, r.rxBytes]));
  const px = (i: number) => (i / (rows.length - 1)) * w;
  const py = (v: number) => h - 4 - (v / max) * (h - 12);
  const path = (key: "txBytes" | "rxBytes") =>
    rows.map((r, i) => `${i ? "L" : "M"}${px(i).toFixed(1)},${py(r[key]).toFixed(1)}`).join(" ");
  const area = `${path("txBytes")} L${w},${h} L0,${h} Z`;
  return (
    <>
      <svg className="sub-chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Traffic history">
        <defs>
          <linearGradient id="sub-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75, 1].map((g) => (
          <line key={g} className="sub-grid-line" x1={0} x2={w} y1={h - h * g} y2={h - h * g} />
        ))}
        <path d={area} fill="url(#sub-area)" style={{ color: "var(--sub-accent)" }} />
        <path className="sub-line-ul" d={path("rxBytes")} vectorEffect="non-scaling-stroke" />
        <path className="sub-line-dl" d={path("txBytes")} vectorEffect="non-scaling-stroke" />
        {rows.map((row, i) => (
          <rect
            key={i}
            x={Math.max(0, px(i) - w / rows.length / 2)}
            y={0}
            width={w / rows.length}
            height={h}
            fill="transparent"
          >
            <title>{`${labels[i] ?? "Traffic"}: ${fmtBytes(row.txBytes)} download · ${fmtBytes(row.rxBytes)} upload · ${fmtBytes(row.txBytes + row.rxBytes)} total`}</title>
          </rect>
        ))}
      </svg>
      <div className="sub-chart-x">
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
    </>
  );
}

function EmptyChart() {
  return (
    <svg className="sub-chart" viewBox="0 0 720 160" role="img" aria-label="No samples yet">
      <text className="sub-chart-empty" x="360" y="84" textAnchor="middle">
        No samples yet
      </text>
    </svg>
  );
}

/** Bits/s → human speed. The live endpoint reports bits per second. */
function fmtBps(bps: number): string {
  const v = Math.max(0, bps || 0);
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let n = v;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i += 1;
  }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export type Sample = { down: number; up: number };

/**
 * Average throughput per bucket for the selected range. The values are the same
 * measured byte counters divided by the bucket duration, so this chart is a
 * different view of the traffic series — never a synthetic figure.
 */
function SpeedSeries({ samples, labels }: { samples: Sample[]; labels: string[] }) {
  const w = 720;
  const h = 130;
  const [hovered, setHovered] = useState<number | null>(null);
  if (samples.length < 2) {
    return (
      <svg className="sub-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="No speed history yet">
        <text className="sub-chart-empty" x={w / 2} y={h / 2 + 4} textAnchor="middle">
          No traffic recorded in this range yet
        </text>
      </svg>
    );
  }
  const max = Math.max(1, ...samples.flatMap((s) => [s.down, s.up]));
  const px = (i: number) => (i / (samples.length - 1)) * w;
  const py = (v: number) => h - 4 - (v / max) * (h - 12);
  const path = (key: keyof Sample) =>
    samples.map((s, i) => `${i ? "L" : "M"}${px(i).toFixed(1)},${py(s[key]).toFixed(1)}`).join(" ");
  return (
    <>
      <svg
        className="sub-chart"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Average speed over the selected range"
      >
        <defs>
          <linearGradient id="sub-speed-range-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.3" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75, 1].map((g) => (
          <line key={g} className="sub-grid-line" x1={0} x2={w} y1={h - h * g} y2={h - h * g} />
        ))}
        <path
          d={`${path("down")} L${w},${h} L0,${h} Z`}
          fill="url(#sub-speed-range-area)"
          style={{ color: "var(--sub-accent)" }}
        />
        <path className="sub-line-ul" d={path("up")} vectorEffect="non-scaling-stroke" />
        <path className="sub-line-dl" d={path("down")} vectorEffect="non-scaling-stroke" />
        {samples.map((sample, i) => (
          <rect
            key={i}
            x={Math.max(0, px(i) - w / samples.length / 2)}
            y={0}
            width={w / samples.length}
            height={h}
            fill="transparent"
            onMouseEnter={() => setHovered(i)}
            onFocus={() => setHovered(i)}
          >
            <title>{`${labels[i] ?? "Speed"}: ${fmtBps(sample.down)} download · ${fmtBps(sample.up)} upload`}</title>
          </rect>
        ))}
      </svg>
      <div className="sub-chart-x">
        <span>{labels[0] ?? ""}</span>
        <span>peak {fmtBps(max)}</span>
        <span>{labels[labels.length - 1] ?? ""}</span>
      </div>
      {hovered !== null && (
        <p className="sub-chart-detail" aria-live="polite">
          <b>{labels[hovered] ?? "Time"}</b> · ↓ {fmtBps(samples[hovered]!.down)} · ↑ {fmtBps(samples[hovered]!.up)}
        </p>
      )}
    </>
  );
}



/**
 * Group configs the way a human reads them: country first, then the nodes
 * inside that country numbered 1, 2, … Each node is titled by its provider
 * when the admin configured one (never "Node 1"), including when the account
 * only has a single node.
 */
type NodeGroup = {
  key: string;
  title: string;
  logo: string;
  host: string;
  city: string;
  index: number;
  total: number;
  profiles: Profile[];
};
type CountryGroup = { key: string; flag: string; name: string; nodes: NodeGroup[] };

function groupProfiles(profiles: Profile[]): CountryGroup[] {
  const countries = new Map<string, CountryGroup>();
  for (const p of profiles) {
    const cc = (p.country || "XX").toUpperCase();
    const cName = p.countryName || (cc !== "XX" ? cc : "Servers");
    let cg = countries.get(cc);
    if (!cg) {
      cg = { key: cc, flag: p.flag || (cc === "XX" ? "🖥️" : ""), name: cName, nodes: [] };
      countries.set(cc, cg);
    }
    const nodeKey = p.nodeId || p.nodeHost || p.host || cc;
    let ng = cg.nodes.find((n) => n.key === nodeKey);
    if (!ng) {
      ng = {
        key: nodeKey,
        title: p.nodeLabel || p.provider || cName,
        logo: p.providerLogo || "",
        host: p.nodeHost || p.host,
        city: p.city || "",
        index: p.index || cg.nodes.length + 1,
        total: p.total || 1,
        profiles: [],
      };
      cg.nodes.push(ng);
    }
    ng.profiles.push(p);
  }
  const out = Array.from(countries.values());
  for (const c of out) c.nodes.sort((a, b) => a.index - b.index);
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}



/** Used vs remaining as a pie (donut) chart. */
function UsagePie({ frac, tone, quota }: { frac: number; tone?: string; quota: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const usedLen = quota > 0 ? Math.max(frac > 0 ? 2 : 0, frac * c) : 0;
  return (
    <svg className="sub-plan-pie" viewBox="0 0 132 132" role="img" aria-label={quota > 0 ? `${Math.round(frac * 100)}% of plan used` : "Unlimited plan"}>
      <circle cx="66" cy="66" r={r} fill="none" strokeWidth="16" className="sub-pie-remaining" />
      {quota > 0 ? (
        <circle
          cx="66" cy="66" r={r} fill="none" strokeWidth="16" strokeLinecap="butt"
          className="sub-pie-used" data-tone={tone}
          strokeDasharray={`${usedLen} ${c}`} transform="rotate(-90 66 66)"
        />
      ) : null}
      <text x="66" y="62" textAnchor="middle" className="sub-pie-pct">{quota > 0 ? `${Math.round(frac * 100)}%` : "∞"}</text>
      <text x="66" y="80" textAnchor="middle" className="sub-pie-cap">{quota > 0 ? "used" : "unlimited"}</text>
    </svg>
  );
}

function PlanMeter({ used, quota, daysLeft: left }: { used: number; quota: number; daysLeft: number | null }) {
  const frac = quota > 0 ? Math.min(1, used / quota) : 0;
  const tone = frac >= 0.92 ? "bad" : frac >= 0.75 ? "warn" : undefined;
  return (
    <div className="sub-plan sub-fade">
      <div className="sub-plan-pie-row">
        <UsagePie frac={frac} tone={tone} quota={quota} />
        <div className="sub-plan-pie-legend">
          <div>
            <p className="sub-stat-label"><i className="sub-pie-dot" data-kind="used" data-tone={tone} /> Used</p>
            <p className="sub-plan-value">{fmtBytes(used)}</p>
          </div>
          <div>
            <p className="sub-stat-label"><i className="sub-pie-dot" /> {quota > 0 ? "Remaining" : "Plan"}</p>
            <p className="sub-plan-value">{quota > 0 ? fmtBytes(Math.max(0, quota - used)) : "Unlimited"}</p>
          </div>
        </div>
      </div>
      <p className="sub-section-note" style={{ marginTop: 14 }}>
        {quota > 0 ? `${(frac * 100).toFixed(0)}% of ${fmtBytes(quota)}` : "No traffic limit"}
        {left !== null ? ` · ${left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "expired"}` : " · no expiry"}
      </p>
    </div>
  );
}

const NET_NAME: Record<string, string> = {
  ws: "WebSocket", httpupgrade: "HTTPUpgrade", xhttp: "xHTTP", grpc: "gRPC", tcp: "TCP",
  "reality-tcp": "REALITY TCP", "reality-xhttp": "REALITY xHTTP",
};

function ConfigRow({ profile, username, copied, onCopy }: { profile: Profile; username: string; copied: string; onCopy: (key: string, value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState("");
  const value = profile.link || profile.text;
  const key = `config-${value}`;
  const sec = (profile.security || "").toLowerCase();
  const secLabel = sec === "reality" ? "REALITY" : sec === "tls" ? "TLS" : "nTLS";
  useEffect(() => {
    if (!open || !value) return;
    let alive = true;
    QRCode.toDataURL(value, { margin: 1, width: 240, errorCorrectionLevel: "M" })
      .then((u) => alive && setQr(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, value]);
  return (
    <div className="sub-config">
      <div className="sub-config-head">
        <div className="sub-item-main">
          <p className="sub-config-user" title={profile.label}>{username || profile.label}</p>
          <div className="sub-config-where">
            {profile.countryName || profile.country ? (
              <span className="sub-config-country">
                {profile.flag ? <span className="sub-country-flag">{profile.flag}</span> : null}
                {profile.countryName || profile.country}
                {profile.city ? <span className="sub-config-city"> · {profile.city}</span> : null}
              </span>
            ) : null}
            {profile.cdn ? (
              <span className="sub-cdn-tag"><Cloud size={13} /> {profile.cdn} CDN</span>
            ) : null}
          </div>
          <div className="sub-chips">
            <span className="sub-chip">{NET_NAME[(profile.network || "").toLowerCase()] ?? profile.network}</span>
            {profile.mode ? <span className="sub-chip">{profile.mode}</span> : null}
            <span className="sub-chip" data-tone={sec === "none" || !sec ? undefined : "good"}>{secLabel} :{profile.port}</span>
          </div>
          <p className="sub-item-meta sub-mono">
            {(profile.cdn && profile.address) ? `${profile.address} → ${profile.host}` : profile.host}
          </p>
        </div>
        {value ? (
          <div className="sub-config-actions">
            <button className="sub-btn" data-variant="quiet" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
              <QrCode size={15} />
            </button>
            <button className="sub-btn" onClick={() => onCopy(key, value)}>
              {copied === key ? <Check size={15} /> : <Copy size={15} />} {copied === key ? "Copied" : "Copy"}
            </button>
          </div>
        ) : null}
      </div>
      {value && open ? (
        <div className="sub-config-body sub-fade">
          {qr ? <img className="sub-qr" src={qr} width={180} height={180} alt="Config QR code" /> : null}
          <code className="sub-config-link sub-mono">{value}</code>
        </div>
      ) : null}
    </div>
  );
}

/** One server box: collapsible, same layout as the panel's node sections. */
function SubNodeSection({ node, username, copied, onCopy, defaultOpen }: {
  node: NodeGroup; username: string; copied: string; onCopy: (key: string, value: string) => void; defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const direct = node.profiles.filter((p) => !p.cdn);
  const viaCdn = node.profiles.filter((p) => p.cdn);
  const tls = node.profiles.filter((p) => (p.security || "").toLowerCase() !== "none" && !!p.security).length;
  const cdnNames = Array.from(new Set(viaCdn.map((p) => p.cdn as string)));
  const flag = node.profiles.find((p) => p.flag)?.flag || "";
  return (
    <div className="sub-node">
      <button type="button" className="sub-node-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="sub-node-icon">
          {node.logo ? <img src={node.logo} alt="" className="sub-node-logo" /> : flag ? <span>{flag}</span> : <Server size={16} opacity={0.6} />}
        </span>
        <span className="sub-node-text">
          <span className="sub-node-title">
            {node.title}
            {node.total > 1 ? <span className="sub-node-index"> {node.index} / {node.total}</span> : null}
          </span>
          {node.host ? <span className="sub-node-host sub-mono">{node.host}</span> : null}
        </span>
        <span className="sub-node-sub">
          {node.profiles.length} config{node.profiles.length === 1 ? "" : "s"} · {tls} TLS · {node.profiles.length - tls} nTLS
        </span>
        <ChevronDown size={16} className="sub-node-chevron" data-open={open ? "1" : undefined} />
      </button>
      {open ? (
        <>
          {direct.length ? (
            <div className="sub-list" data-flat="1">
              {direct.map((profile, i) => (
                <ConfigRow key={`${profile.label}-${profile.port}-${i}`} profile={profile} username={username} copied={copied} onCopy={onCopy} />
              ))}
            </div>
          ) : null}
          {viaCdn.length ? (
            <>
              <p className="sub-group-label"><Cloud size={13} /> Through {cdnNames.join(", ")} CDN</p>
              <div className="sub-list" data-flat="1">
                {viaCdn.map((profile, i) => (
                  <ConfigRow key={`${profile.label}-${profile.port}-cdn-${i}`} profile={profile} username={username} copied={copied} onCopy={onCopy} />
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/* ---------------- direct-dial protocols ---------------- */

function useQr(value: string, on: boolean, width = 240) {
  const [qr, setQr] = useState("");
  useEffect(() => {
    if (!on || !value) return;
    let alive = true;
    QRCode.toDataURL(value, { margin: 1, width, errorCorrectionLevel: "L" })
      .then((u) => alive && setQr(u))
      .catch(() => alive && setQr(""));
    return () => {
      alive = false;
    };
  }, [on, value, width]);
  return qr;
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function serverTitle(s: ServerMeta, i: number) {
  const where = s.countryName || s.country;
  return `${s.flag ? `${s.flag} ` : ""}${s.node || where || `Server ${i + 1}`}`;
}

/** One WireGuard / AmneziaWG server: download, copy, QR. No CDN or TLS ports —
 *  the app dials the server's UDP port directly. */
function WgServerCard({ entry, index, copied, onCopy }: {
  entry: WgEntry; index: number; copied: string; onCopy: (key: string, value: string) => void;
}) {
  const [qrOpen, setQrOpen] = useState(false);
  const awg = entry.kind === "awg";
  const qr = useQr(entry.conf, qrOpen, 260);
  const kConf = `wg-conf-${index}`;
  const kKey = `wg-key-${index}`;
  return (
    <div className="sub-card sub-wg-card">
      <div className="sub-wg-head">
        <div className="sub-item-main">
          <p className="sub-config-user">{serverTitle(entry, index)}</p>
          <div className="sub-chips">
            <span className="sub-chip" data-tone="good">{entry.flavor}</span>
            <span className="sub-chip">UDP</span>
            {entry.countryName ? <span className="sub-chip">{entry.countryName}{entry.city ? ` · ${entry.city}` : ""}</span> : null}
          </div>
        </div>
      </div>
      <dl className="sub-kv">
        <div><dt>Server</dt><dd className="sub-mono">{entry.endpoint}</dd></div>
        <div><dt>Your address</dt><dd className="sub-mono">{entry.address}</dd></div>
        <div><dt>DNS</dt><dd className="sub-mono">{entry.dns.join(", ") || "—"}</dd></div>
        <div><dt>MTU</dt><dd className="sub-mono">{entry.mtu}</dd></div>
      </dl>
      <div className="sub-actions" style={{ justifyContent: "flex-start", marginTop: 14 }}>
        <button className="sub-btn" data-variant="primary" onClick={() => downloadText(entry.filename, entry.conf)}>
          <Download size={15} /> Download config
        </button>
        <button className="sub-btn" onClick={() => onCopy(kConf, entry.conf)}>
          {copied === kConf ? <Check size={15} /> : <Copy size={15} />} {copied === kConf ? "Copied" : "Copy config"}
        </button>
        {awg && entry.vpnLink ? (
          <button className="sub-btn" onClick={() => onCopy(kKey, entry.vpnLink)}>
            {copied === kKey ? <Check size={15} /> : <KeyRound size={15} />} {copied === kKey ? "Copied" : "Copy AmneziaVPN key"}
          </button>
        ) : null}
        <button className="sub-btn" data-variant="quiet" onClick={() => setQrOpen((v) => !v)} aria-expanded={qrOpen}>
          <QrCode size={15} /> {qrOpen ? "Hide QR" : "QR"}
        </button>
      </div>
      {qrOpen ? (
        <div className="sub-qr-wrap sub-fade">
          {qr ? <img className="sub-qr" src={qr} width={220} height={220} alt={`${entry.flavor} config QR code`} /> : null}
          <p className="sub-section-note">Scan with the {awg ? "AmneziaWG or AmneziaVPN" : "WireGuard"} app.</p>
        </div>
      ) : null}
    </div>
  );
}

function WgSection({ entries, flavor, copied, onCopy }: {
  entries: WgEntry[]; flavor: string; copied: string; onCopy: (key: string, value: string) => void;
}) {
  const awg = flavor === "AmneziaWG";
  const apps = awg
    ? [
        { label: "AmneziaWG · iPhone", href: "https://apps.apple.com/app/amneziawg/id6478942365" },
        { label: "AmneziaWG · Android", href: "https://play.google.com/store/apps/details?id=org.amnezia.awg" },
        { label: "AmneziaVPN · all devices", href: "https://amnezia.org/downloads" },
      ]
    : [
        { label: "WireGuard · iPhone", href: "https://apps.apple.com/app/wireguard/id1441195209" },
        { label: "WireGuard · Android", href: "https://play.google.com/store/apps/details?id=com.wireguard.android" },
        { label: "WireGuard · Windows / Mac", href: "https://www.wireguard.com/install/" },
      ];
  return (
    <section className="sub-section">
      <div className="sub-section-head">
        <h2 className="sub-section-title">Your {flavor} config{entries.length === 1 ? "" : "s"}</h2>
        <span className="sub-section-note">{entries.length} server{entries.length === 1 ? "" : "s"}</span>
      </div>
      {entries.length ? (
        <div className="sub-wg-list">
          {entries.map((e, i) => (
            <WgServerCard key={`${e.nodeId}-${i}`} entry={e} index={i} copied={copied} onCopy={onCopy} />
          ))}
        </div>
      ) : (
        <div className="sub-card"><p className="sub-stat-sub">No server is ready for this account yet. Check back shortly.</p></div>
      )}
      <div className="sub-card" style={{ marginTop: 10 }}>
        <p className="sub-stat-label">How to connect</p>
        <ol className="sub-steps">
          <li>Install the {awg ? "AmneziaWG" : "WireGuard"} app.</li>
          <li>{awg ? "Tap Download config and open it in the app, or scan the QR code. In AmneziaVPN you can also paste the AmneziaVPN key." : "Tap Download config and open it in the app, or scan the QR code."}</li>
          <li>Turn the tunnel on. Each config works on one device at a time.</li>
        </ol>
        <div className="sub-actions" style={{ justifyContent: "flex-start", marginTop: 10 }}>
          {apps.map((a) => (
            <a key={a.href} className="sub-btn" data-variant="quiet" href={a.href} target="_blank" rel="noopener noreferrer">
              <Download size={14} /> {a.label}
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

function MtpSection({ entries, copied, onCopy }: {
  entries: MtpEntry[]; copied: string; onCopy: (key: string, value: string) => void;
}) {
  return (
    <section className="sub-section">
      <div className="sub-section-head">
        <h2 className="sub-section-title">Your Telegram proxy</h2>
        <span className="sub-section-note">opens straight in Telegram</span>
      </div>
      {entries.length ? (
        <div className="sub-wg-list">
          {entries.map((e, i) => (
            <div className="sub-card sub-wg-card" key={`${e.nodeId}-${i}`}>
              <p className="sub-config-user">{serverTitle(e, i)}</p>
              <div className="sub-chips">
                <span className="sub-chip" data-tone={e.running ? "good" : undefined}>{e.running ? "Online" : "Starting"}</span>
                {e.countryName ? <span className="sub-chip">{e.countryName}</span> : null}
              </div>
              <dl className="sub-kv">
                <div><dt>Server</dt><dd className="sub-mono">{e.host}</dd></div>
                <div><dt>Port</dt><dd className="sub-mono">{e.port}</dd></div>
              </dl>
              {e.links.map((l, j) => {
                const k = `mtp-${i}-${j}`;
                return (
                  <div key={l.mode} className="sub-actions" style={{ justifyContent: "flex-start", marginTop: 12 }}>
                    <a className="sub-btn" data-variant="primary" href={l.tg}>
                      <Send size={15} /> Connect in Telegram{e.links.length > 1 ? ` · ${l.label}` : ""}
                    </a>
                    <button className="sub-btn" onClick={() => onCopy(k, l.https)}>
                      {copied === k ? <Check size={15} /> : <Copy size={15} />} {copied === k ? "Copied" : "Copy link"}
                    </button>
                    <button className="sub-btn" data-variant="quiet" onClick={() => onCopy(`${k}-s`, l.secret)}>
                      {copied === `${k}-s` ? <Check size={15} /> : <KeyRound size={15} />} Secret
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : (
        <div className="sub-card"><p className="sub-stat-sub">No server is ready for this account yet. Check back shortly.</p></div>
      )}
      <div className="sub-card" style={{ marginTop: 10 }}>
        <p className="sub-stat-label">How to connect</p>
        <ol className="sub-steps">
          <li>Tap Connect in Telegram on this phone or computer.</li>
          <li>Telegram asks to enable the proxy — tap Connect.</li>
        </ol>
      </div>
    </section>
  );
}

/* ---------------- comparison helpers ---------------- */

type Range = "24h" | "7d" | "30d" | "all";
type PeriodRange = "hour" | "24h" | "7d" | "30d";

const RANGE_LABEL: Record<Range, string> = { "24h": "24H", "7d": "7D", "30d": "30D", all: "All Time" };
const PERIOD_RANGE_LABEL: Record<PeriodRange, string> = { hour: "Hourly", "24h": "24H", "7d": "7D", "30d": "30D" };

/** Ranges each control offers. */
const SERIES_RANGES: Range[] = ["24h", "7d", "30d", "all"];
const PERIOD_RANGES: PeriodRange[] = ["hour", "24h", "7d", "30d"];

/** Per-chart range selector — local state only, nothing global. */
function RangeTabs({
  value,
  onChange,
  ranges,
}: {
  value: Range | PeriodRange;
  onChange: (r: any) => void;
  ranges: Array<Range | PeriodRange>;
}) {
  return (
    <div className="sub-tabs">
      {ranges.map((r) => (
        <button key={r} className="sub-tab" data-active={value === r} onClick={() => onChange(r)} type="button">
          {r === "hour" ? PERIOD_RANGE_LABEL.hour : RANGE_LABEL[r as Range]}
        </button>
      ))}
    </div>
  );
}

/** Which period pair a range compares against — the page never invents one. */
const RANGE_PERIOD: Record<PeriodRange, { now: keyof Periods; prev: keyof Periods; nowLabel: string; prevLabel: string }> = {
  hour: { now: "hour", prev: "lastHour", nowLabel: "This Hour", prevLabel: "last hour" },
  "24h": { now: "last24h", prev: "previous24h", nowLabel: "24H", prevLabel: "previous 24H" },
  "7d": { now: "days7", prev: "previousDays7", nowLabel: "7 Days", prevLabel: "previous 7 days" },
  "30d": { now: "days30", prev: "previousDays30", nowLabel: "30 Days", prevLabel: "previous 30 days" },
};

/**
 * Build the traffic/speed series for one range from the measured agent rows.
 * Bytes come straight from the backend; the speed line is those bytes divided
 * by the bucket duration (bits/s), so both curves describe the same data.
 */
function buildSeries(
  range: Range,
  hourlyRows: { t: string; rxBytes: number; txBytes: number }[],
  dailyRows: { day: string; rxBytes: number; txBytes: number; totalBytes: number }[],
) {
  const timeLbl = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
  const dayLbl = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
  if (range === "24h") {
    const rows = hourlyRows;
    return {
      kind: "line" as const,
      rows: rows.map((r) => ({ rxBytes: r.rxBytes, txBytes: r.txBytes })),
      labels: rows.map((r) => timeLbl(r.t)),
      speed: rows.map((r) => ({ down: (r.txBytes * 8) / 3600, up: (r.rxBytes * 8) / 3600 })),
      total: rows.reduce((a, r) => a + r.rxBytes + r.txBytes, 0),
      bucket: "hour" as const,
    };
  }
  const rows = range === "all" ? dailyRows : dailyRows.slice(range === "7d" ? -7 : -30);
  return {
    kind: "bar" as const,
    rows: rows.map((r) => ({ rxBytes: r.rxBytes, txBytes: r.txBytes })),
    labels: rows.map((r) => dayLbl(r.day)),
    speed: rows.map((r) => ({ down: (r.txBytes * 8) / 86400, up: (r.rxBytes * 8) / 86400 })),
    total: rows.reduce((a, r) => a + r.totalBytes, 0),
    bucket: "day" as const,
  };
}

/** Percentage change vs the previous period. null when there is no baseline. */
function pctChange(now: number, prev: number): number | null {
  if (!prev) return now > 0 ? null : 0;
  return ((now - prev) / prev) * 100;
}

/** Comparison chip: "+42% vs yesterday", from real period sums only. */
function Delta({ now, prev, label }: { now: number; prev: number; label: string }) {
  const change = pctChange(now, prev);
  if (change === null) {
    return (
      <span className="sub-delta" title={`No ${label} baseline`}>
        new · no {label} data
      </span>
    );
  }
  const rounded = Math.round(change);
  const tone = rounded > 0 ? "up" : rounded < 0 ? "down" : undefined;
  return (
    <span className="sub-delta" data-tone={tone}>
      {rounded > 0 ? "▲" : rounded < 0 ? "▼" : "="} {Math.abs(rounded)}% vs {label}
    </span>
  );
}

/** Stat card with a real period-over-period comparison underneath. */
function CompareCard({
  label,
  value,
  now,
  prev,
  prevLabel,
  note,
}: {
  label: string;
  value: string;
  now: number;
  prev: number;
  prevLabel: string;
  note?: string;
}) {
  return (
    <div className="sub-card" data-compact="1">
      <p className="sub-stat-label">{label}</p>
      <p className="sub-stat-value">{value}</p>
      <Delta now={now} prev={prev} label={prevLabel} />
      <p className="sub-stat-sub">{note ?? `${fmtBytes(prev)} ${prevLabel}`}</p>
    </div>
  );
}

function ServiceSummary({ servers }: { servers: Array<{ host: string; label: string; ports: Array<{ port: number; kind: string }> }> }) {
  if (!servers.length) return null;
  return <div className="sub-card sub-service-summary"><p className="sub-stat-label">Account summary · {servers.length} server{servers.length === 1 ? "" : "s"}</p>{servers.map((server) => <p className="sub-stat-sub" key={server.host}><b>{server.label || server.host}</b> · {server.host} · {server.ports.map((p) => `${p.kind} ${p.port}`).join(", ")}</p>)}</div>;
}

/* ---------------- page ---------------- */

function UsageWebview({ periods, cardRange, setCardRange, chart, chartRange, setChartRange, used }: {
  periods: Periods; cardRange: PeriodRange; setCardRange: (range: PeriodRange) => void;
  chart: ReturnType<typeof buildSeries>; chartRange: Range; setChartRange: (range: Range) => void; used: number;
}) {
  const pair = RANGE_PERIOD[cardRange];
  const current = periods[pair.now] ?? EMPTY_TOTALS;
  const previous = periods[pair.prev] ?? EMPTY_TOTALS;
  return <div className="sub-root"><main className="sub-shell">
    <header className="sub-nav"><span className="sub-brand">Subscription</span><span className="sub-eyebrow">Usage</span></header>
    <section className="sub-hero sub-fade"><p className="sub-eyebrow">Your usage</p><h1 className="sub-title">Traffic overview</h1><p className="sub-lede">Measured traffic</p></section>
    <section className="sub-section"><div className="sub-section-head"><h2 className="sub-section-title">Traffic</h2><RangeTabs value={cardRange} onChange={setCardRange} ranges={PERIOD_RANGES} /></div><div className="sub-grid">
      <CompareCard label="Download" value={fmtBytes(current.downBytes)} now={current.downBytes} prev={previous.downBytes} prevLabel={pair.prevLabel} />
      <CompareCard label="Upload" value={fmtBytes(current.upBytes)} now={current.upBytes} prev={previous.upBytes} prevLabel={pair.prevLabel} />
      <CompareCard label="Total" value={fmtBytes(current.bytes)} now={current.bytes} prev={previous.bytes} prevLabel={pair.prevLabel} />
    </div><div className="sub-card" style={{ marginTop: 10 }}><p className="sub-stat-label">All-time total</p><p className="sub-stat-value">{fmtBytes(used)}</p></div></section>
    <section className="sub-section"><div className="sub-chart-head"><div className="sub-legend"><span><i style={{ background: "var(--sub-accent)" }} /> Download</span><span><i style={{ background: "var(--sub-accent-2)" }} /> Upload</span></div><RangeTabs value={chartRange} onChange={setChartRange} ranges={SERIES_RANGES} /></div>{chart.kind === "bar" ? <BarChart rows={chart.rows} labels={chart.labels} /> : <LineChart rows={chart.rows} labels={chart.labels} />}<p className="sub-section-note" style={{ marginTop: 10 }}>Hover a point or bar for download, upload and total usage.</p></section>
  </main></div>;
}

function SubscriptionPage() {
  const { token } = Route.useParams();
  const { view } = Route.useSearch();
  // The compatibility route redirects Telegram's in-app browser here with
  // `?view=webview`. Keep the flag in this component (rather than relying on
  // a global) so SSR and a direct refresh render the same privacy-safe view.
  const webview = view === "webview";
  const { copied, copy } = useCopy();
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState("");
  const [stuck, setStuck] = useState(false);
  // Every chart keeps its own range: changing one never affects another.
  const [cardRange, setCardRange] = useState<PeriodRange>("hour");
  const [allTimeRange, setAllTimeRange] = useState<Range>("all");
  const [trafficRange, setTrafficRange] = useState<Range>("24h");
  const [speedRange, setSpeedRange] = useState<Range>("24h");


  const data = useQuery<SubData>({
    queryKey: ["sub-data", token],
    // The webview must never request the full subscription document: that
    // payload contains profiles and SSH/ZIVPN credentials even when the UI
    // hides them. It receives the separate stats-only response below instead.
    enabled: !webview,
    refetchInterval: 120_000,
    queryFn: async () => {
      const r = await fetch(`/sub/${token}/data`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(r.status === 404 ? "This link is no longer valid." : "Cannot load subscription.");
      return r.json();
    },
    retry: 1,
  });

  /**
   * Statistics poll. Same path as the page payload (`/sub/{token}/data`) with
   * `?stats=1`, which returns only the measured counters, period totals and
   * traffic series — cheap enough to poll, and the panel gates the whole /sub
   * surface with a concurrency semaphore so an open tab can never starve the
   * host. Failures simply keep the last good numbers on screen.
   */
  const stats = useQuery<SubStats>({
    queryKey: ["sub-stats", token],
    // The shared ledger supports every protocol, including ZIVPN.
    enabled: webview || !!data.data,
    // Back off instead of hammering: when the panel answers 429/503 (busy or
    // rate limited) a fixed 8s poll from every open tab is exactly what keeps
    // it saturated. Each consecutive failure doubles the interval, up to 2min.
    refetchInterval: (q) => Math.min(8000 * 2 ** Math.min(q.state.fetchFailureCount, 4), 120_000),
    refetchIntervalInBackground: false,
    retry: 0,
    queryFn: async () => {
      const r = await fetch(`/sub/${token}/data?stats=1`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error("stats unavailable");
      return r.json();
    },
  });

  const d = data.data;
  const s = stats.data;
  const subUrl = d?.subUrl || (typeof window !== "undefined" ? `${window.location.origin}/sub/${token}` : "");

  // The subscription title is configured in Settings → Subscription links.
  // Route `head()` runs before public data is available, so update the live
  // document once it arrives rather than leaving every user tab titled
  // "Your subscription". The root route owns the panel favicon, which is
  // shared by this public page as well.
  useEffect(() => {
    if (d?.title) document.title = d.title;
  }, [d?.title]);

  useEffect(() => {
    if (!showQr || !subUrl) return;
    let alive = true;
    QRCode.toDataURL(subUrl, { margin: 1, width: 320, errorCorrectionLevel: "M" })
      .then((url) => alive && setQr(url))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [showQr, subUrl]);

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);



  const used = s?.usedBytes ?? d?.usedBytes ?? 0;
  const quota = s?.quotaBytes ?? d?.quotaBytes ?? 0;
  const online = s?.online ?? d?.online ?? false;
  const onlineIps = s?.onlineIps ?? d?.onlineIps ?? 0;
  const left = daysLeft(d?.expiresAt || "");
  const periods: Periods = s?.periods ?? d?.periods ?? EMPTY_PERIODS;
  const cmp = RANGE_PERIOD[cardRange];
  const nowP = periods[cmp.now] ?? EMPTY_TOTALS;
  const prevP = periods[cmp.prev] ?? EMPTY_TOTALS;

  // Freshest series available: the stats poll ships them, the initial payload
  // seeds them, so charts move on the same cadence as the counters.
  const fineRows = s?.fine ?? d?.fine ?? [];
  const hourlyRows = s?.hourly ?? d?.hourly ?? [];
  const dailyRows = s?.daily ?? d?.daily ?? [];

  /** Each chart builds its own series from its own selected range. */
  const trafficChart = useMemo(() => buildSeries(trafficRange, hourlyRows, dailyRows), [trafficRange, hourlyRows, dailyRows]);
  const speedChart = useMemo(() => buildSeries(speedRange, hourlyRows, dailyRows), [speedRange, hourlyRows, dailyRows]);
  const allTimeChart = useMemo(() => buildSeries(allTimeRange, hourlyRows, dailyRows), [allTimeRange, hourlyRows, dailyRows]);

  /** Previous comparable window for the traffic chart. null for all-time. */
  const prevWindowTotal = useMemo(() => {
    if (trafficRange === "all") return null;
    if (trafficRange === "24h") return periods.yesterday?.bytes ?? 0;
    const days = trafficRange === "7d" ? 7 : 30;
    const rows = dailyRows.slice(-(days * 2), -days);
    return rows.reduce((a, r) => a + r.totalBytes, 0);
  }, [trafficRange, dailyRows, periods.yesterday]);

  const imports = useMemo(
    () =>
      subUrl
        ? [
            { label: "v2rayNG", href: `v2rayng://install-sub?url=${encodeURIComponent(subUrl)}` },
            { label: "Hiddify", href: `hiddify://install-config?url=${encodeURIComponent(subUrl)}` },
            { label: "Streisand", href: `streisand://import/${subUrl}` },
            { label: "sing-box", href: `sing-box://import-remote-profile?url=${encodeURIComponent(subUrl)}` },
          ]
        : [],
    [subUrl],
  );

  const groups = useMemo(() => groupProfiles(d?.profiles ?? []), [d?.profiles]);
  const nodeCount = useMemo(
    () => new Set((d?.profiles ?? []).map((p) => p.nodeId || p.host)).size,
    [d?.profiles],
  );


  if ((!webview && data.isLoading) || (webview && stats.isLoading)) {
    return (
      <div className="sub-root">
        <div className="sub-shell">
          <div className="sub-hero">
            <p className="sub-eyebrow">Loading</p>
            <h1 className="sub-title">One moment…</h1>
          </div>
        </div>
      </div>
    );
  }

  if ((!webview && (data.isError || !d)) || (webview && stats.isError)) {
    return (
      <div className="sub-root">
        <div className="sub-shell">
          <div className="sub-hero sub-fade">
            <p className="sub-eyebrow">Subscription</p>
            <h1 className="sub-title">Link unavailable</h1>
            <p className="sub-lede">
              {(data.error as Error)?.message ||
                "This subscription link is invalid or has expired. Request a new one from your provider."}
            </p>
            <div className="sub-actions">
              <button className="sub-btn" onClick={() => void (webview ? stats.refetch() : data.refetch())}>
                <RefreshCw size={15} /> Try again
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // The regular page requires the full public subscription payload. The
  // webview intentionally has no such payload: it fetched stats only.
  if (!webview && !d) return null;

  // `/sub/webview/:token` is deliberately usage-only. Returning before any
  // profile, credential, connection, import, or account-detail rendering
  // keeps this true for Xray, SSH, and ZIVPN alike.
  if (webview) return <UsageWebview periods={periods} cardRange={cardRange} setCardRange={setCardRange} chart={trafficChart} chartRange={trafficRange} setChartRange={setTrafficRange} used={used} />;
  if (!d) return null;

  const statusTone = d.status === "active" || d.status === "trial" ? (online ? "live" : "idle") : "bad";
  // ZIVPN is a UDP password daemon: it measures no traffic and tracks no
  // devices, so the whole analytics surface is replaced by the four facts a
  // ZIVPN user actually needs — username, password, host and expiry.
  const isZivpn = d.protocol === "zivpn";
  const zivpnHosts = Array.from(new Set(d.profiles.map((p) => p.host).filter(Boolean)));
  // SSH clients (HTTP Injector, NapsternetV, SSH tunnel apps) never import a
  // link: the user types host, port, username and password by hand. Show that
  // account summary explicitly, per server, so nothing has to be guessed.
  const isSsh = d.protocol === "ssh";
  const sshLogin = d.sshUsername || d.username;
  const serviceServers = (isSsh || isZivpn)
    ? Array.from(
        d.profiles.reduce((map, p) => {
          if (!p.host) return map;
          // One entry per node: two nodes can share the same root VPN domain.
          const key = (p as { nodeId?: string }).nodeId || p.node || p.host;
          const entry = map.get(key) ?? {
            host: p.host,
            label: p.nodeLabel || p.node || "",
            flag: p.flag || "",
            ports: [] as { port: number; kind: string }[],
          };
          const kind =
            p.network === "ws" && p.security === "tls"
              ? "WebSocket + TLS (SSL/SNI)"
              : p.network === "ws"
                ? "WebSocket (plain HTTP)"
                : "Direct SSH (TCP)";
          if (!entry.ports.some((x) => x.port === p.port && x.kind === kind))
            entry.ports.push({ port: p.port, kind });
          map.set(key, entry);
          return map;
        }, new Map<string, { host: string; label: string; flag: string; ports: { port: number; kind: string }[] }>()).values(),
      )
    : [];
  const sshServers = serviceServers;
  const isWg = d.protocol === "wireguard" || d.protocol === "amneziawg";
  const isMtp = d.protocol === "mtproto";
  // Only Xray accounts have a subscription link apps import, CDN routes and
  // Cloudflare ports. Every other protocol gets its own page below.
  const isXray = !isZivpn && !isSsh && !isWg && !isMtp;
  const wgEntries = d.wireguard ?? [];
  const mtpEntries = d.mtproto ?? [];
  const protoName = PROTOCOL_NAME[d.protocol] ?? d.protocol.toUpperCase();
  const serverCount = isWg ? wgEntries.length : isMtp ? mtpEntries.length : nodeCount || groups.length;

  return (
    <div className="sub-root">
      <div className="sub-shell">
        <header className="sub-nav" data-stuck={stuck}>
          <span className="sub-brand">{d.brandLogoUrl ? <img className="sub-brand-logo" src={d.brandLogoUrl} alt="" /> : null}{d.title}</span>
          <span className="sub-pill" data-tone={statusTone}>
            <span className="sub-dot" />
            {online ? "Connected" : d.status === "active" ? "Idle" : d.status}
          </span>
        </header>

        <section className="sub-hero sub-fade">
          <p className="sub-eyebrow">{d.planName || `${protoName} plan`}</p>
          <h1 className="sub-title">{d.username}</h1>
          <p className="sub-lede">
            {isZivpn
              ? "ZIVPN account"
              : quota > 0
              ? `${fmtBytes(Math.max(0, quota - used))} remaining of ${fmtBytes(quota)}`
              : "Unlimited traffic"}
            {left !== null ? ` · ${left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "expired"}` : ""}
          </p>
          {/* The webview (Telegram in-app browser) is usage-only: no link,
              no QR, no configs — matching the admin's privacy expectation. */}
          {!webview && (isWg || isMtp) && <PlanMeter used={used} quota={quota} daysLeft={left} />}
          {!webview && isXray && (
            <>
              {/* Put the plan summary ahead of connection controls so usage is
                  the first thing visible in the public subscription view. */}
              <PlanMeter used={used} quota={quota} daysLeft={left} />
              <div className="sub-actions">
                <button className="sub-btn" data-variant="primary" onClick={() => void copy("url", subUrl)}>
                  {copied === "url" ? <Check size={15} /> : <Copy size={15} />}
                  {copied === "url" ? "Copied" : "Copy subscription link"}
                </button>
                <button className="sub-btn" onClick={() => setShowQr((v) => !v)}>
                  <QrCode size={15} /> {showQr ? "Hide QR" : "Show QR"}
                </button>
              </div>
              {showQr && (
                <div className="sub-qr-wrap sub-fade">
                  {qr ? <img className="sub-qr" src={qr} width={200} height={200} alt="Subscription QR code" /> : null}
                  <p className="sub-section-note">Scan in your VPN app to import instantly.</p>
                </div>
              )}
            </>
          )}

        </section>

        {isZivpn && (
          <section className="sub-section">
            <div className="sub-section-head">
              <h2 className="sub-section-title">Your ZIVPN account</h2>
              <span className="sub-section-note">UDP account details</span>
            </div>
            <ServiceSummary servers={serviceServers} />
            <div className="sub-grid">
              <div className="sub-card">
                <p className="sub-stat-label">Username</p>
                <p className="sub-stat-value sub-mono" style={{ fontSize: 18 }}>{d.username}</p>
                <button className="sub-btn" data-variant="quiet" onClick={() => void copy("zu", d.username)}>
                  {copied === "zu" ? <Check size={15} /> : <Copy size={15} />} Copy
                </button>
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">Password</p>
                <p className="sub-stat-value sub-mono" style={{ fontSize: 18 }}>{d.password || "—"}</p>
                {d.password ? (
                  <button className="sub-btn" data-variant="quiet" onClick={() => void copy("zp", d.password ?? "")}>
                    {copied === "zp" ? <Check size={15} /> : <Copy size={15} />} Copy
                  </button>
                ) : null}
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">{zivpnHosts.length > 1 ? "Hosts" : "Host"}</p>
                {zivpnHosts.length ? (
                  zivpnHosts.map((h) => (
                    <p className="sub-stat-value sub-mono" style={{ fontSize: 16 }} key={h}>{h}</p>
                  ))
                ) : (
                  <p className="sub-stat-value" style={{ fontSize: 18 }}>—</p>
                )}
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">Expiry date</p>
                <p className="sub-stat-value" style={{ fontSize: 18 }}>
                  {d.expiresAt ? new Date(d.expiresAt).toLocaleDateString() : "no expiry"}
                </p>
                <p className="sub-stat-sub">
                  {left !== null ? (left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "expired") : ""}
                </p>
              </div>
            </div>
          </section>
        )}

        {isWg && (
          <WgSection
            entries={wgEntries}
            flavor={d.protocol === "amneziawg" ? "AmneziaWG" : "WireGuard"}
            copied={copied}
            onCopy={(k, v) => void copy(k, v)}
          />
        )}

        {isMtp && <MtpSection entries={mtpEntries} copied={copied} onCopy={(k, v) => void copy(k, v)} />}

        {isSsh && (
          <section className="sub-section">
            <div className="sub-section-head">
              <h2 className="sub-section-title">Your SSH account</h2>
              <span className="sub-section-note">use these details in your tunnel app</span>
            </div>
            <div className="sub-card sub-service-card">
              <p className="sub-stat-label">Account summary · {sshServers[0]?.flag ? `${sshServers[0].flag} ` : ""}{sshServers[0]?.label || "Server"}{sshServers.length > 1 ? ` + ${sshServers.length - 1} more` : ""}</p>
              <div className="sub-grid">
              <div className="sub-card">
                <p className="sub-stat-label">Username</p>
                <p className="sub-stat-value sub-mono" style={{ fontSize: 18 }}>{sshLogin}</p>
                <button className="sub-btn" data-variant="quiet" onClick={() => void copy("su", sshLogin)}>
                  {copied === "su" ? <Check size={15} /> : <Copy size={15} />} Copy
                </button>
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">Password</p>
                <p className="sub-stat-value sub-mono" style={{ fontSize: 18 }}>{d.password || "—"}</p>
                {d.password ? (
                  <button className="sub-btn" data-variant="quiet" onClick={() => void copy("sp", d.password ?? "")}>
                    {copied === "sp" ? <Check size={15} /> : <Copy size={15} />} Copy
                  </button>
                ) : null}
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">Expiry date</p>
                <p className="sub-stat-value" style={{ fontSize: 18 }}>
                  {d.expiresAt ? new Date(d.expiresAt).toLocaleDateString() : "no expiry"}
                </p>
                <p className="sub-stat-sub">
                  {left !== null ? (left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "expired") : ""}
                </p>
              </div>
              <div className="sub-card">
                <p className="sub-stat-label">IP limit</p>
                <p className="sub-stat-value" style={{ fontSize: 18 }}>{d.ipLimit || "Unlimited"}</p>
                <p className="sub-stat-sub">{d.ipLimit ? "devices may connect at once" : "no device limit"}</p>
              </div>
              </div>

            <div className="sub-service-servers">
              <div className="sub-card sub-service-summary">
                <p className="sub-stat-label">Hosts · {sshServers.length} server{sshServers.length === 1 ? "" : "s"}</p>
                {sshServers.length ? (
                  <ul className="sub-host-list">
                    {sshServers.map((s, i) => (
                      <li key={`${s.host}-${i}`}>
                        <span className="sub-host-name">{s.flag ? `${s.flag} ` : ""}{s.label || `Server ${i + 1}`}</span>
                        <span className="sub-mono sub-host-addr">{s.host}</span>
                        <button className="sub-btn" data-variant="quiet" onClick={() => void copy(`hl-${i}`, s.host)}>
                          {copied === `hl-${i}` ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="sub-stat-sub">No server is ready for this account yet.</p>
                )}
                <p className="sub-stat-sub" style={{ marginTop: 10 }}>Pick any host, then use its direct or WebSocket port in your tunnel app.</p>
              </div>
              {sshServers.length ? (
                sshServers.map((s, i) => (
                  <div className="sub-card" key={`${s.host}-${i}`}>
                    <p className="sub-stat-label">{s.flag ? `${s.flag} ` : ""}{s.label ? `Server · ${s.label}` : `Server ${i + 1}`}</p>
                    <p className="sub-stat-label" style={{ marginTop: 8 }}>VPN host</p>
                    <p className="sub-stat-value sub-mono" style={{ fontSize: 16, wordBreak: "break-all" }}>{s.host}</p>
                    <button className="sub-btn" data-variant="quiet" onClick={() => void copy(`sh-${i}`, s.host)}>
                      {copied === `sh-${i}` ? <Check size={15} /> : <Copy size={15} />} Copy host
                    </button>
                    <div className="sub-port-list">
                      {[...s.ports].sort((x, y) => Number(y.kind === "Direct SSH (TCP)") - Number(x.kind === "Direct SSH (TCP)")).map(({ port, kind }) => (
                        <p className="sub-stat-sub" key={`${port}-${kind}`}><b>Port {port}</b> · {kind}</p>
                      ))}
                    </div>
                    <p className="sub-stat-sub" style={{ marginTop: 10 }}>
                      WebSocket path: <span className="sub-mono">/</span>
                    </p>
                  </div>
                ))
              ) : (
                <div className="sub-card">
                  <p className="sub-stat-label">Server</p>
                  <p className="sub-stat-value" style={{ fontSize: 18 }}>—</p>
                </div>
              )}
            </div>
            </div>
          </section>
        )}



        {!isZivpn && (
        <section className="sub-section">
          <div className="sub-section-head">
            <h2 className="sub-section-title">Usage</h2>
            <span className="sub-section-note">measured traffic</span>
          </div>

          {/* Period comparison cards — their own local period selector, kept
              independent from every chart on the page. */}
          <div className="sub-section-head" style={{ marginBottom: 8 }}>
            <span className="sub-section-note">Comparison</span>
            <RangeTabs value={cardRange} onChange={setCardRange} ranges={PERIOD_RANGES} />
          </div>
          <div className="sub-grid">
            <CompareCard
              label={cmp.nowLabel}
              value={fmtBytes(nowP.bytes)}
              now={nowP.bytes}
              prev={prevP.bytes}
              prevLabel={cmp.prevLabel}
            />
            <CompareCard
              label={`Download · ${cmp.nowLabel.toLowerCase()}`}
              value={fmtBytes(nowP.downBytes)}
              now={nowP.downBytes}
              prev={prevP.downBytes}
              prevLabel={cmp.prevLabel}
            />
            <CompareCard
              label={`Upload · ${cmp.nowLabel.toLowerCase()}`}
              value={fmtBytes(nowP.upBytes)}
              now={nowP.upBytes}
              prev={prevP.upBytes}
              prevLabel={cmp.prevLabel}
            />

          </div>

          <div className="sub-section-head" style={{ marginTop: 18, marginBottom: 8 }}>
            <h2 className="sub-section-title">Usage overview</h2>
          </div>
          <div className="sub-grid">
            {/* The three traffic figures share one source: total is always down + up. */}
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Total Usage</p><p className="sub-stat-value">{fmtBytes(allTimeChart.rows.reduce((a, row) => a + row.txBytes + row.rxBytes, 0))}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Download</p><p className="sub-stat-value">{fmtBytes(allTimeChart.rows.reduce((a, row) => a + row.txBytes, 0))}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Upload</p><p className="sub-stat-value">{fmtBytes(allTimeChart.rows.reduce((a, row) => a + row.rxBytes, 0))}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Plan Limit</p><p className="sub-stat-value">{quota > 0 ? fmtBytes(quota) : "Unlimited"}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Remaining Limit</p><p className="sub-stat-value">{quota > 0 ? fmtBytes(Math.max(0, quota - used)) : "Unlimited"}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Speed Limit</p><p className="sub-stat-value">{(s?.speedDownBps || s?.speedUpBps) ? `↓ ${fmtBps(s?.speedDownBps ?? 0)}` : "Unlimited"}</p><p className="sub-stat-sub">{(s?.speedDownBps || s?.speedUpBps) ? `↑ ${fmtBps(s?.speedUpBps ?? 0)}` : "no speed cap"}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Expiry</p><p className="sub-stat-value">{left !== null ? (left > 0 ? `${left}d` : "expired") : "∞"}</p><p className="sub-stat-sub">{d.expiresAt ? new Date(d.expiresAt).toLocaleDateString(undefined, { timeZone: "UTC" }) : "no expiry"}</p></div>
          </div>

          {/* The selected period's real download/upload split. */}
          <div style={{ marginTop: 10 }}>
            <div className="sub-card">
              <div className="sub-chart-head">
                <div className="sub-legend">
                  <span>
                    <i style={{ background: "var(--sub-accent)" }} /> Download
                  </span>
                  <span>
                    <i style={{ background: "var(--sub-accent-2)" }} /> Upload
                  </span>
                  <span><i style={{ background: "var(--sub-ink-faint)" }} /> Total</span>
                </div>
                <RangeTabs value={trafficRange} onChange={setTrafficRange} ranges={SERIES_RANGES} />
              </div>
              {trafficChart.kind === "bar" ? (
                <BarChart rows={trafficChart.rows} labels={trafficChart.labels} />
              ) : (
                <LineChart rows={trafficChart.rows} labels={trafficChart.labels} />
              )}
              <div className="sub-section-head" style={{ marginTop: 10, marginBottom: 0 }}>
                <span className="sub-section-note">
                  {fmtBytes(trafficChart.total)} · {trafficChart.bucket === "hour" ? "per hour" : "per day"}
                </span>
                <span className="sub-section-note">
                  {prevWindowTotal === null
                    ? "all recorded traffic"
                    : `${fmtBytes(prevWindowTotal)} in the previous ${RANGE_LABEL[trafficRange]}`}
                </span>
              </div>
            </div>
          </div>

          <div className="sub-section-head" style={{ marginTop: 18, marginBottom: 8 }}>
            <h2 className="sub-section-title">All Time Usage</h2>
            <RangeTabs value={allTimeRange} onChange={setAllTimeRange} ranges={SERIES_RANGES} />
          </div>
          <div className="sub-grid">
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Download</p><p className="sub-stat-value">{fmtBytes(allTimeChart.rows.reduce((a, row) => a + row.txBytes, 0))}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Upload</p><p className="sub-stat-value">{fmtBytes(allTimeChart.rows.reduce((a, row) => a + row.rxBytes, 0))}</p></div>
            <div className="sub-card" data-compact="1"><p className="sub-stat-label">Total</p><p className="sub-stat-value">{fmtBytes(allTimeChart.total)}</p></div>
          </div>

          {/* Speed: average throughput per bucket over its own selected range.
              Only one speed graph on the page. */}
          <div style={{ marginTop: 10 }}>
            <div className="sub-card">
              <div className="sub-chart-head">
                <h3 className="sub-section-title">Speed</h3>
                <div className="sub-legend" style={{ marginLeft: "auto", marginRight: 10 }}>
                  <span>
                    <i style={{ background: "var(--sub-accent)" }} /> Download
                  </span>
                  <span>
                    <i style={{ background: "var(--sub-accent-2)" }} /> Upload
                  </span>
                </div>
                <RangeTabs value={speedRange} onChange={setSpeedRange} ranges={SERIES_RANGES} />
              </div>
              <SpeedSeries samples={speedChart.speed} labels={speedChart.labels} />
              <div className="sub-section-head" style={{ marginTop: 10, marginBottom: 0 }}>
                <span className="sub-section-note">
                  avg {fmtBps(
                    speedChart.speed.length
                      ? speedChart.speed.reduce((a, p) => a + p.down + p.up, 0) / speedChart.speed.length
                      : 0,
                  )}
                </span>
                <span className="sub-section-note">
                  <Activity size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 4 }} />
                  now {fmtBps(s?.downBps ?? 0)} down · {fmtBps(s?.upBps ?? 0)} up
                </span>
              </div>
            </div>
          </div>

          {/* Subscription details */}
          <div className="sub-grid" style={{ marginTop: 10 }}>
            <div className="sub-card">
              <p className="sub-stat-label">Plan</p>
              <p className="sub-stat-value" style={{ fontSize: 18 }}>{d.planName || "—"}</p>
              <p className="sub-stat-sub">{d.trial ? "trial account" : protoName}</p>
            </div>
            <div className="sub-card">
              <p className="sub-stat-label">Servers</p>
              <p className="sub-stat-value">{serverCount}</p>
              <p className="sub-stat-sub">
                {isXray
                  ? `${groups.length} countr${groups.length === 1 ? "y" : "ies"} · ${d.profiles.length} configs`
                  : isWg
                    ? "direct UDP connection"
                    : isMtp
                      ? "direct Telegram connection"
                      : `${d.profiles.length} configs`}
              </p>
            </div>
            <div className="sub-card">
              <p className="sub-stat-label">This week</p>
              <p className="sub-stat-value">{fmtBytes(d.weekBytes)}</p>
              <p className="sub-stat-sub">{fmtBytes(d.monthBytes)} this month</p>
            </div>
            <div className="sub-card">
              <p className="sub-stat-label">Member since</p>
              <p className="sub-stat-value" style={{ fontSize: 18 }}>
                {d.createdAt ? new Date(d.createdAt).toLocaleDateString() : "—"}
              </p>
              <p className="sub-stat-sub">refreshes every {d.updateHours}h</p>
            </div>
          </div>
        </section>
        )}

        {isXray && (
        <section className="sub-section">
          <div className="sub-section-head">
            <h2 className="sub-section-title">Set up</h2>
            <span className="sub-section-note">Updates every {d.updateHours}h</span>
          </div>
          <div className="sub-url">
            <Link2 size={15} color="currentColor" opacity={0.5} />
            <code className="sub-mono">{subUrl}</code>
            <button className="sub-btn" data-variant="quiet" onClick={() => void copy("url2", subUrl)}>
              {copied === "url2" ? <Check size={15} /> : <Copy size={15} />}
            </button>
          </div>
          <div className="sub-actions" style={{ justifyContent: "flex-start" }}>
            {imports.map((i) => (
              <a key={i.label} className="sub-btn" href={i.href}>
                <Download size={15} /> {i.label}
              </a>
            ))}
          </div>
        </section>
        )}

        {isXray && d.profiles.length > 0 && (
          <section className="sub-section">
            <div className="sub-section-head">
            <h2 className="sub-section-title">Your active configs</h2>
              <span className="sub-section-note">{nodeCount} node{nodeCount === 1 ? "" : "s"} · {d.profiles.length} config{d.profiles.length === 1 ? "" : "s"}</span>
            </div>
            <div className="sub-countries">
              {groups.map((country) => (
                <div className="sub-country" key={country.key}>
                  <div className="sub-country-head">
                    <span className="sub-country-flag">{country.flag}</span>
                    <span>{country.name}</span>
                  </div>
                  {country.nodes.map((node) => (
                    <SubNodeSection
                      key={node.key}
                      node={node}
                      username={d.username}
                      copied={copied}
                      onCopy={(k, v) => void copy(k, v)}
                      defaultOpen={nodeCount <= 3}
                    />
                  ))}
                </div>
              ))}
            </div>
            {!d.showRaw && (
              <p className="sub-section-note" style={{ marginTop: 10 }}>
                Raw configs are hidden. Import the subscription link above instead.
              </p>
            )}
          </section>
        )}

        {d.contacts.length > 0 && (
          <section className="sub-section">
            <div className="sub-section-head">
              <h2 className="sub-section-title">Help &amp; contact</h2>
              <span className="sub-section-note">We usually reply fast</span>
            </div>
            <div className="sub-actions" style={{ justifyContent: "flex-start" }}>
              {d.contacts.map((c) => (
                <a
                  key={c.kind}
                  className="sub-btn"
                  data-variant={c.kind === "support" ? "primary" : undefined}
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MessageCircle size={15} /> {c.label}
                </a>
              ))}
            </div>
          </section>
        )}

        <p className="sub-foot">
          <Gauge size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} />
          {d.title} · live figures refresh automatically
        </p>
      </div>
    </div>
  );
}
