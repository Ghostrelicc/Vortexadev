import { Input } from "@/components/ui/input";
import type { ConfigSecurity, ConfigTransport } from "@/lib/node-configs";
import { transportSchema, type TransportObjects } from "@/lib/xray-transport-options";

type Direction = keyof TransportObjects;
type Field = { path: string[]; rule: unknown[] };
const directions: Record<Direction, string> = { shared: "Both ends", inbound: "Node listener", outbound: "Client export" };
const nested = new Set(["sockopt", "tlsSettings", "realitySettings", "h2Params", "xmux", "happyEyeballs"]);
const scalar = new Set(["bool", "int", "enum", "text", "path", "range", "token", "authority", "hostname"]);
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
  happyEyeballs: "Happy Eyeballs",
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
    if (scalar.has(String(rule[0]))) return [{ path, rule }];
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
      return <details key={direction} className="rounded-lg border bg-background/50 p-3">
        <summary className="cursor-pointer text-sm font-medium">{directions[direction]}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {fields.map((field) => {
            const current = field.path.reduce<unknown>((part, key) => (part as Settings | undefined)?.[key], value[direction]);
            const [kind, min, max] = field.rule;
            const choices = kind === "bool" ? [true, false] : field.rule.slice(1);
            return <label className="min-w-0 space-y-1.5 text-xs font-medium" key={field.path.join(".")}>
              <span>{field.path.map(labelFor).join(" · ")}</span>
              {kind === "bool" || kind === "enum" ? <select className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={current === undefined ? "" : String(current)}
                onChange={(event) => change(direction, field, choices.find((item) => String(item) === event.target.value))}>
                <option value="">Default</option>
                {choices.map((item) => <option key={String(item)} value={String(item)}>{item === true ? "On" : item === false ? "Off" : String(item)}</option>)}
              </select> : <Input className="font-mono" type={kind === "int" ? "number" : "text"}
                min={kind === "int" ? Number(min) : undefined} max={kind === "int" ? Number(max) : undefined}
                value={current === undefined ? "" : String(current)} placeholder="Default"
                onChange={(event) => change(direction, field, !event.target.value ? undefined :
                  kind === "int" ? event.target.valueAsNumber : event.target.value)} />}
            </label>;
          })}
        </div>
      </details>;
    })}
  </div>;
}
