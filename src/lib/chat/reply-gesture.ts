/**
 * The two shortcuts to "reply to this bubble", as decisions with no DOM in them.
 *
 * Phone: a bubble swiped left follows the finger 1:1 once the move is plainly
 * sideways, and replies when let go past SWIPE_REPLY. A move that starts vertical is
 * the transcript's scroll and the bubble never moves for it.
 *
 * Desktop: a double-click on a bubble replies only when it selected nothing — a
 * double-click on a word still selects that word, as everywhere else.
 */

/** Sideways travel before the bubble commits to following the finger. */
export const SWIPE_INTENT = 10;
/** Travel at which letting go replies (the reply glyph is fully there). */
export const SWIPE_REPLY = 64;
/** Furthest the bubble travels; past it, the finger runs on alone. */
export const SWIPE_MAX = 96;

/** `pending`: not decided yet; `swipe`: the bubble follows; `off`: a scroll, or not ours. */
export type SwipePhase = "pending" | "swipe" | "off";

export type SwipeState = { phase: SwipePhase; offset: number; armed: boolean };

/**
 * One finger move, `dx`/`dy` from where it touched down. The direction is decided
 * once, at SWIPE_INTENT: sideways-left (more across than down) starts the swipe,
 * anything else hands the touch to the page for the rest of it.
 */
export function swipeStep(phase: SwipePhase, dx: number, dy: number): SwipeState {
  if (phase === "off") return { phase, offset: 0, armed: false };
  if (phase === "pending") {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_INTENT) return { phase, offset: 0, armed: false };
    if (dx >= 0 || Math.abs(dx) <= Math.abs(dy)) return { phase: "off", offset: 0, armed: false };
  }
  const offset = Math.max(-SWIPE_MAX, Math.min(0, dx));
  return { phase: "swipe", offset, armed: offset <= -SWIPE_REPLY };
}

/** After a double-click: reply only when the click selected nothing (empty space). */
export function doubleClickReplies(selected: string | null | undefined): boolean {
  return !selected || !selected.trim();
}
