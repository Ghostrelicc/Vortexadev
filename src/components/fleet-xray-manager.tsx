import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  AlertCircle, CheckCircle2, Download, Loader2, Package, RefreshCw, RotateCcw,
  Server,
} from "lucide-react";
import { api } from "@/lib/api";
import {
  fetchNodeXrayVersion, installNodeXrayVersion, type NodeRow,
} from "@/lib/nodes-store";
import { peekFeed, subscribeFeed, type XrayUpdateInfo } from "@/lib/node-feed";
import { liveStatusOf } from "@/lib/fleet-math";
import {
  normalizeXrayVersion, sortXrayVersions, xrayVersionState,
} from "@/lib/xray-version";

const FALLBACK_RELEASES = ["26.3.27", "25.12.31", "25.9.11", "25.6.8", "25.3.6", "24.12.31", "1.8.24"];

type RowState = { state: "working" | "ok" | "error"; detail?: string };

function usableVersion(raw: unknown): string {
  const v = normalizeXrayVersion(raw);
  return /^\d/.test(v) ? v : "";
}

function controllable(row: NodeRow): boolean {
  if (row.isMaster) return true;
  return !!row.agentPort && !!(row.panelDomain || row.vpnDomain || row.ip);
}

async function runLimited<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

/**
 * Fleet-wide Xray-core update manager.
 *
 * Every node (including the panel master) gets its own row with a checkbox:
 * pick a release, tick the nodes to include ("on/off" per node), and apply.
 * Each install is validated on the node and rolled back automatically when the
 * new build fails. The last successful swap keeps a Rollback button for the
 * rest of the session. Versions come from the background watcher feed and can
 * be refreshed live per node.
 */
export function FleetXrayManager({ rows }: { rows: NodeRow[] }) {
  const [releases, setReleases] = useState<string[]>([]);
  const [masterVersion, setMasterVersion] = useState("");
  const [nodeVersions, setNodeVersions] = useState<Record<string, string>>({});
  const [target, setTarget] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({});
  const [rollbackTo, setRollbackTo] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const adoptFeed = useCallback((info: XrayUpdateInfo | undefined) => {
    if (!info) return;
    const vers: Record<string, string> = {};
    for (const [id, raw] of Object.entries(info.nodes || {})) {
      const v = usableVersion(raw);
      if (v) vers[id] = v;
    }
    if (Object.keys(vers).length) {
      setNodeVersions((prev) => ({ ...prev, ...vers }));
    }
    const avail = sortXrayVersions(Array.isArray(info.available) ? info.available : []);
    if (avail.length) {
      setReleases((prev) => (prev.length ? prev : avail));
      setTarget((prev) => prev || avail[0]);
    }
  }, []);

  useEffect(() => {
    const initial = peekFeed()?.xrayUpdate as XrayUpdateInfo | undefined;
    adoptFeed(initial);
    return subscribeFeed((snap) => {
      adoptFeed(snap.xrayUpdate as XrayUpdateInfo | undefined);
    });
  }, [adoptFeed]);

  const refreshMaster = useCallback(async (notify = false) => {
    try {
      const res = (await api.xray.versions(notify)) as {
        current?: string;
        available?: unknown[];
      } | null;
      const cur = usableVersion(res?.current);
      if (cur) setMasterVersion(cur);
      const avail = Array.isArray(res?.available) ? sortXrayVersions(res.available) : [];
      if (avail.length) {
        setReleases(avail);
        setTarget((prev) => prev || avail[0]);
      }
    } catch (e) {
      if (notify) toast.error((e as Error).message || "failed to read Xray releases");
    }
  }, []);

  useEffect(() => {
    void refreshMaster(false);
  }, [refreshMaster]);

  const refreshAll = useCallback(
    async (notify = true) => {
      setLoading(true);
      try {
        await refreshMaster(notify);
        const remotes = rows.filter((r) => !r.isMaster && controllable(r));
        const fetched: Record<string, string> = {};
        await runLimited(remotes, 6, async (row) => {
          const res = await fetchNodeXrayVersion(row, false);
          const v = usableVersion(res.version);
          if (res.ok && v) fetched[row.id] = v;
        });
        if (Object.keys(fetched).length) {
          setNodeVersions((prev) => ({ ...prev, ...fetched }));
        }
        if (notify) {
          const failed = remotes.filter((r) => !fetched[r.id]).length;
          toast.success(
            failed
              ? `Refreshed; ${failed} node(s) did not report a version`
              : "Xray versions refreshed",
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [refreshMaster, rows],
  );

  const autoLoaded = useRef(false);
  useEffect(() => {
    if (autoLoaded.current || !rows.length) return;
    autoLoaded.current = true;
    void refreshAll(false);
  }, [refreshAll, rows.length]);

  const ordered = useMemo(() => {
    return [...rows].sort((a, b) => {
      if (!!a.isMaster !== !!b.isMaster) return a.isMaster ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  }, [rows]);

  const currentOf = useCallback(
    (row: NodeRow) => (row.isMaster ? masterVersion : nodeVersions[row.id] || ""),
    [masterVersion, nodeVersions],
  );

  const latest = releases[0] || "";
  const targetVer = normalizeXrayVersion(target);

  const outdatedIds = useMemo(
    () =>
      ordered
        .filter((r) => controllable(r) && !r.isMaster && r.status !== "disabled")
        .filter((r) => xrayVersionState(currentOf(r), latest) === "outdated")
        .concat(
          ordered.filter(
            (r) => r.isMaster && xrayVersionState(currentOf(r), latest) === "outdated",
          ),
        )
        .map((r) => r.id),
    [currentOf, latest, ordered],
  );

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectIds = (ids: string[]) => setSelected(new Set(ids));

  const applyOne = useCallback(
    async (row: NodeRow, version: string, opts?: { rollback?: boolean }): Promise<boolean> => {
      const want = normalizeXrayVersion(version);
      if (!want) return false;
      setRowStates((prev) => ({ ...prev, [row.id]: { state: "working" } }));
      try {
        if (row.isMaster) {
          const res = (await api.xray.upgrade(want)) as {
            before?: string;
            after?: string;
            version?: string;
          } | null;
          const after = usableVersion(res?.after ?? res?.version) || want;
          setMasterVersion(after);
          const before = usableVersion(res?.before);
          if (opts?.rollback) {
            setRollbackTo((prev) => {
              const next = { ...prev };
              delete next[row.id];
              return next;
            });
          } else if (before) {
            setRollbackTo((prev) => ({ ...prev, [row.id]: before }));
          }
          setRowStates((prev) => ({
            ...prev,
            [row.id]: { state: "ok", detail: `v${after}` },
          }));
          return true;
        }
        const res = await installNodeXrayVersion(row, want);
        if (res.ok) {
          const after = usableVersion(res.after) || want;
          setNodeVersions((prev) => ({ ...prev, [row.id]: after }));
          const before = usableVersion(res.before);
          if (opts?.rollback) {
            setRollbackTo((prev) => {
              const next = { ...prev };
              delete next[row.id];
              return next;
            });
          } else if (before) {
            setRollbackTo((prev) => ({ ...prev, [row.id]: before }));
          }
          setRowStates((prev) => ({
            ...prev,
            [row.id]: { state: "ok", detail: `v${after}` },
          }));
          return true;
        }
        const after = usableVersion(res.after);
        if (after) setNodeVersions((prev) => ({ ...prev, [row.id]: after }));
        setRowStates((prev) => ({
          ...prev,
          [row.id]: { state: "error", detail: res.detail || "failed" },
        }));
        return false;
      } catch (e) {
        setRowStates((prev) => ({
          ...prev,
          [row.id]: { state: "error", detail: (e as Error).message || "failed" },
        }));
        return false;
      }
    },
    [],
  );

  const applySelected = async () => {
    if (!targetVer) {
      toast.error("Pick a target Xray version first");
      return;
    }
    const ids = ordered
      .filter((r) => selected.has(r.id) && controllable(r))
      .map((r) => r.id);
    if (!ids.length) {
      toast.error("Tick at least one node to include");
      return;
    }
    setBusy(true);
    setRowStates((prev) => {
      const next = { ...prev };
      for (const id of ids) delete next[id];
      return next;
    });
    let okCount = 0;
    let failCount = 0;
    await runLimited(ids, 4, async (id) => {
      const row = ordered.find((r) => r.id === id);
      if (!row) return;
      const ok = await applyOne(row, targetVer);
      if (ok) okCount++;
      else failCount++;
    });
    setBusy(false);
    if (failCount) {
      toast.error(`Xray ${targetVer}: ${okCount} updated, ${failCount} failed`);
    } else {
      toast.success(`Xray ${targetVer} applied to ${okCount} node(s)`);
    }
  };

  const releaseOptions = sortXrayVersions([
    ...(releases.length ? releases : FALLBACK_RELEASES),
    ...ordered.map((r) => currentOf(r)).filter(Boolean),
    ...Object.values(rollbackTo),
  ]);

  const selectableIds = ordered.filter(controllable).map((r) => r.id);

  return (
    <SectionCard
      icon={Package}
      title="Xray core updates"
      meta={
        <div className="flex flex-wrap items-center gap-2">
          {latest && (
            <Badge variant="neutral" className="mono text-[11px]">
              latest v{latest}
            </Badge>
          )}
          <Button size="sm" variant="outline" disabled={loading || busy} onClick={() => void refreshAll()}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh versions
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[200px] flex-1">
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger className="mono text-xs">
              <SelectValue placeholder="Select target release" />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {releaseOptions.map((v) => (
                <SelectItem key={v} value={v} className="mono text-xs">
                  v{v}
                  {v === latest ? " · latest" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || loading || !outdatedIds.length}
          onClick={() => selectIds(outdatedIds)}
          title="Tick every node behind the latest release"
        >
          Select outdated ({outdatedIds.length})
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || loading}
          onClick={() => selectIds(selectableIds)}
        >
          Select all
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || !selected.size} onClick={() => selectIds([])}>
          Clear
        </Button>
        <Button
          size="sm"
          disabled={busy || loading || !targetVer || !selected.size}
          onClick={() => void applySelected()}
        >
          {busy
            ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            : <Download className="mr-1.5 h-3.5 w-3.5" />}
          {busy ? "Applying…" : `Apply v${targetVer || "?"} to ${selected.size}`}
        </Button>
      </div>

      {busy && (
        <p className="text-[11px] text-muted-foreground">
          Installing on selected nodes (up to 4 at a time). A failed build rolls back automatically on
          that node.
        </p>
      )}

      <div className="divide-y divide-border/60 rounded-lg border border-border/60">
        <div className="hidden grid-cols-[28px_minmax(0,1fr)_120px_110px_110px] items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sm:grid">
          <span />
          <span>Node</span>
          <span>Running</span>
          <span>Status</span>
          <span className="text-right">Action</span>
        </div>
        {ordered.map((row) => {
          const cur = currentOf(row);
          const state = xrayVersionState(cur, latest || cur);
          const live: string = liveStatusOf(row);
          const can = controllable(row);
          const rs = rowStates[row.id];
          const rollback = rollbackTo[row.id];
          const isSelected = selected.has(row.id);
          const working = rs?.state === "working" || busy;
          const stateBadge =
            state === "up-to-date" ? (
              <Badge variant="success" size="xs">up to date</Badge>
            ) : state === "outdated" ? (
              <Badge variant="warning" size="xs">update available</Badge>
            ) : state === "ahead" ? (
              <Badge variant="info" size="xs">ahead</Badge>
            ) : (
              <Badge variant="neutral" size="xs">unknown</Badge>
            );
          return (
            <div
              key={row.id}
              className="grid grid-cols-[28px_minmax(0,1fr)] items-start gap-2 px-3 py-2.5 sm:grid-cols-[28px_minmax(0,1fr)_120px_110px_110px] sm:items-center"
            >
              <div className="pt-0.5 sm:pt-0">
                <Checkbox
                  checked={isSelected}
                  disabled={!can || busy}
                  onCheckedChange={(v) => toggle(row.id, v === true)}
                  aria-label={`Include ${row.id} in Xray update`}
                />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Server className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="mono truncate text-xs font-semibold text-foreground">{row.id}</span>
                  {row.isMaster && <Badge variant="outline" size="xs">panel master</Badge>}
                  {row.status === "disabled" && <Badge variant="neutral" size="xs">disabled</Badge>}
                  {!row.isMaster && live === "offline" && (
                    <Badge variant="destructive" size="xs">offline</Badge>
                  )}
                  {!row.isMaster && live === "maintenance" && (
                    <Badge variant="warning" size="xs">maintenance</Badge>
                  )}
                </div>
                {(rs?.detail || !can) && (
                  <p
                    className={`mt-1 break-words text-[11px] ${
                      rs?.state === "error" ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    {!can ? "missing host / agent port" : rs?.detail}
                  </p>
                )}
              </div>
              <div className="col-start-2 flex items-center gap-1 sm:col-start-auto">
                <span className="mono text-xs tabular-nums text-foreground">
                  {cur ? `v${cur}` : "—"}
                </span>
                {rs?.state === "ok" && <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
                {rs?.state === "error" && <AlertCircle className="h-3.5 w-3.5 text-destructive" />}
              </div>
              <div className="col-start-2 sm:col-start-auto">{stateBadge}</div>
              <div className="col-start-2 flex items-center justify-end gap-1 sm:col-start-auto">
                {rollback && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={working}
                    onClick={() => void applyOne(row, rollback, { rollback: true })}
                    title={`Roll back to v${rollback}`}
                  >
                    <RotateCcw className="mr-1 h-3 w-3" />
                    {rollback}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!can || working || !targetVer}
                  onClick={() => void applyOne(row, targetVer)}
                  title={targetVer ? `Install v${targetVer} on ${row.id}` : "Pick a release first"}
                >
                  {rs?.state === "working" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    "Update"
                  )}
                </Button>
              </div>
            </div>
          );
        })}
        {!ordered.length && (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">No nodes registered yet.</p>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Per-node versions stay independent: upgrading a single node tests a release before rolling it
        out. Node installs validate the config and restart, restoring the previous binary if the new
        build fails.
      </p>
    </SectionCard>
  );
}
