import { GLOBAL_CONFIG_SCOPE } from "./node-configs";

export const BUILTIN_LISTENER_KEY = "nodeSlotOpts.v1";
export const builtinListenerFields = {
  ws: { heartbeatPeriod: { label: "WebSocket heartbeat (seconds)", min: 0, max: 600 } },
  xhttp: {
    scMaxBufferedPosts: { label: "Maximum buffered uploads", min: 0, max: 512 },
    serverMaxHeaderBytes: { label: "Maximum request header size (bytes)", min: 0, max: 1048576 },
  },
} as const;

export type BuiltinListenerTransport = keyof typeof builtinListenerFields;
type Listener = Record<string, number>;
type SlotRecords = Record<string, Record<string, { listener?: Listener }>>;
export const builtinListenerSlot = (protocol: string, transport: BuiltinListenerTransport) => `${protocol}|${transport}|listener`;

export function builtinListeners(raw: unknown, nodeId: string): Record<string, Listener> {
  const slots = raw as SlotRecords | undefined;
  const result: Record<string, Listener> = {};
  for (const protocol of ["vless", "vmess", "trojan"]) {
    for (const network of ["ws", "xhttp"] as const) {
      const key = builtinListenerSlot(protocol, network);
      const value = { ...slots?.[GLOBAL_CONFIG_SCOPE]?.[key]?.listener, ...slots?.[nodeId]?.[key]?.listener };
      const clean = Object.fromEntries(Object.entries(builtinListenerFields[network]).flatMap(([name, { min, max }]) =>
        Number.isInteger(value[name]) && value[name] >= min && value[name] <= max ? [[name, value[name]]] : []));
      if (Object.keys(clean).length) result[`${protocol}|${network}`] = clean;
    }
  }
  return result;
}
