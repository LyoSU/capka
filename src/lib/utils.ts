import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// The design system's named steps (globals.css). Without them tailwind-merge
// reads `text-ui` as a colour and drops it next to `text-foreground`.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["caption", "meta", "ui", "body", "read", "title", "heading", "page", "display"],
      radius: ["mark", "chip", "inner", "row", "tile", "menu", "card", "bar", "panel", "dialog"],
      spacing: ["dense", "control", "bar"],
      shadow: ["knob", "paper", "float", "dialog"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
