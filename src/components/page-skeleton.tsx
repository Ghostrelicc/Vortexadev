import { cn } from "@/lib/utils";
import {
  ListSkeleton,
  TableSkeleton,
  CardGridSkeleton,
  DetailSkeleton,
  MapSkeleton,
  ChartSkeleton,
  SkeletonHeader,
  StatCards,
  TableCard,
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
  return (
    <div className={cn("min-w-0 space-y-5", className)} role="status">
      <span className="sr-only">Loading page</span>
      {header && <SkeletonHeader />}
      {variant === "list" && <ListSkeleton rows={rows} />}
      {variant === "table" && <TableSkeleton rows={rows} />}
      {variant === "card-grid" && <CardGridSkeleton />}
      {variant === "detail" && <DetailSkeleton />}
      {variant === "map" && <MapSkeleton />}
      {variant === "chart" && <ChartSkeleton />}
      {variant === "default" && (
        <>
          {stats > 0 && <StatCards n={stats} />}
          {rows > 0 && <TableCard rows={rows} />}
        </>
      )}
    </div>
  );
}
