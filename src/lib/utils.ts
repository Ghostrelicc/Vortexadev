import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Custom console type tokens (`text-body`, `text-caption`, …) are pixel-pinned
 * font sizes. Teach tailwind-merge that they belong to the font-size group so
 * `cn("text-body", "text-foreground")` keeps both instead of treating the size
 * as a colour and dropping it (or vice versa).
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        { text: ["micro", "caption", "meta", "body-sm", "body", "subtitle", "title"] },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
