import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  ListSkeleton,
  TableSkeleton,
  CardGridSkeleton,
  DetailSkeleton,
  MapSkeleton,
  ChartSkeleton,
} from "@/components/skeletons";

export { ListSkeleton, TableSkeleton, CardGridSkeleton, DetailSkeleton, MapSkeleton, ChartSkeleton };

type Variant = "default" | "list" | "table" | "card-grid" | "detail" | "map" | "chart";

type Props = {
  stats?: number;
  rows?: number;
  header?: boolean;
  className?: string;
  variant?: Variant;
};

export function PageSkeleton({ stats = 4, rows = 6, header = true, className, variant = "default" }: Props) {
  if (variant !== "default") {
    return (
      <div className={cn("space-y-6 animate-in fade-in-0 slide-in-from-bottom-1 duration-200", className)}>
        {header && (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2">
              <Skeleton className="h-7 w-48" />
              <Skeleton className="h-4 w-72" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-9 w-24 rounded-md" />
              <Skeleton className="h-9 w-32 rounded-md" />
            </div>
          </div>
        )}
        {variant === "list" && <ListSkeleton rows={rows} />}
        {variant === "table" && <TableSkeleton rows={rows} />}
        {variant === "card-grid" && <CardGridSkeleton />}
        {variant === "detail" && <DetailSkeleton />}
        {variant === "map" && <MapSkeleton />}
        {variant === "chart" && <ChartSkeleton />}
      </div>
    );
  }

  return (
    <div className={cn("space-y-8 animate-in fade-in-0 slide-in-from-bottom-1 duration-200", className)}>
      {header && (
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-4 w-72" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-24 rounded-md" />
            <Skeleton className="h-9 w-32 rounded-md" />
          </div>
        </div>
      )}

      {stats > 0 && (
        <div className={cn(
          "grid gap-4",
          stats <= 2 ? "md:grid-cols-2" : stats === 3 ? "md:grid-cols-3" : "md:grid-cols-2 xl:grid-cols-4",
        )}>
          {Array.from({ length: stats }).map((_, i) => (
            <Card key={i} className="p-6">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="mt-4 h-9 w-32" />
              <Skeleton className="mt-3 h-3.5 w-16" />
            </Card>
          ))}
        </div>
      )}

      {rows > 0 && (
        <Card className="overflow-hidden p-0">
          <div className="flex items-center gap-3 border-b border-border px-5 py-4 bg-muted/20">
            <Skeleton className="h-4 w-4 rounded" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ml-auto h-3.5 w-20" />
          </div>
          <div className="divide-y divide-border/40">
            {Array.from({ length: rows }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-5">
                <Skeleton className="h-10 w-10 rounded-lg" />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <Skeleton className="h-4 w-1/4" />
                  <Skeleton className="h-3.5 w-1/3" />
                </div>
                <Skeleton className="hidden h-4 w-24 md:block" />
                <Skeleton className="hidden h-4 w-16 md:block" />
                <Skeleton className="h-8 w-24 rounded-md" />
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
