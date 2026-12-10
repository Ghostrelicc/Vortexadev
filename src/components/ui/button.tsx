import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-2 whitespace-nowrap select-none",
    "rounded-md text-sm font-medium cursor-pointer",
    "transition-[color,background-color,border-color,box-shadow,filter] duration-150 ease-out",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:cursor-not-allowed",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  ].join(" "),
  {
    variants: {
      variant: {
        default:
          "gradient-primary text-primary-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22),0_10px_26px_-14px_var(--color-primary)] hover:brightness-110",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90 shadow-sm",
        outline:
          "border border-border/80 bg-card/50 text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] hover:border-border hover:bg-accent/80 hover:text-accent-foreground",
        secondary: "border border-border/60 bg-secondary/80 text-secondary-foreground hover:bg-secondary",
        ghost: "hover:bg-accent/70 hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        success: "bg-success text-success-foreground hover:bg-success/90 shadow-sm",
        warning: "bg-warning text-warning-foreground hover:bg-warning/90 shadow-sm",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-11 rounded-md px-8 text-base",
        xl: "h-12 rounded-lg px-10 text-base",
        icon: "h-9 w-9",
        "icon-sm": "h-8 w-8 rounded-md",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading, disabled, children, onClick, onClickCapture, ...props }, ref) => {
    const unavailable = Boolean(disabled || loading);
    const buttonClassName = cn(buttonVariants({ variant, size, className }));
    if (asChild) {
      return (
        <Slot
          {...props}
          ref={ref}
          className={buttonClassName}
          aria-disabled={unavailable || undefined}
          aria-busy={loading || undefined}
          onClick={onClick}
          onClickCapture={unavailable ? (event) => {
            event.preventDefault();
            event.stopPropagation();
          } : onClickCapture}
        >
          {children}
        </Slot>
      );
    }
    return (
      <button
        {...props}
        className={buttonClassName}
        ref={ref}
        disabled={unavailable}
        aria-busy={loading || undefined}
        onClick={onClick}
        onClickCapture={onClickCapture}
      >
        {loading ? (
          <>
            <Loader2 aria-hidden className="h-4 w-4 motion-safe:animate-spin" />
            {children}
          </>
        ) : (
          children
        )}
      </button>
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
