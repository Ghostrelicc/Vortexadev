import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ConfigSecurity, ConfigTransport } from "@/lib/node-configs";
import { transportSchema, type TransportObjects } from "@/lib/xray-transport-options";

type Direction = keyof TransportObjects;
type Field = { path: string[]; rule: unknown[] };
const directions: Record<Direction, string> = { shared: "Both ends", inbound: "Node listener", outbound: "Client export" };
const nested = new Set(["sockopt", "tlsSettings", "realitySettings", "h2Params", "xmux", "happyEyeballs", "limitFallbackUpload", "limitFallbackDownload"]);
const scalar = new Set(["bool", "int", "enum", "text", "path", "range", "token", "authority", "hostname", "boolint"]);
const structured = new Set(["list", "headers", "rawHeaders", "object", "json"]);
const labels: Record<string, string> = {
  sockopt: "Socket",
  tlsSettings: "TLS",
  realitySettings: "REALITY",
  h2Params: "HTTP/2",
  xmux: "Multiplexing",
  xver: "PROXY protocol version",
  scMaxBufferedPosts: "Maximum buffered uploads",
  scMinPostsIntervalMs: "Minimum upload interval (ms)",
  permit_without_stream: "Keepalive without active streams",
  tcpNoDelay: "TCP no-delay",
  tcpMptcp: "Multipath TCP",
  tcpFastOpen: "TCP Fast Open",
  acceptProxyProtocol: "Accept proxy protocol",
  happyEyeballs: "Happy Eyeballs",
  trustedXForwardedFor: "Trusted X-Forwarded-For proxies",
  customSockopt: "Custom socket options",
  domainStrategy: "Domain strategy",
  dialerProxy: "Dialer proxy",
  interface: "Network interface",
  mark: "SO_MARK",
  tproxy: "TPROXY mode",
  penetrate: "Penetrate",
  V6Only: "IPv6 only",
  tcpcongestion: "TCP congestion",
  tcpKeepAliveIdle: "Keepalive idle (s)",
  tcpKeepAliveInterval: "Keepalive interval (s)",
  tcpUserTimeout: "User timeout (ms)",
  tcpWindowClamp: "Window clamp",
  tcpMaxSeg: "TCP max segment",
  cipherSuites: "Cipher suites",
  masterKeyLog: "Master key log",
  disableSystemRoot: "Ignore system root CAs",
  curvePreferences: "Curve preferences",
  pinnedPeerCertSha256: "Pinned certificate SHA-256",
  echConfigList: "ECH config list",
  verifyPeerCertByName: "Verify peer cert by name",
  enableSessionResumption: "Session resumption",
  rejectUnknownSni: "Reject unknown SNI",
  minVersion: "Minimum TLS",
  maxVersion: "Maximum TLS",
  limitFallbackUpload: "Limit fallback upload",
  limitFallbackDownload: "Limit fallback download",
  afterBytes: "After bytes",
  bytesPerSec: "Bytes per second",
  burstBytesPerSec: "Burst bytes per second",
  alpn: "ALPN",
  useSystemCA: "Use system CA",
  addressPortStrategy: "Address/port strategy",
  finalmask: "FinalMask",
  externalProxy: "External proxy fronts",
  quicParams: "QUIC parameters",
  echSockopt: "ECH socket",
  echServerKeys: "ECH server keys",
  settings: "Client settings",
  system: "System",
  network: "Network",
  dest: "Destination",
  port: "Port",
  remark: "Remark",
  fingerprint: "Fingerprint",
  vlessRoute: "VLESS route",
  allowInsecure: "Allow insecure",
  forceTls: "Force TLS",
  udp: "UDP masks",
  tcp: "TCP masks",
  type: "Type",
  field: "Field",
  opt: "Option",
  level: "Level",
  value: "Value",
};
const labelFor = (key: string) => labels[key] ?? key.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (head) => head.toUpperCase());
type Settings = Record<string, unknown>;
function setField(settings: Settings, [head, ...rest]: string[], value: unknown): Settings {
  const next = { ...settings };
  if (rest.length) {
    const branch = setField((settings[head] as Settings | undefined) ?? {}, rest, value);
    if (Object.keys(branch).length) next[head] = branch;
    else delete next[head];
  } else if (value === undefined) delete next[head];
  else next[head] = value;
  return next;
}

function JsonControl({ value, onCommit }: { value: unknown; onCommit: (next: unknown) => void }) {
  const [draft, setDraft] = useState(() => (value === undefined ? "" : JSON.stringify(value)));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(value === undefined ? "" : JSON.stringify(value));
    setInvalid(false);
  }, [JSON.stringify(value)]);
  const commit = (text: string) => {
    setDraft(text);
    if (!text.trim()) {
      setInvalid(false);
      onCommit(undefined);
      return;
    }
    try {
      onCommit(JSON.parse(text));
      setInvalid(false);
    } catch {
      setInvalid(true);
    }
  };
  return <Textarea rows={2} spellCheck={false} className={`min-h-16 bg-background font-mono text-xs ${invalid ? "border-destructive" : ""}`}
    value={draft} placeholder="Default" onChange={(event) => commit(event.target.value)} />;
}

function ScalarControl({ kind, rule, value, onChange }: {
  kind: string;
  rule: unknown[];
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const [, min, max] = rule;
  const choices = kind === "bool" ? [true, false] : rule.slice(1);
  if (kind === "bool" || kind === "enum") {
    return <select className="h-9 w-full rounded-md border bg-background px-2 text-sm"
      value={value === undefined ? "" : String(value)}
      onChange={(event) => onChange(choices.find((item) => String(item) === event.target.value))}>
      <option value="">Default</option>
      {choices.map((item) => <option key={String(item)} value={String(item)}>{item === true ? "On" : item === false ? "Off" : String(item)}</option>)}
    </select>;
  }
  if (kind === "boolint") {
    return <Input className="bg-background font-mono" type="text" placeholder="Default / on / off / seconds"
      value={value === undefined ? "" : String(value)}
      onChange={(event) => {
        const text = event.target.value.trim();
        if (!text) onChange(undefined);
        else if (["true", "on"].includes(text.toLowerCase())) onChange(true);
        else if (["false", "off"].includes(text.toLowerCase())) onChange(false);
        else if (/^\d+$/.test(text)) onChange(Number(text));
        else onChange(text);
      }} />;
  }
  return <Input className="bg-background font-mono" type={kind === "int" ? "number" : "text"}
    min={kind === "int" ? Number(min) : undefined} max={kind === "int" ? Number(max) : undefined}
    value={value === undefined ? "" : String(value)} placeholder="Default"
    onChange={(event) => onChange(!event.target.value ? undefined :
      kind === "int" ? event.target.valueAsNumber : event.target.value)} />;
}

export function XraySettingControls({ transport, security, value, onChange, clientOnly = false, sharedFrontend = false }: {
  transport: ConfigTransport;
  security: ConfigSecurity;
  value: TransportObjects;
  onChange: (value: TransportObjects) => void;
  clientOnly?: boolean;
  sharedFrontend?: boolean;
}) {
  const schema = transportSchema[transport];
  const groups: Direction[] = clientOnly ? ["outbound"] : ["shared", "inbound", "outbound"];
  const fieldRecords = (direction: Direction, rules = schema[direction], group: string[] = []): Field[] => Object.entries(rules).flatMap(([key, rule]) => {
    if (key === "tlsSettings" && (security !== "tls" || (sharedFrontend && direction === "inbound"))) return [];
    if (key === "realitySettings" && security !== "reality") return [];
    const path = [...group, key];
    const kind = String(rule[0]);
    if (scalar.has(kind) || structured.has(kind) && !nested.has(key)) return [{ path, rule }];
    if (!nested.has(key)) return [];
    return fieldRecords(direction, rule[1] as Record<string, unknown[]>, path);
  });
  const change = (direction: Direction, field: Field, next: unknown) => {
    onChange({ ...value, [direction]: setField(value[direction] ?? {}, field.path, next) });
  };
  return <div className="space-y-2">
    {groups.map((direction) => {
      const fields = fieldRecords(direction);
      if (!fields.length) return null;
      return <section key={direction} className="rounded-lg border bg-background/50 p-3">
        <h4 className="text-sm font-medium">{directions[direction]}</h4>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {fields.map((field) => {
            const current = field.path.reduce<unknown>((part, key) => (part as Settings | undefined)?.[key], value[direction]);
            const kind = String(field.rule[0]);
            return <label className="min-w-0 space-y-1.5 text-xs font-medium" key={field.path.join(".")}>
              <span>{field.path.map(labelFor).join(" · ")}</span>
              {structured.has(kind)
                ? <JsonControl value={current} onCommit={(next) => change(direction, field, next)} />
                : <ScalarControl kind={kind} rule={field.rule} value={current} onChange={(next) => change(direction, field, next)} />}
            </label>;
          })}
        </div>
      </section>;
    })}
  </div>;
}
