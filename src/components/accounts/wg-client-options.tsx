import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/ui/number-field";
import type { WgClientOptions, WireguardSettings } from "@/lib/api";
import { WG_DEFAULTS, WG_MTU_MAX, WG_MTU_MIN } from "@/lib/wg-options";

function num(raw: string): number | undefined {
  if (!raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Connection settings for one WireGuard / AmneziaWG account (or the panel
 * defaults). A blank field inherits: account -> panel default -> server value.
 */
export function WgClientOptionsFields({
  kind,
  value,
  onChange,
  defaults,
  idPrefix = "wg",
  showJunk = kind === "awg",
}: {
  kind: "wg" | "awg";
  value: WgClientOptions;
  onChange: (v: WgClientOptions) => void;
  /** Values shown as placeholders (what a blank field turns into). */
  defaults?: Partial<WireguardSettings>;
  idPrefix?: string;
  showJunk?: boolean;
}) {
  const d = { ...WG_DEFAULTS, ...(defaults ?? {}) };
  const set = (patch: WgClientOptions) => onChange({ ...value, ...patch });
  const id = (k: string) => `${idPrefix}-${k}`;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={id("mtu")}>MTU</Label>
          <NumberField
            id={id("mtu")}
            min={WG_MTU_MIN}
            max={WG_MTU_MAX}
            placeholder={String(d.clientMtu ?? 1420)}
            value={value.clientMtu ?? ""}
            onChange={(e) => set({ clientMtu: num(e.target.value) })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("dns1")}>DNS 1</Label>
          <Input
            id={id("dns1")}
            className="mono"
            placeholder={d.dns1 || "1.1.1.1"}
            value={value.dns1 ?? ""}
            onChange={(e) => set({ dns1: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("dns2")}>DNS 2</Label>
          <Input
            id={id("dns2")}
            className="mono"
            placeholder={d.dns2 || "1.0.0.1"}
            value={value.dns2 ?? ""}
            onChange={(e) => set({ dns2: e.target.value })}
          />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={id("keepalive")}>Keepalive (seconds)</Label>
          <NumberField
            id={id("keepalive")}
            min={0}
            max={600}
            placeholder={String(d.keepalive ?? 25)}
            value={value.keepalive ?? ""}
            onChange={(e) => set({ keepalive: num(e.target.value) })}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={id("allowed")}>Allowed IPs</Label>
          <Input
            id={id("allowed")}
            className="mono"
            placeholder={d.allowedIps || "0.0.0.0/0, ::/0"}
            value={value.allowedIps ?? ""}
            onChange={(e) => set({ allowedIps: e.target.value })}
          />
        </div>
      </div>
      {showJunk && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={id("jc")}>Jc (junk packets)</Label>
            <NumberField
              id={id("jc")}
              min={1}
              max={128}
              placeholder={d.jc != null ? String(d.jc) : "server value"}
              value={value.jc ?? ""}
              onChange={(e) => set({ jc: num(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("jmin")}>Jmin</Label>
            <NumberField
              id={id("jmin")}
              min={0}
              max={1280}
              placeholder={d.jmin != null ? String(d.jmin) : "server value"}
              value={value.jmin ?? ""}
              onChange={(e) => set({ jmin: num(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("jmax")}>Jmax</Label>
            <NumberField
              id={id("jmax")}
              min={1}
              max={1280}
              placeholder={d.jmax != null ? String(d.jmax) : "server value"}
              value={value.jmax ?? ""}
              onChange={(e) => set({ jmax: num(e.target.value) })}
            />
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Leave a field empty to use the default shown in grey.</p>
    </div>
  );
}
