import * as React from "react";

import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-9 w-full rounded-lg border border-input bg-background/60 px-3 py-1.5 text-sm ring-offset-background",
          "shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)]",
          "placeholder:text-muted-foreground/60",
          "transition-all duration-150 ease-out hover:enabled:border-ring/60 hover:enabled:bg-background/80",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:border-ring focus-visible:bg-background",
          "disabled:cursor-not-allowed disabled:opacity-50",
          "file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Input.displayName = "Input";

export { Input };
