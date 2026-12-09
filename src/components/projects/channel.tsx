import { cn } from "@/lib/utils";

/** The channel colours a project can wear. There is no colour column, so a
 *  project's colour is a stable hash of its id onto this set: the same project
 *  is the same colour on every screen and every device, with no schema change.
 *  Mid-tone fills, legible in light and dark alike; they mark, they carry no text. */
const PALETTE = ["#5B8DEF", "#3FB37F", "#E58A3C", "#A77BEA", "#E2618B", "#2FB3C2", "#C9A227"];

export function channelColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

/** A project's colour square: 20px in a nav row, 24px in a header or sheet row. */
export function ChannelMark({ projectId, size = "sm", className }: { projectId: string; size?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("shrink-0", size === "sm" ? "size-5 rounded-mark" : "size-6 rounded-chip", className)}
      style={{ background: channelColor(projectId) }}
    />
  );
}
