import * as React from "react";

import { cn } from "@/lib/utils";

type CardTone = "primary" | "success" | "warning" | "destructive" | "info";

/** Tone → ambient `--tile-tone` class, shared with the stat-tile system. */
const CARD_TONE: Record<CardTone, string> = {
  primary: "tone-primary",
  success: "tone-success",
  warning: "tone-warning",
  destructive: "tone-destructive",
  info: "tone-info",
};

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Section / context accent — tints the border, background wash and hover
   *  glow so a card's colour encodes its section or status. */
  tone?: CardTone;
  /** Lift + tone-warmed border + soft shadow on hover, for clickable cards. */
  interactive?: boolean;
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, tone, interactive, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "group/card relative rounded-lg border text-card-foreground",
        "transition-[transform,border-color,background-color,box-shadow] duration-200 ease-out",
        tone ? cn("card-tinted", CARD_TONE[tone]) : "surface-premium bg-card",
        interactive && "card-interactive",
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = "Card";

const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex flex-col space-y-1.5 p-5", className)} {...props} />
  ),
);
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn("font-display text-sm font-semibold leading-tight tracking-tight", className)}
      {...props}
    />
  ),
);
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("text-xs text-muted-foreground", className)} {...props} />
  ),
);
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("p-5 pt-0", className)} {...props} />
  ),
);
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex items-center p-5 pt-0", className)} {...props} />
  ),
);
CardFooter.displayName = "CardFooter";

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };
export type { CardTone };
