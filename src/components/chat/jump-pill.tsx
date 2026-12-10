"use client";

import { ArrowDown } from "lucide-react";
import { haptic } from "@/lib/haptics";
import type { JumpTone } from "./use-chat-scroll";

/**
 * "Back to the end of the conversation", floating over the foot of the transcript.
 *
 * WHAT IT MEANS. It appears when the reader is away from the end — nothing else. The
 * affordance it replaces asked a different question ("is there content below the
 * fold?"), which was true for most of every streaming turn, so it sat on screen
 * almost permanently and told nobody anything.
 *
 * WHY THREE TONES. The plain arrow is the whole affordance most of the time, and
 * anything more would be decoration. But a reader who has scrolled away from a turn
 * that is STILL being written wants to know that, and a turn that arrived on its own
 * (from Telegram, from an automation) has to announce itself in words — pulling the
 * screen to it would be the wrong answer to "something happened". So the pill grows
 * exactly as much as the situation earns:
 *
 *   idle  ·  a 44px circle with an arrow
 *   live  ·  the same circle, plus one small pulsing dot
 *   new   ·  "3 ↓": how many messages arrived below, said in full to a screen reader
 */
export function JumpPill({
  show,
  tone,
  bottom,
  onClick,
  label,
  newLabel,
  count,
}: {
  show: boolean;
  tone: JumpTone;
  /** Room the footer occupies, so the pill rests just on top of it. The same
   *  measurement the scroll area reserves. The keyboard inset is NOT folded in
   *  here — see the transform below. */
  bottom: number;
  onClick: () => void;
  label: string;
  /** "N new messages", for a screen reader and the live region. */
  newLabel: string;
  count: number;
}) {
  const isNew = tone === "new";
  return (
    <div
      // The keyboard inset rides the same property, duration and curve as the
      // footer this pill rests on (`transition-transform duration-200 ease-out`
      // there), so the two move as one object. It used to be added into `bottom`,
      // which nothing transitions: the inset changed in a single frame while the
      // composer glided over 200ms, so CLOSING the keyboard dropped the pill the
      // whole inset at once and it landed inside the composer card until the
      // glide caught up. Measured in a harness at a 300px inset: the 36px gap
      // became −264px on the first frame and recovered by ~60ms.
      // Right of the transcript's column (chat-panel's `max-w-3xl lg:max-w-4xl`), out
      // in the gutter beside the bubbles when there is room for it, else at the pane's
      // right edge — never centred, where it covered the words of the bubble under it.
      // No motion-reduce opt-out here on purpose: the global reset in globals.css
      // flattens every transition to 0.01ms, so this and the footer go instant
      // together. An opt-out on one of the two is how they would desync.
      className="pointer-events-none absolute right-[max(0.5rem,calc((100%-48rem)/2-3.25rem))] z-10 transition-transform duration-200 ease-out lg:right-[max(0.5rem,calc((100%-56rem)/2-3.25rem))]"
      style={{
        bottom: `${bottom + 4}px`,
        transform: "translateY(calc(-1 * var(--kb, 0px)))",
      }}
    >
      {/* Announced politely, and ONLY for a turn that arrived on its own. The live
          region is deliberately not wrapped around the whole pill: the `live` tone
          changes with every streamed delta, and a region covering it would narrate
          the same nothing over and over. A reader who scrolled away from their own
          turn already knows it is running. */}
      <span aria-live="polite" className="sr-only">{isNew ? newLabel : ""}</span>
      <button
        type="button"
        onClick={() => { haptic("tap"); onClick(); }}
        tabIndex={show ? 0 : -1}
        aria-hidden={!show}
        aria-label={isNew ? newLabel : label}
        // Entrance and exit are the same transition rather than an animation, so
        // dismissing it is as considered as its arrival. Scale + 2px is the `pop-in`
        // register the artifact tiles use — an object arriving, not a panel sliding —
        // and `--ease-out` is the app's single entrance curve. The global
        // reduced-motion reset flattens all of it to instant. Glass: a control
        // floating over the transcript, on the app's 44px rung.
        className={`glass relative inline-flex items-center gap-1 rounded-full text-meta text-foreground transition-[opacity,scale,translate] duration-200 ease-out ${
          isNew ? "h-11 min-w-11 justify-center px-3.5" : "size-11 justify-center"
        } ${show ? "pointer-events-auto scale-100 opacity-100 active:scale-96" : "translate-y-0.5 scale-90 opacity-0"}`}
      >
        {isNew && <span aria-hidden className="font-medium tabular-nums">{count}</span>}
        <span className="relative grid place-items-center">
          <ArrowDown className="size-4" />
          {tone === "live" && (
            // Anchored to the glyph, not the button, so it reads as "this arrow
            // leads to something happening" rather than as a notification badge
            // bolted onto a control. One dot, one colour, no ring: the pulse is
            // already the whole message.
            <span
              aria-hidden
              className="animate-pulse-fast absolute -right-2 -top-2 size-1.5 rounded-full bg-primary"
            />
          )}
        </span>
      </button>
    </div>
  );
}
