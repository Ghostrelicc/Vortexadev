import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      aria-hidden="true"
      className={cn(
        "overflow-hidden rounded-md bg-muted/40",
        "motion-safe:animate-pulse",
        className,
      )}
    />
  );
}

export { Skeleton };
