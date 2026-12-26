import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      aria-hidden="true"
      className={cn(
        "relative overflow-hidden rounded-md bg-muted/35",
        "before:pointer-events-none before:absolute before:inset-0 before:bg-gradient-to-r before:from-transparent before:via-foreground/[0.06] before:to-transparent before:content-['']",
        "motion-safe:before:animate-[shimmer_1.8s_infinite]",
        className,
      )}
    />
  );
}

export { Skeleton };
