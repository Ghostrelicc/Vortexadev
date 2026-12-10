import { useState } from "react";
import { Eye, EyeOff, Radio, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { getZivpnObfs, setZivpnObfs, rotateZivpnObfs } from "@/lib/zivpn-obfs-store";

/** ZiVPN OBFS password shared by every ZiVPN server (Protocols → ZiVPN). */
export function ZivpnObfsCard() {
  const [pwd, setPwd] = useState<string>(() => (typeof window === "undefined" ? "" : getZivpnObfs()));
  const [show, setShow] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);

  const push = async () => {
    setBusy(true);
    const { pushZivpnObfsToAllNodes } = await import("@/lib/nodes-store");
    const r = await pushZivpnObfsToAllNodes();
    setBusy(false);
    setReport(r.details);
    if (r.failed === 0) toast.success(`OBFS applied on ${r.ok} ZIVPN node(s)`);
    else toast.error(`${r.ok} applied · ${r.failed} failed`);
  };

  const rotate = async () => {
    const v = rotateZivpnObfs();
    setPwd(v);
    setDirty(false);
    await push();
  };
  const save = async () => {
    setZivpnObfs(pwd);
    setDirty(false);
    await push();
  };

  return (
    <Card className="p-6 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium"><Radio className="h-4 w-4" /> ZIVPN OBFS password</h3>
        </div>
        <Button size="sm" variant="outline" onClick={rotate} disabled={busy}>
          <RefreshCw className={`mr-1 h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Randomize
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <Input
          className="mono"
          type={show ? "text" : "password"}
          value={pwd}
          onChange={(e) => { setPwd(e.target.value); setDirty(true); }}
          placeholder="OBFS password"
        />
        <Button size="icon" variant="ghost" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide" : "Show"}>
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </Button>
        <Button size="sm" onClick={save} disabled={busy || !pwd.trim()}>
          {busy ? "Pushing…" : dirty ? "Save & push" : "Push to nodes"}
        </Button>
      </div>
      {report.length > 0 && (
        <pre className="mono max-h-32 overflow-auto rounded-md border bg-muted/30 p-2 text-xs leading-relaxed whitespace-pre-wrap">{report.join("\n")}</pre>
      )}
    </Card>
  );
}
