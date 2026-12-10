// Pure state machine behind the account transport picker. The STORED model is
// unchanged (transports[] + comma-separated xhttpMode); only the cards differ:
//   TCP card        → TLS = "tcp", REALITY = "reality-tcp" (either / both)
//   xHTTP modes     → independent multi-select, "auto" is NOT exclusive
//   Stream One card → TLS = mode "stream-one", REALITY = "reality-xhttp"
// REALITY is VLESS-only.

export const PICKER_MODES = ["auto", "packet-up", "stream-up", "stream-one"] as const;

export type PickerState = { transports: string[]; modes: string[] };

const uniq = (a: string[]) => [...new Set(a)];

export function parseModes(v: string | string[] | undefined | null): string[] {
  const list = Array.isArray(v) ? v : String(v ?? "").split(",");
  return uniq(
    list.map((m) => m.trim().toLowerCase()).filter((m) => (PICKER_MODES as readonly string[]).includes(m)),
  );
}

export function serializeModes(modes: string[]): string {
  return parseModes(modes).join(",");
}

/** xhttp exists exactly when at least one TLS xHTTP mode is picked; otherwise
 *  the node falls back to a default mode and emits a stray TLS profile. */
export function normalize(s: PickerState, protocol: string): PickerState {
  let tr = uniq(s.transports);
  const modes = parseModes(s.modes);
  if (protocol !== "vless") tr = tr.filter((t) => !t.startsWith("reality-"));
  if (modes.length && !tr.includes("xhttp")) tr = [...tr, "xhttp"];
  if (!modes.length) tr = tr.filter((t) => t !== "xhttp");
  return { transports: tr, modes };
}

const flip = (a: string[], v: string) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v]);

export function tcpOn(s: PickerState) {
  return s.transports.includes("tcp") || s.transports.includes("reality-tcp");
}

export function toggleTcpCard(s: PickerState, protocol: string): PickerState {
  const tr = tcpOn(s)
    ? s.transports.filter((t) => t !== "tcp" && t !== "reality-tcp")
    : [...s.transports, "tcp"];
  return normalize({ ...s, transports: tr }, protocol);
}

/** Turning off the last TCP security turns TCP off (falls out naturally). */
export function toggleTcpSecurity(s: PickerState, sec: "tls" | "reality", protocol: string): PickerState {
  return normalize({ ...s, transports: flip(s.transports, sec === "tls" ? "tcp" : "reality-tcp") }, protocol);
}

export function toggleXhttpCard(s: PickerState, protocol: string): PickerState {
  if (s.transports.includes("xhttp") || s.transports.includes("reality-xhttp")) {
    // Stream One (TLS or REALITY) lives inside the xHTTP card: off = all off.
    return normalize({ transports: s.transports.filter((t) => t !== "reality-xhttp"), modes: [] }, protocol);
  }
  return normalize({ transports: s.transports, modes: s.modes.length ? s.modes : ["auto"] }, protocol);
}

export function toggleMode(s: PickerState, mode: string, protocol: string): PickerState {
  return normalize({ ...s, modes: flip(parseModes(s.modes), mode) }, protocol);
}

export function streamOneOn(s: PickerState) {
  return s.modes.includes("stream-one") || s.transports.includes("reality-xhttp");
}

export function toggleStreamOneCard(s: PickerState, protocol: string): PickerState {
  if (streamOneOn(s)) {
    return normalize(
      {
        transports: s.transports.filter((t) => t !== "reality-xhttp"),
        modes: s.modes.filter((m) => m !== "stream-one"),
      },
      protocol,
    );
  }
  return toggleMode(s, "stream-one", protocol);
}

export function toggleStreamOneSecurity(
  s: PickerState,
  sec: "tls" | "reality",
  protocol: string,
): PickerState {
  if (sec === "tls") return toggleMode(s, "stream-one", protocol);
  return normalize({ ...s, transports: flip(s.transports, "reality-xhttp") }, protocol);
}

/** Vision flow only exists on raw TCP (TLS or REALITY). */
export function showFlow(s: PickerState, protocol: string) {
  return protocol === "vless" && tcpOn(s);
}

export function flowToSend(s: PickerState, protocol: string, flow: string): string {
  return showFlow(s, protocol) ? flow || "" : "";
}

/** One line per selected combination, showing only what that combo supports. */
export function supportSummary(s: PickerState, protocol: string): string[] {
  const out: string[] = [];
  const vless = protocol === "vless";
  const t = s.transports;
  if (t.includes("tcp")) out.push(`TCP · TLS · ${vless ? "Vision flow · " : ""}UDP over TCP · 443`);
  if (vless && t.includes("reality-tcp")) out.push("TCP · REALITY · Vision flow · UDP over TCP · 443");
  for (const n of ["ws", "httpupgrade", "grpc"]) {
    if (t.includes(n)) out.push(`${n === "ws" ? "WS" : n === "grpc" ? "gRPC" : "HTTPUpgrade"} · TLS or plain · no flow · 443/80`);
  }
  const tlsModes = s.modes.filter((m) => m !== "stream-one");
  if (tlsModes.length) out.push(`xHTTP (${tlsModes.join(", ")}) · TLS · no flow · 443`);
  if (s.modes.includes("stream-one")) out.push("Stream One · TLS · no flow · 443");
  if (vless && t.includes("reality-xhttp")) out.push("Stream One · REALITY · no flow · 443");
  return out;
}
