import { BRAND_ICONS, BRAND_NAME } from "@/lib/brand";
import symbol from "@/assets/reignovax-symbol.svg";
import pageStyles from "@/subscription.css?url";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity, AlertTriangle, ArrowDown, ArrowDownToLine, ArrowRight, ArrowUp, ArrowUpRight, CalendarDays, Check, ChevronDown,
  Clipboard, Clock, Globe2, KeyRound, Link2, MessageCircle, QrCode, Radio, RefreshCw, Search, Server, ShieldCheck, Wifi, X,
} from "lucide-react";

export const Route = createFileRoute("/sub/$token")({
  validateSearch: (search: Record<string, unknown>) => ({
    view: search.view === "webview" ? ("webview" as const) : search.view === "telegram" ? ("telegram" as const) : undefined,
  }),
  head: () => ({
    meta: [
      { title: `Subscription · ${BRAND_NAME}` },
      { name: "description", content: `Manage your ${BRAND_NAME} connection and view your usage.` },
      { name: "robots", content: "noindex,nofollow" },
      { name: "referrer", content: "no-referrer" },
      { name: "theme-color", content: "#101019" },
    ],
    links: [...BRAND_ICONS, { rel: "stylesheet", href: pageStyles }],
  }),
  component: SubscriptionPage,
});

type Profile = {
  label: string;
  host: string;
  port: number;
  network: string;
  security: string;
  link?: string;
  text?: string;
  node?: string;
  nodeId?: string;
  nodeHost?: string;
  nodeLabel?: string;
  country?: string;
  countryName?: string;
  city?: string;
  flag?: string;
  cdn?: string;
  mode?: string;
  path?: string;
};

type Location = { nodeId: string; node: string; country: string; countryName: string; flag: string; city: string };
type Tunnel = Location & { kind: "wg" | "awg"; endpoint: string; address: string; mtu: number; dns: string[]; conf: string; filename: string; vpnLink: string };
type Proxy = Location & { host: string; port: number; running: boolean; links: { mode: string; label: string; tg: string; https: string; secret: string }[] };
type Traffic = { rxBytes: number; txBytes: number };
type Totals = { bytes: number; downBytes: number; upBytes: number };
type Stats = {
  status: string;
  online: boolean;
  onlineIps: number;
  ipLimit: number;
  usedBytes: number;
  quotaBytes: number;
  downBps: number;
  upBps: number;
  speedDownBps?: number;
  speedUpBps?: number;
  hourly?: (Traffic & { t: string })[];
  daily?: (Traffic & { day: string })[];
  periods?: Record<string, Totals>;
};
type Subscription = Stats & {
  brandLogoUrl?: string;
  username: string;
  subscriptionName?: string;
  sshUsername?: string;
  password?: string;
  protocol: string;
  planName: string;
  expiresAt: string;
  createdAt: string;
  updateHours: number;
  subUrl: string;
  showRaw: boolean;
  profiles: Profile[];
  contacts: { kind: string; label: string; url: string }[];
  wireguard?: Tunnel[];
  mtproto?: Proxy[];
};

const protocolNames: Record<string, string> = {
  vless: "VLESS", vmess: "VMess", trojan: "Trojan", ssh: "SSH", zivpn: "ZiVPN",
  wireguard: "WireGuard", amneziawg: "AmneziaWG", mtproto: "Telegram proxy",
};
const networkNames: Record<string, string> = {
  tcp: "TCP", ws: "WebSocket", xhttp: "XHTTP", httpupgrade: "HTTP Upgrade", grpc: "gRPC",
  "reality-tcp": "REALITY TCP", "reality-xhttp": "REALITY XHTTP", udp: "UDP",
};
const ranges = [
  { label: "24h", count: 24, current: "last24h", previous: "previous24h" },
  { label: "7d", count: 7, current: "days7", previous: "previousDays7" },
  { label: "30d", count: 30, current: "days30", previous: "previousDays30" },
  { label: "History", count: 0, current: "", previous: "" },
] as const;

function formatSize(input: number, speed = false) {
  const units = speed ? ["bps", "Kbps", "Mbps", "Gbps", "Tbps"] : ["B", "KB", "MB", "GB", "TB"];
  const radix = speed ? 1000 : 1024;
  let value = Number.isFinite(input) && input > 0 ? input : 0;
  let unit = 0;
  while (value >= radix && unit < units.length - 1) {
    value /= radix;
    unit += 1;
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: unit ? 1 : 0 }) + " " + units[unit];
}

function displayDate(value: string, options?: Intl.DateTimeFormatOptions) {
  const time = Date.parse(value);
  return Number.isFinite(time)
    ? new Intl.DateTimeFormat("en", { dateStyle: options ? undefined : "medium", timeZone: "UTC", ...options }).format(time)
    : "";
}

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Human countdown like "3d 4h left" / "in 5h 20m" / "Expired 2 days ago". */
function formatCountdown(targetMs: number, now: number): { text: string; expired: boolean } | null {
  if (!Number.isFinite(targetMs)) return null;
  const diff = targetMs - now;
  const expired = diff <= 0;
  let abs = Math.abs(diff);
  const days = Math.floor(abs / 86_400_000); abs -= days * 86_400_000;
  const hours = Math.floor(abs / 3_600_000); abs -= hours * 3_600_000;
  const mins = Math.floor(abs / 60_000);
  let span: string;
  if (days > 0) span = `${days}d ${hours}h`;
  else if (hours > 0) span = `${hours}h ${mins}m`;
  else span = `${Math.max(1, mins)}m`;
  return { text: expired ? `Expired ${span} ago` : `${span} left`, expired };
}

function useClipboard() {
  const [feedback, setFeedback] = useState<{ key: string; ok: boolean }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (key: string, value: string) => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      ok = false;
    }
    setFeedback({ key, ok });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFeedback(undefined), 2500);
  };
  return { feedback, copy };
}
type ClipboardActions = ReturnType<typeof useClipboard>;

function CopyButton({ clipboard, name, value, label, primary = false }: {
  clipboard: ClipboardActions; name: string; value: string; label: string; primary?: boolean;
}) {
  const complete = clipboard.feedback?.key === name && clipboard.feedback.ok;
  return <button type="button" className="signal-button" data-primary={primary} disabled={!value}
    onClick={() => void clipboard.copy(name, value)}><span aria-hidden="true">{complete ? <Check /> : <Clipboard />}</span>{complete ? "Copied" : label}</button>;
}

function QrButton({ value, label = "QR code" }: { value: string; label?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState<{ value: string; src: string }>();
  const src = image?.value === value ? image.src : undefined;
  useEffect(() => {
    if (!open || src !== undefined) return;
    let current = true;
    void import("qrcode").then(({ default: qr }) => qr.toDataURL(value, { margin: 3, width: 320, errorCorrectionLevel: "L" }))
      .then((result) => { if (current) setImage({ value, src: result }); })
      .catch(() => { if (current) setImage({ value, src: "" }); });
    return () => { current = false; };
  }, [open, value, src]);
  return <>
    <button type="button" className="signal-button" disabled={!value} onClick={() => { dialog.current?.showModal(); setOpen(true); }}>
      <QrCode aria-hidden="true" />{label}
    </button>
    <dialog ref={dialog} className="signal-dialog" aria-labelledby={titleId} onClose={() => setOpen(false)}>
      <div className="signal-row"><h2 id={titleId}>{label}</h2><button type="button" className="signal-icon-button"
        aria-label="Close QR code" onClick={() => dialog.current?.close()}><X /></button></div>
      <div className="signal-qr">
        {src ? <img src={src} width="240" height="240" alt="Scan to import in your VPN app" />
          : <p role="status">{src === "" ? "This configuration is too large for a QR code. Copy or download it instead." : "Generating QR code…"}</p>}
      </div>
      <p>Scan from inside your VPN app to import.</p>
    </dialog>
  </>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="signal-field"><dt>{label}</dt><dd>{children}</dd></div>;
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="signal-empty"><Server aria-hidden="true" /><p>{children}</p></div>;
}

function PageFrame({ children, data, usageOnly, busy }: {
  children: ReactNode; data?: Subscription; usageOnly?: boolean; busy?: boolean;
}) {
  return <div className="signal-page" aria-busy={busy}>
    <header className="signal-top">
      <div className="signal-wrap signal-top-inner">
        <a className="signal-brand" href="#overview">
          <span className="signal-brand-symbol"><img src={data?.brandLogoUrl || symbol} alt="" width="25" height="25" /></span>
          <span>{BRAND_NAME}</span>
        </a>
        {data ? <nav className="signal-nav" aria-label="Subscription">
          <a href="#overview">Overview</a><a href="#connect">Connections</a>
          {data.protocol !== "zivpn" && <a href="#usage">Usage</a>}
        </nav> : null}
        <span className="signal-private"><ShieldCheck aria-hidden="true" /> {usageOnly ? "Usage only" : "Private subscription"}</span>
      </div>
    </header>
    <main id="overview" className="signal-wrap signal-main">{children}</main>
  </div>;
}

function Overview({ data, stats, name, servers, contactUrl }: { data: Subscription; stats: Stats; name: string; servers: number; contactUrl?: string }) {
  const now = useNow();
  const active = stats.status === "active" || stats.status === "trial";
  const status = active ? (stats.online ? "Connected" : stats.status === "trial" ? "Trial active" : "Active") : stats.status || "Unavailable";
  const metered = data.protocol !== "zivpn";
  const capped = metered && stats.quotaBytes > 0;
  const remaining = Math.max(0, stats.quotaBytes - stats.usedBytes);
  const share = capped ? Math.min(100, Math.max(0, (stats.usedBytes / stats.quotaBytes) * 100)) : 0;
  const expiresMs = Date.parse(data.expiresAt);
  const countdown = formatCountdown(expiresMs, now);
  const expired = countdown?.expired === true;
  const expiringSoon = !expired && Number.isFinite(expiresMs) && expiresMs - now <= 3 * 86_400_000;
  const quotaReached = capped && stats.usedBytes >= stats.quotaBytes;
  const ipFull = stats.ipLimit > 0 && (stats.onlineIps || 0) >= stats.ipLimit;
  const title = data.subscriptionName || data.username;
  const dialLabel = metered
    ? (capped ? share + "% of plan used" : "Unlimited data")
    : servers + (servers === 1 ? " assigned server" : " assigned servers");

  return <section className="signal-hero" aria-labelledby="subscription-title">
    <div className="signal-hero-main">
      <div className="signal-hero-copy">
        <div className="signal-hero-meta">
          <span className="signal-status" data-active={active}><span />{status}</span>
          {data.planName ? <span>{data.planName}</span> : null}
        </div>
        <h1 id="subscription-title">{title}<span>.</span></h1>
        <p><span>{name} subscription</span>{data.subscriptionName ? <><span className="signal-divider" aria-hidden="true" /><span>{data.username}</span></> : null}</p>
        {(expired || expiringSoon || quotaReached || ipFull) && <div className="signal-hero-alerts" role="status">
          {expired && <span data-tone="danger"><AlertTriangle aria-hidden="true" />Expired {countdown?.text.replace("Expired ", "").replace(" ago", "")} ago</span>}
          {expiringSoon && <span data-tone="warn"><Clock aria-hidden="true" />Expires in {countdown?.text.replace(" left", "")}</span>}
          {quotaReached && <span data-tone="danger"><AlertTriangle aria-hidden="true" />Data allowance used up</span>}
          {ipFull && <span data-tone="warn"><Wifi aria-hidden="true" />Device limit reached</span>}
        </div>}
        {(expired || expiringSoon || quotaReached) && contactUrl && <a className="signal-button signal-hero-cta" data-primary="true" href={contactUrl} target="_blank" rel="noreferrer">
          <RefreshCw aria-hidden="true" />{expired || quotaReached ? "Renew / top up plan" : "Renew early"}<ArrowUpRight aria-hidden="true" />
        </a>}
      </div>
      <div className="signal-hero-side" aria-label={dialLabel}>
        <div className="signal-dial">
          {metered && capped
            ? <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" /><circle cx="60" cy="60" r="54" pathLength="100" strokeDasharray={share + " 100"} /></svg>
            : null}
          <div><strong>{metered ? (capped ? Math.round(share) + "%" : "∞") : servers}</strong><span>{metered ? (capped ? "Data used" : "Unlimited") : servers === 1 ? "Server" : "Servers"}</span></div>
        </div>
      </div>
    </div>
    <dl className="signal-hero-stats">
      {metered
        ? <Field label={capped ? "Data remaining" : "Total data used"}>{formatSize(capped ? remaining : stats.usedBytes)}</Field>
        : <Field label="Protocol">ZiVPN UDP</Field>}
      <Field label="Expires"><CalendarDays aria-hidden="true" />{displayDate(data.expiresAt) || "No expiry"}{countdown && <small className="signal-countdown" data-expired={expired}>{countdown.text}</small>}</Field>
      <Field label="Servers"><Globe2 aria-hidden="true" />{servers}</Field>
      {metered && <Field label={stats.online ? "Connected devices" : "Devices"}>
        <Wifi aria-hidden="true" />
        {stats.onlineIps || 0}{stats.ipLimit > 0 ? " / " + stats.ipLimit : ""}
      </Field>}
      {metered && <Field label="Live speed">
        <Activity aria-hidden="true" />
        {active && stats.online ? formatSize((stats.downBps || 0) + (stats.upBps || 0), true) : "—"}
      </Field>}
    </dl>
    {metered && <div className="signal-hero-usage">
      <div className="signal-hero-usage-head"><span>{formatSize(stats.usedBytes)} used</span>{capped && <span>{formatSize(stats.quotaBytes)} allowance</span>}</div>
      <div className="signal-usage-bar" role="progressbar" aria-label="Data allowance used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={capped ? Math.round(share) : 0} aria-valuetext={capped ? `${Math.round(share)}% of ${formatSize(stats.quotaBytes)} used` : "Unlimited data"}>
        <i style={{ width: (capped ? share : 0) + "%" }} data-full={quotaReached} />
      </div>
    </div>}
  </section>;
}

function StatusHints({ data, stats, contactUrl }: { data: Subscription; stats: Stats; contactUrl?: string }) {
  const now = useNow(60_000);
  const expiresMs = Date.parse(data.expiresAt);
  const expired = Number.isFinite(expiresMs) && expiresMs <= now;
  const inactive = stats.status !== "active" && stats.status !== "trial";
  const zivpn = data.protocol === "zivpn";
  const capped = !zivpn && stats.quotaBytes > 0;
  const quotaReached = capped && stats.usedBytes >= stats.quotaBytes;
  const nearQuota = capped && !quotaReached && stats.usedBytes / stats.quotaBytes >= 0.85;
  const ipFull = !zivpn && stats.ipLimit > 0 && (stats.onlineIps || 0) >= stats.ipLimit;
  const hints: { tone: "danger" | "warn" | "info"; title: string; body: string; cta?: boolean }[] = [];
  if (expired || inactive) hints.push({
    tone: "danger",
    title: expired ? "This subscription has expired" : `Subscription is ${stats.status || "inactive"}`,
    body: zivpn
      ? "Renew your plan to restore access. The password below starts working again as soon as the subscription is active."
      : "Renew your plan to restore access and refresh the servers below. Existing app imports will resume automatically.",
    cta: true,
  });
  if (quotaReached) hints.push({
    tone: "danger", title: "Data allowance finished",
    body: "You have used all the data in this plan. Top up or upgrade your plan to continue browsing, or wait for the next reset.",
    cta: true,
  });
  else if (nearQuota) hints.push({
    tone: "warn", title: "Almost out of data",
    body: `Only ${formatSize(Math.max(0, stats.quotaBytes - stats.usedBytes))} left in this plan. Consider topping up before it runs out.`,
    cta: true,
  });
  if (ipFull) hints.push({
    tone: "warn", title: "Device limit reached",
    body: `You are connected on ${stats.onlineIps} of ${stats.ipLimit} allowed devices. Disconnect another device or close extra app tabs, then reconnect here.`,
  });
  if (!zivpn && !stats.online && !expired && !inactive) hints.push({
    tone: "info", title: "Not connected right now",
    body: "Import the subscription in your VPN app and pick any server below. If the app shows an old server list, refresh the subscription inside the app.",
  });
  if (!hints.length) return null;
  return <section className="signal-card signal-hints" aria-labelledby="hints-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><ShieldCheck /></div>
      <div><h2 id="hints-title">Connection help</h2><p>What to do about the current status.</p></div></div>
    <ul className="signal-hint-list">{hints.map((hint) => <li key={hint.title} className="signal-hint" data-tone={hint.tone}>
      <AlertTriangle aria-hidden="true" />
      <div><strong>{hint.title}</strong><p>{hint.body}</p>
        {hint.cta && contactUrl && <a className="signal-text-link" href={contactUrl} target="_blank" rel="noreferrer"><MessageCircle aria-hidden="true" />Contact support to renew<ArrowRight aria-hidden="true" /></a>}
      </div>
    </li>)}</ul>
  </section>;
}

function UsageSnapshot({ stats }: { stats: Stats }) {
  const used = Math.max(0, Number(stats.usedBytes) || 0);
  const quota = Math.max(0, Number(stats.quotaBytes) || 0);
  const percent = quota ? Math.min(100, Math.round(used / quota * 100)) : 0;
  return <section className="signal-card signal-usage-summary" aria-labelledby="usage-summary-title">
    <header>
      <h1 id="usage-summary-title">Traffic overview</h1>
      <p>Check your data allowance, live speed, and recent traffic.</p>
    </header>
    <div className="signal-usage-overview">
      <figure className="signal-traffic-split signal-quota-split">
        <div className="signal-traffic-ring" aria-hidden="true" style={{
          background: quota
            ? `conic-gradient(var(--signal-down) 0 ${percent}%, var(--signal-ring-track) ${percent}% 100%)`
            : "var(--signal-ring-track)",
        }}><span>{quota ? percent + "%" : "∞"}<small>{quota ? "used" : "unlimited"}</small></span></div>
        <figcaption>
          <strong>{formatSize(used)} used</strong>
          <span>{quota ? formatSize(Math.max(0, quota - used)) + " remaining of " + formatSize(quota) : "Unlimited data allowance"}</span>
        </figcaption>
      </figure>
      <dl className="signal-usage-rates">
        <Field label="Live download"><ArrowDown aria-hidden="true" />{formatSize(stats.downBps, true)}</Field>
        <Field label="Live upload"><ArrowUp aria-hidden="true" />{formatSize(stats.upBps, true)}</Field>
      </dl>
    </div>
  </section>;
}

function TrafficChart({ stats }: { stats: Stats }) {
  const [selectedRange, setRange] = useState<(typeof ranges)[number]>(ranges[0]);
  const [speed, setSpeed] = useState(false);
  const [focus, setFocus] = useState<number>();
  const short = selectedRange.count === 24;
  const source = short
    ? (stats.hourly ?? []).slice(-24).map((row) => ({ ...row, label: displayDate(row.t, { hour: "2-digit", minute: "2-digit" }) }))
    : (stats.daily ?? []).slice(-selectedRange.count).map((row) => ({ ...row, label: displayDate(row.day, { month: "short", day: "numeric" }) }));
  const bucketSeconds = short ? 3600 : 86400;
  const scale = speed ? 8 / bucketSeconds : 1;
  const rows = source.map((row) => ({
    label: row.label,
    down: Math.max(0, row.txBytes || 0) * scale,
    up: Math.max(0, row.rxBytes || 0) * scale,
  }));
  const displayRows = rows.length > 45 ? rows.filter((_, index) => index % Math.ceil(rows.length / 45) === 0 || index === rows.length - 1) : rows;
  const max = Math.max(1, ...displayRows.map((row) => row.down + row.up));
  const totals = stats.periods?.[selectedRange.current] ?? {
    bytes: source.reduce((sum, row) => sum + row.txBytes + row.rxBytes, 0),
    downBytes: source.reduce((sum, row) => sum + row.txBytes, 0),
    upBytes: source.reduce((sum, row) => sum + row.rxBytes, 0),
  };
  const previous = stats.periods?.[selectedRange.previous]?.bytes;
  const detail = displayRows[focus ?? -1];
  const down = Math.max(0, Number(totals.downBytes) || 0);
  const up = Math.max(0, Number(totals.upBytes) || 0);
  const transferred = down + up;
  const downShare = transferred ? down / transferred * 100 : 0;
  return <section id="usage" className="signal-card signal-usage" aria-labelledby="usage-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><Activity /></div>
      <div><h2 id="usage-title">Usage</h2><p>Traffic history in UTC</p></div></div>
    <div className="signal-usage-controls">
      <div className="signal-switch" role="group" aria-label="History range">
        {ranges.map((range) => <button type="button" key={range.label} aria-pressed={selectedRange === range}
          onClick={() => { setRange(range); setFocus(undefined); }}>{range.label}</button>)}
      </div>
      <div className="signal-switch" role="group" aria-label="Measurement">
        <button type="button" aria-pressed={!speed} onClick={() => setSpeed(false)}>Data</button>
        <button type="button" aria-pressed={speed} onClick={() => setSpeed(true)}>Rate</button>
      </div>
    </div>
    <div className="signal-chart-summary">
      <strong>{formatSize(speed ? (stats.downBps || 0) + (stats.upBps || 0) : totals.bytes, speed)}</strong>
      <span>{speed ? "Current throughput" : previous !== undefined ? formatSize(previous) + " in the previous period" : "Total transferred"}</span>
    </div>
    {!speed && <figure className="signal-traffic-split" aria-label={`${selectedRange.label} download and upload breakdown`}>
      <div aria-hidden="true" className="signal-traffic-ring" style={{
        background: transferred
          ? `conic-gradient(var(--signal-down) 0 ${downShare}%, var(--signal-up) ${downShare}% 100%)`
          : "var(--signal-ring-track)",
      }}><span>{transferred ? Math.round(downShare) + "%" : "0 B"}<small>{transferred ? "download" : "transferred"}</small></span></div>
      <figcaption>
        <span><i aria-hidden="true" /><strong>Download</strong> {formatSize(down)}</span>
        <span><i aria-hidden="true" /><strong>Upload</strong> {formatSize(up)}</span>
      </figcaption>
    </figure>}
    {displayRows.some((row) => row.up + row.down > 0) ? <>
      <div className="signal-chart" role="group" aria-label={speed ? "Average throughput per interval" : "Traffic per interval"}>
        {displayRows.map((row, index) => <button type="button" className="signal-bar" key={index}
          onPointerEnter={() => setFocus(index)} onFocus={() => setFocus(index)} onClick={() => setFocus(index)}
          aria-label={row.label + ", download " + formatSize(row.down, speed) + ", upload " + formatSize(row.up, speed)}
          aria-pressed={index === focus}>
          <i style={{ height: row.up / max * 100 + "%" }} /><i style={{ height: row.down / max * 100 + "%" }} />
        </button>)}
      </div>
      <div className="signal-axis"><span>{displayRows[0]?.label}</span><span>{displayRows.at(-1)?.label}</span></div>
    </> : <div className="signal-chart signal-chart-empty">No traffic recorded in this range.</div>}
    <div className="signal-chart-legend" aria-live="polite">
      {detail?.label && <span>{detail.label}</span>}
      <span><ArrowDown /> {formatSize(detail?.down ?? (speed ? stats.downBps : totals.downBytes), speed)} down</span>
      <span><ArrowUp /> {formatSize(detail?.up ?? (speed ? stats.upBps : totals.upBytes), speed)} up</span>
    </div>
  </section>;
}

function ImportCard({ url, hours, clipboard }: { url: string; hours: number; clipboard: ClipboardActions }) {
  const apps = [
    ["v2rayNG", "v2rayng://install-sub?url=" + encodeURIComponent(url)],
    ["Hiddify", "hiddify://install-config?url=" + encodeURIComponent(url)],
    ["Streisand", "streisand://import/" + url],
    ["sing-box", "sing-box://import-remote-profile?url=" + encodeURIComponent(url)],
    ["Karing", "karing://install-config?url=" + encodeURIComponent(url)],
    ["NekoBox", "sn://subscription?url=" + encodeURIComponent(url)],
    ["Shadowrocket", "sub://" + btoa(url).replace(/=+$/, "")],
  ];
  return <section id="connect" className="signal-card signal-setup" aria-labelledby="connect-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><Link2 /></div>
      <div><h2 id="connect-title">Connect a device</h2><p>Import your subscription into a compatible VPN app.</p></div></div>
    <div className="signal-import">
      <div className="signal-row"><div><h3>Subscription link</h3><p>{hours > 0 ? "Apps refresh every " + hours + " hours" : "Use this link to import your servers"}</p></div><KeyRound aria-hidden="true" /></div>
      <div className="signal-actions">
        <CopyButton clipboard={clipboard} name="subscription" value={url} label="Copy link" primary />
        <QrButton value={url} label="Subscription QR" />
      </div>
      {clipboard.feedback?.key === "subscription" && !clipboard.feedback.ok &&
        <input className="signal-input signal-link-input" aria-label="Subscription link" readOnly value={url} onFocus={(event) => event.target.select()} />}
    </div>
    <h3 className="signal-app-title">Open in an app</h3>
    <div className="signal-apps">{apps.map(([label, href]) => <a key={label} className="signal-app" href={href}>
      <span className="signal-app-dot" aria-hidden="true" /><span>{label}</span><ArrowUpRight aria-hidden="true" />
    </a>)}</div>
  </section>;
}

function groupServers(profiles: Profile[]) {
  const grouped = new Map<string, { id: string; name: string; host: string; place: string; flag?: string; routes: Profile[] }>();
  for (const profile of profiles) {
    const id = profile.nodeId || profile.nodeHost || profile.host || profile.node || profile.label;
    const host = profile.nodeHost || profile.host;
    const current = grouped.get(id) ?? {
      id, name: profile.nodeLabel || profile.node || host || "Server", host,
      place: [profile.city, profile.countryName || profile.country].filter(Boolean).join(", "), flag: profile.flag, routes: [],
    };
    current.routes.push(profile);
    grouped.set(id, current);
  }
  return [...grouped.values()];
}

function ServerBrowser({ groups, showRaw, clipboard }: { groups: ReturnType<typeof groupServers>; showRaw: boolean; clipboard: ClipboardActions }) {
  const [query, setQuery] = useState("");
  const [network, setNetwork] = useState("");
  const networks = Array.from(new Set(groups.flatMap((server) => server.routes.map((route) => route.network)))).sort();
  const term = query.trim().toLowerCase();
  const visible = groups.flatMap((server) => {
    const matchesServer = (server.name + " " + server.place + " " + server.host).toLowerCase().includes(term);
    const routes = server.routes.filter((route) => (!network || route.network === network)
      && (matchesServer || [route.label, networkNames[route.network], route.security, route.cdn].join(" ").toLowerCase().includes(term)));
    return routes.length ? [{ ...server, routes }] : [];
  });
  return <section className="signal-card signal-servers" aria-labelledby="server-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><Globe2 /></div>
      <div><h2 id="server-title">Server directory</h2><p>{groups.length} {groups.length === 1 ? "server" : "servers"} assigned to your account</p></div></div>
    {groups.length > 0 && <div className="signal-filters">
      <label className="signal-search"><Search aria-hidden="true" /><input value={query} aria-label="Search locations or configurations"
        placeholder="Search servers or configurations…" onChange={(event) => setQuery(event.target.value)} /></label>
      <select className="signal-input" aria-label="Filter by transport" value={network} onChange={(event) => setNetwork(event.target.value)}>
        <option value="">All transports</option>{networks.map((item) => <option key={item} value={item}>{networkNames[item] || item}</option>)}
      </select>
    </div>}
    {visible.length ? <div className="signal-list">{visible.map((server) => <details key={server.id} className="signal-server">
      <summary><span className="signal-server-icon">{server.flag || <Server aria-hidden="true" />}</span>
        <span className="signal-server-name"><strong>{server.name}</strong><span>{server.place || server.host}</span></span>
        <span className="signal-count">{server.routes.length} {server.routes.length === 1 ? "route" : "routes"}</span><ChevronDown className="signal-chevron" aria-hidden="true" /></summary>
      <div className="signal-route-list">{server.routes.map((route, index) => {
        const key = server.id + "-" + index + "-" + route.label;
        const link = showRaw ? route.link || route.text || "" : "";
        return <div className="signal-route" key={key}>
          <div><strong>{route.label || networkNames[route.network] || route.network}</strong>
            <div className="signal-tags"><span>{networkNames[route.network] || route.network}</span>
              {route.security && <span>{route.security === "none" ? "Plain" : route.security.toUpperCase()}</span>}
              {route.port > 0 && <span>Port {route.port}</span>}{route.cdn && <span>{route.cdn}</span>}</div></div>
          {link && <div className="signal-actions"><CopyButton clipboard={clipboard} name={key} value={link} label="Copy config" /><QrButton value={link} /></div>}
        </div>;
      })}</div>
    </details>)}</div> : <Empty>{groups.length ? "No routes match your search." : "No servers are assigned to this subscription yet."}</Empty>}
    {groups.length > 0 && !showRaw && <p className="signal-help">Use the subscription link to import these routes together.</p>}
  </section>;
}

function downloadConfig(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ZivpnSetup({ data, name, groups, clipboard }: {
  data: Subscription; name: string; groups: ReturnType<typeof groupServers>; clipboard: ClipboardActions;
}) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const hosts = groups.map((server) => ({
    id: server.id, name: server.name, flag: server.flag,
    host: server.routes.find((route) => route.network === "zivpn")?.host || server.host,
  }));
  const single = hosts.length === 1 ? hosts[0] : undefined;
  const password = data.password || "";
  return <section id="connect" className="signal-card signal-zivpn" aria-labelledby="connect-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><ShieldCheck /></div>
      <div><h2 id="connect-title">{name} setup</h2><p>Enter the server address and password in the ZiVPN app.</p></div></div>
    {!hosts.length ? <Empty>No servers are assigned to this subscription yet.</Empty> : <>
      <div className="signal-credentials" data-count={single ? 2 : 1}>
        {single && <div>
          <span>Server address</span>
          <strong className="signal-mono-value">{single.host}</strong>
          <div className="signal-actions">
            <CopyButton clipboard={clipboard} name="zivpn-host" value={single.host} label="Copy host" />
            {password && <CopyButton clipboard={clipboard} name="zivpn-app" value={`zivpn://${single.host}@${password}`} label="Copy app link" />}
          </div>
        </div>}
        <div>
          <span>Password</span>
          <strong>{password ? (passwordVisible ? password : "••••••••") : "Unavailable"}</strong>
          <div className="signal-actions">{password && <>
            <button className="signal-button" type="button" aria-pressed={passwordVisible} onClick={() => setPasswordVisible((visible) => !visible)}>{passwordVisible ? "Hide" : "Reveal"}</button>
            <CopyButton clipboard={clipboard} name="zivpn-password" value={password} label="Copy password" />
          </>}</div>
        </div>
      </div>
      {!single && <div className="signal-list signal-zivpn-servers">{hosts.map((server) => <div className="signal-endpoint" key={server.id}>
        <div className="signal-row">
          <div><h3>{server.flag} {server.name}</h3><p className="signal-mono">{server.host}</p></div>
          <div className="signal-actions">
            <CopyButton clipboard={clipboard} name={server.id + "-host"} value={server.host} label="Copy host" />
            {password && <CopyButton clipboard={clipboard} name={server.id + "-app"} value={`zivpn://${server.host}@${password}`} label="Copy app link" />}
          </div>
        </div>
      </div>)}</div>}
      <p className="signal-help">Open the ZiVPN app, add the server address, and use this password. Or copy an app link into the app’s import field.</p>
    </>}
  </section>;
}

function DirectConnections({ data, name, groups, clipboard }: {
  data: Subscription; name: string; groups: ReturnType<typeof groupServers>; clipboard: ClipboardActions;
}) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const manual = data.protocol === "ssh";
  const tunnel = data.protocol === "wireguard" || data.protocol === "amneziawg";
  const awg = data.protocol === "amneziawg";
  const login = data.sshUsername || data.username;
  const entries = data.wireguard ?? [];
  const proxies = data.mtproto ?? [];
  return <section id="connect" className="signal-card signal-direct" aria-labelledby="connect-title">
    <div className="signal-row signal-panel-heading"><div className="signal-section-icon"><Link2 /></div>
      <div><h2 id="connect-title">{name} setup</h2><p>{manual ? "Enter these details in your SSH or tunnel app." : tunnel ? "Import a configuration in your VPN app." : "Add a proxy directly in Telegram."}</p></div></div>
    {manual ? <>
      <div className="signal-credentials">
        <div><span>Username</span><strong>{login}</strong><CopyButton clipboard={clipboard} name="login" value={login} label="Copy username" /></div>
        <div><span>Password</span><strong>{data.password ? (passwordVisible ? data.password : "••••••••") : "Unavailable"}</strong>
          <div className="signal-actions">{data.password && <>
            <button className="signal-button" type="button" aria-pressed={passwordVisible} onClick={() => setPasswordVisible((visible) => !visible)}>{passwordVisible ? "Hide" : "Reveal"}</button>
            <CopyButton clipboard={clipboard} name="password" value={data.password} label="Copy password" />
          </>}</div></div>
      </div>
      {groups.length ? <div className="signal-list">{groups.map((server) => <div className="signal-endpoint" key={server.id}>
        <div className="signal-row"><div><h3>{server.flag} {server.name}</h3><p className="signal-mono">{server.host}</p></div>
          <div className="signal-actions"><CopyButton clipboard={clipboard} name={server.id + "-host"} value={server.host} label="Copy host" /></div></div>
        <div className="signal-tags">{[...new Set(server.routes.filter((route) => route.port > 0).map((route) => {
          const transport = route.network === "ws" ? "WebSocket" + (route.security === "tls" ? " + TLS" : "") + " " + (route.path || "/") : "TCP";
          return transport + " · " + route.port;
        }))].map((value) => <span key={value}>{value}</span>)}</div>
      </div>)}</div> : <Empty>No servers are assigned to this subscription yet.</Empty>}
    </> : tunnel ? <>
      {entries.length ? <div className="signal-list">{entries.map((entry, index) => <div className="signal-endpoint" key={entry.nodeId + index}>
        <h3>{entry.flag} {entry.node || entry.countryName || entry.endpoint}</h3>
        <dl className="signal-endpoint-facts"><Field label="Endpoint">{entry.endpoint}</Field><Field label="Tunnel IP">{entry.address}</Field>
          <Field label="DNS">{entry.dns?.join(", ") || "Automatic"}</Field><Field label="MTU">{entry.mtu}</Field></dl>
        <div className="signal-actions">
          <button type="button" className="signal-button" data-primary="true" disabled={!entry.conf}
            onClick={() => downloadConfig(entry.filename, entry.conf)}><ArrowDownToLine />Download config</button>
          <CopyButton clipboard={clipboard} name={"tunnel-" + index} value={entry.conf} label="Copy config" />
          {awg && entry.vpnLink && <CopyButton clipboard={clipboard} name={"access-" + index} value={entry.vpnLink} label="Copy AmneziaVPN key" />}
          <QrButton value={entry.conf} />
        </div>
      </div>)}</div> : <Empty>No configurations are available yet.</Empty>}
      <a className="signal-text-link" href={awg ? "https://amnezia.org/downloads" : "https://www.wireguard.com/install/"} target="_blank" rel="noreferrer">
        Get the app <ArrowUpRight />
      </a>
    </> : proxies.length ? <div className="signal-list">{proxies.map((entry, index) => <div className="signal-endpoint" key={entry.nodeId + index}>
      <div className="signal-row"><div><h3>{entry.flag} {entry.node || entry.countryName || entry.host}</h3><p className="signal-mono">{entry.host}:{entry.port}</p></div>
        <span className="signal-count">{entry.running ? "Online" : "Starting"}</span></div>
      {entry.links.map((link) => <div key={link.mode} className="signal-actions">
        <a className="signal-button" data-primary="true" href={link.tg}>Connect in Telegram{entry.links.length > 1 ? " · " + link.label : ""}<ArrowUpRight /></a>
        <CopyButton clipboard={clipboard} name={"proxy-" + index + link.mode} value={link.https} label="Copy link" />
        <CopyButton clipboard={clipboard} name={"secret-" + index + link.mode} value={link.secret} label="Copy secret" />
      </div>)}
    </div>)}</div> : <Empty>No Telegram proxies are available yet.</Empty>}
  </section>;
}

function SubscriptionPage() {
  const { token } = Route.useParams();
  const { view } = Route.useSearch();
  const usageOnly = view === "webview";
  const clipboard = useClipboard();
  const path = "/sub/" + encodeURIComponent(token);
  const load = async (signal: AbortSignal, stats = false) => {
    const response = await fetch(path + "/data" + (stats ? "?stats=1" : ""), { headers: { accept: "application/json" }, signal });
    if (!response.ok) throw new Error(response.status === 404 ? "This subscription link has expired or been replaced." : "The subscription could not be loaded. Please try again.");
    return response.json();
  };
  const subscription = useQuery<Subscription>({
    queryKey: ["sub-data", token], enabled: !usageOnly, retry: 1, refetchInterval: 120_000,
    queryFn: ({ signal }) => load(signal),
  });
  const stats = useQuery<Stats>({
    queryKey: ["sub-stats", token], enabled: usageOnly || Boolean(subscription.data && subscription.data.protocol !== "zivpn"), retry: false,
    refetchInterval: (query) => Math.min(8000 * 2 ** Math.min(query.state.fetchFailureCount, 4), 120_000),
    queryFn: ({ signal }) => load(signal, true),
  });
  const current = usageOnly ? stats : subscription;
  const d = usageOnly ? undefined : subscription.data;
  const s = stats.data ?? d;
  const groups = useMemo(() => groupServers(d?.profiles ?? []), [d?.profiles]);

  if (!current.data) return <PageFrame usageOnly={usageOnly} busy={current.isPending}>
    <div className="signal-card signal-state">
      <div className="signal-section-icon">{current.isPending ? <Radio /> : <Link2 />}</div>
      {current.isPending ? <><h1>{usageOnly ? "Loading usage" : "Loading subscription"}</h1><div className="signal-loading" /></> :
        <><h1>{usageOnly ? "Usage unavailable" : "Subscription unavailable"}</h1><p>{current.error?.message}</p>
          <button type="button" className="signal-button" onClick={() => void current.refetch()}><RefreshCw />Try again</button></>}
    </div>
  </PageFrame>;

  if (!d || usageOnly) return <PageFrame usageOnly>
    {s && <div className="signal-usage-only"><UsageSnapshot stats={s} /><TrafficChart stats={s} /></div>}
  </PageFrame>;

  const live = s ?? d;
  const zivpn = d.protocol === "zivpn";
  const proxy = d.protocol === "mtproto";
  const tunnel = d.protocol === "wireguard" || d.protocol === "amneziawg";
  const manual = d.protocol === "ssh" || zivpn;
  const xray = !proxy && !tunnel && !manual;
  const count = tunnel ? d.wireguard?.length ?? 0 : proxy ? d.mtproto?.length ?? 0 : groups.length;
  const name = protocolNames[d.protocol] || d.protocol;
  const url = d.subUrl || (typeof window === "undefined" ? "" : window.location.origin + path);
  const renewContact = d.contacts?.find((c) => /renew|top.?up|support|ticket|billing|wallet|telegram/i.test(`${c.label} ${c.kind}`)) ?? d.contacts?.[0];
  const contactUrl = renewContact?.url;

  return <PageFrame data={d}>
    <Overview data={d} stats={live} name={name} servers={count} contactUrl={contactUrl} />
    <StatusHints data={d} stats={live} contactUrl={contactUrl} />
    <div className="signal-workspace" data-full={zivpn}>
      {zivpn ? <ZivpnSetup data={d} name={name} groups={groups} clipboard={clipboard} />
        : xray ? <ImportCard url={url} hours={d.updateHours} clipboard={clipboard} />
          : <DirectConnections data={d} name={name} groups={groups} clipboard={clipboard} />}
      {!zivpn && <TrafficChart stats={live} />}
    </div>
    {xray && <ServerBrowser groups={groups} showRaw={d.showRaw} clipboard={clipboard} />}
    <div className="signal-footer">
      <dl className="signal-facts">
        {d.createdAt && displayDate(d.createdAt) && <Field label="Member since">{displayDate(d.createdAt)}</Field>}
        {!zivpn && <>
          <Field label="Devices">{live.onlineIps || 0}{live.ipLimit > 0 ? " / " + live.ipLimit : ""} connected</Field>
          <Field label="Speed limit">{live.speedDownBps || live.speedUpBps ? formatSize(live.speedDownBps ?? 0, true) + " down / " + formatSize(live.speedUpBps ?? 0, true) + " up" : "Unlimited"}</Field>
        </>}
      </dl>
      {d.contacts?.length > 0 && <nav className="signal-contacts" aria-label="Support">{d.contacts.map((contact) => (
        <a key={contact.kind + contact.url} className="signal-text-link" target="_blank" rel="noreferrer" href={contact.url}>
          <MessageCircle />{contact.label}<ArrowRight />
        </a>
      ))}</nav>}
    </div>
    <div className="signal-screen-reader" role="status">{clipboard.feedback ? clipboard.feedback.ok ? "Copied to clipboard." : "Clipboard access failed. Check your browser permissions." : ""}</div>
  </PageFrame>;
}
