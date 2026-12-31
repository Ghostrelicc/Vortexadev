export const fieldStyle = [
  "min-w-0 w-full rounded-md border border-input bg-background/70 px-3 text-base md:text-sm",
  "placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
  "transition-[border-color,box-shadow,background-color] duration-150 hover:enabled:border-ring/70",
  "focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20",
  "aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/40",
].join(" ");
