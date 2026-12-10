import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      aria-hidden="true"
      className={cn("rounded-md bg-linear-to-r from-muted/60 to-muted/35", className)}
    />
  );
}

export { Skeleton };
