import { useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Github, Star, GitBranch, GitCommit, Calendar, Hash,
  ArrowUpCircle, ExternalLink, Copy, X, Activity, MessageCircle, ShieldAlert, Tag,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { CLI_NAME, OFFICIAL_REPO_URL, OFFICIAL_TELEGRAM_URL } from "@/lib/brand";
import { TelegramIcon } from "@/components/brand-links";
import { toast } from "sonner";

function fmt(n?: number) {
  if (n === undefined || n === null) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
function fmtDate(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).replace(",", "");
}

export function BuildInfoDialog() {
  const [open, setOpen] = useState(false);
  const [clickState, setClickState] = useState<"idle" | "checking" | "done">("idle");
  // A ref, not state: refetch() reuses the queryFn captured on the last
  // render, so a state flag set in the click handler would arrive too late.
  const forceCheck = useRef(false);
  const { data: b, refetch, isFetching } = useQuery({
    queryKey: ["build-info"],
    // A manual check bypasses the panel's release cache and re-fetches git
    // tags, so a release published seconds ago shows up immediately.
    queryFn: () => api.system.buildInfo(forceCheck.current),
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60_000,
  });

  const stars = b?.stars ?? 0;
  const updateAvailable = !!b?.updateAvailable;

  const copy = async (t: string, label: string) => {
    try { await navigator.clipboard.writeText(t); toast.success(`${label} copied`); }
    catch { toast.error("Copy failed"); }
  };

  const handleTriggerClick = async () => {
    setClickState("checking");
    forceCheck.current = true;
    try { await refetch(); } catch { /* ignore */ } finally { forceCheck.current = false; }
    setClickState("done");
    setTimeout(() => setClickState("idle"), 1200);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          onClick={handleTriggerClick}
          className={`group relative flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-all ${
            clickState === "done"
              ? "border-success/50 bg-success/10 text-success"
              : clickState === "checking"
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border/60 bg-card/60 hover:border-primary/50 hover:bg-primary/5"
          }`}
          aria-label="Build info"
          title={updateAvailable ? "Update available" : "Panel is up to date"}
        >
          {clickState === "checking" ? (
            <>
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              <span className="mono font-medium">Checking…</span>
            </>
          ) : clickState === "done" ? (
            <>
              <Star className="h-3.5 w-3.5" fill="currentColor" />
              <span className="mono font-medium">{updateAvailable ? "Update ready" : "Up to date"}</span>
            </>
          ) : (
            <>
              <Github className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary" />
              <span className="mono font-medium tabular-nums">{fmt(stars)}</span>
              <Star className="h-3 w-3 text-warning" fill="currentColor" />
              {updateAvailable && (
                <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-warning elev-2" />
              )}
            </>
          )}
        </button>
      </DialogTrigger>

      <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto border-border/60 bg-background/95 p-0 backdrop-blur-xl">
        {/* header */}
        <div className="flex items-center justify-between border-b border-border/60 bg-card px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15 text-primary">
              <Activity className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">Build Info</div>
              <div className="text-[10px] font-medium text-muted-foreground">ReignovaX VPN</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* unofficial-copy warning */}
          {b?.integrity && b.integrity.official === false && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
                <ShieldAlert className="h-4 w-4" /> Update source needs attention
              </div>
              <p className="mt-1 text-xs text-destructive/80">
                {b.integrity.notice}
              </p>
              {!!b.integrity.issues?.length && (
                <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] text-destructive/70">
                  {b.integrity.issues.map((i: string) => <li key={i}>{i}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* release banner */}
          <div className={`flex items-center gap-3 rounded-lg border p-3 ${
            updateAvailable
              ? "border-warning/40 bg-warning/10"
              : "border-primary/30 bg-primary/5"
          }`}>
            <div className={`flex h-9 w-9 items-center justify-center rounded-md ${
              updateAvailable ? "bg-warning/20 text-warning" : "bg-primary/15 text-primary"
            }`}>
              <ArrowUpCircle className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className={`text-sm font-semibold ${updateAvailable ? "text-warning" : "text-primary"}`}>
                {updateAvailable
                  ? `New commit ${b?.latestShort} available`
                  : b?.latestKnown === false ? "Update source unavailable" : "Up to date"}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {updateAvailable
                  ? `Installed ${b?.commitShort ?? "unknown"} · ${b?.behind ?? 0} commit(s) behind · ${fmtDate(b?.latestDate)}`
                  : b?.latestKnown === false
                    ? `No build was fetched from the ${b.branch} channel.`
                    : `Running the latest ${b?.branch ?? "stable"} build (${b?.commitShort ?? "unknown"}).`}
              </div>
            </div>
            {updateAvailable && b?.githubUrl && b?.latest && (
              <a
                href={`${b.githubUrl}/commit/${b.latest}`}
                target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-3 py-1.5 text-xs font-medium text-warning hover:bg-warning/20"
              >
                <ExternalLink className="h-3.5 w-3.5" /> View commit
              </a>
            )}
          </div>

          {/* version chips */}
          <div className="rounded-lg border border-border/60 bg-card/40 p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="mono gap-1.5 border-primary/40 bg-primary/10 text-primary">
                <Tag className="h-3 w-3" /> {b?.commitShort ?? b?.version ?? "—"}
              </Badge>
              <Badge variant="outline" className="mono gap-1.5 border-accent/40 bg-accent/10 text-accent-foreground">
                <GitBranch className="h-3 w-3" /> LATEST {b?.latestShort ?? "—"}
              </Badge>
              <div className="ml-auto flex items-center gap-1">
                <button
                  onClick={() => b && copy(`${b.commitShort ?? b.version} (latest ${b.latestShort})`, "Version")}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  aria-label="Copy version"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <InfoTile icon={Calendar} tint="violet" label="Build time" value={fmtDate(b?.buildTime)} />
              <InfoTile icon={Hash} tint="rose" label="Build" value={`#${b?.buildNumber ?? "—"}`} />
            </div>
          </div>

          {/* repo cards */}
          <div className="grid gap-3 sm:grid-cols-2">
            <RepoCard
              icon={Github} title="Official repository" tint="sky"
              value={b?.slug ?? "—"} onCopy={() => b?.slug && copy(b.slug, "Repository")}
              href={b?.githubUrl}
            />
            <RepoCard
              icon={Tag} title="Latest commit" tint="emerald"
              value={b?.latestShort ?? "—"} onCopy={() => b?.latestShort && copy(b.latestShort, "Commit")}
              href={b?.githubUrl && b?.latest ? `${b.githubUrl}/commit/${b.latest}` : undefined}
            />
          </div>


          {/* stars/forks */}
          <div className="grid grid-cols-3 gap-2 rounded-lg border border-border/60 bg-card/40 p-3">
            <StatChip icon={Star} label="Stars" value={fmt(b?.stars)} accent="text-warning" />
            <StatChip icon={GitBranch} label="Forks" value={fmt(b?.forks)} accent="text-primary" />
            <StatChip icon={MessageCircle} label="Issues" value={fmt(b?.openIssues)} accent="text-destructive" />
          </div>

          {/* CLI-only update note */}
          <div className="rounded-lg border border-dashed border-border/60 bg-muted/20 p-3 text-xs">
            <div className="mb-1 font-medium">Server update command</div>
            <div className="text-muted-foreground">
              <code className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-xs text-primary">
                {CLI_NAME} update
              </code>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              <a
                href={b?.githubUrl ?? OFFICIAL_REPO_URL} target="_blank" rel="noreferrer"
                className="flex flex-1 items-center justify-center gap-2 rounded-md border border-border/60 bg-card/60 px-3 py-2 text-sm font-medium transition hover:border-primary/50 hover:bg-primary/5"
              >
                <Github className="h-4 w-4" /> GitHub
              </a>
            )}
            <a
              href={OFFICIAL_TELEGRAM_URL} target="_blank" rel="noreferrer"
              className="flex flex-1 items-center justify-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium text-primary transition hover:bg-primary/20"
            >
              <TelegramIcon className="h-4 w-4" /> Telegram
            </a>
            <Button variant="outline" className="flex-1" onClick={async () => { forceCheck.current = true; try { await refetch(); } finally { forceCheck.current = false; } }} disabled={isFetching}>
              {isFetching ? "Refreshing…" : "Refresh"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function InfoTile({ icon: Icon, label, value, tint }: {
  icon: any; label: string; value: string; tint: "violet" | "rose";
}) {
  const c = tint === "violet" ? "text-primary" : "text-destructive";
  return (
    <div className="rounded-md border border-border/50 bg-background/40 p-3">
      <div className={`mb-1 flex items-center gap-1.5 text-[10px] font-medium ${c}`}>
        <Icon className="h-3 w-3" /> {label}
      </div>
      <div className="mono text-sm font-medium">{value}</div>
    </div>
  );
}

function RepoCard({ icon: Icon, title, value, tint, onCopy, href }: {
  icon: any; title: string; value: string; tint: "sky" | "emerald";
  onCopy?: () => void; href?: string;
}) {
  const c = tint === "sky" ? "text-primary" : "text-success";
  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className={`mb-1.5 flex items-center gap-1.5 text-xs font-medium ${c}`}>
        <Icon className="h-3.5 w-3.5" />
        <span>{title}</span>
        {href && (
          <a href={href} target="_blank" rel="noreferrer" className="ml-auto text-muted-foreground hover:text-foreground">
            <Github className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <div className="flex items-center gap-2">
        <div className="mono flex-1 truncate rounded border border-border/50 bg-background/50 px-2 py-1 text-xs">{value}</div>
        {onCopy && (
          <button onClick={onCopy} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground" aria-label="Copy">
            <Copy className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

function StatChip({ icon: Icon, label, value, accent }: {
  icon: any; label: string; value: string; accent: string;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/50 bg-background/40 px-3 py-2">
      <Icon className={`h-4 w-4 ${accent}`} fill={accent.includes("amber") ? "currentColor" : "none"} />
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
        <div className="mono text-sm font-semibold tabular-nums">{value}</div>
      </div>
    </div>
  );
}
