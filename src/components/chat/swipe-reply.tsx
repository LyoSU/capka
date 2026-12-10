"use client";

import { useRef, type ReactNode } from "react";
import { Reply } from "lucide-react";
import { haptic } from "@/lib/haptics";
import { doubleClickReplies, swipeStep, SWIPE_REPLY, type SwipePhase } from "@/lib/chat/reply-gesture";
import { cn } from "@/lib/utils";

/** A table or code block the touch started in scrolls sideways itself: not ours. */
function inSideScroller(target: EventTarget | null, root: HTMLElement): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

/** Whether the pointer is on a drawn character (a word to select), not on the empty
 *  space of the bubble around its lines, where a browser would otherwise snap the
 *  double-click to the nearest word. */
function onText(x: number, y: number): boolean {
  const r = document.caretRangeFromPoint?.(x, y);
  const node = r?.startContainer;
  if (!r || !node || node.nodeType !== Node.TEXT_NODE) return false;
  const len = node.textContent?.length ?? 0;
  for (const at of [r.startOffset - 1, r.startOffset]) {
    if (at < 0 || at >= len) continue;
    const c = document.createRange();
    c.setStart(node, at);
    c.setEnd(node, at + 1);
    for (const b of c.getClientRects()) if (x >= b.left - 1 && x <= b.right + 1 && y >= b.top && y <= b.bottom) return true;
  }
  return false;
}

const INTERACTIVE = "a,button,input,textarea,select,summary,[role=button],[role=link]";

/**
 * Reply to a bubble without finding the menu: on a phone, swipe it left (it follows
 * the finger once the move is plainly sideways, a reply glyph comes in at the edge,
 * and letting go past the mark replies; it springs back either way); with a mouse,
 * double-click its empty space. The move is written straight to the element, never
 * through React state, so a drag re-renders nothing. Reduced motion: the bubble
 * stays put and only the glyph says the reply is armed.
 */
export function SwipeReply({ onReply, disabled, className, children }: { onReply: () => void; disabled?: boolean; className?: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const moverRef = useRef<HTMLDivElement>(null);
  const glyphRef = useRef<HTMLSpanElement>(null);
  const g = useRef<{ id: number; x: number; y: number; phase: SwipePhase; armed: boolean; still: boolean; swiped: boolean } | null>(null);

  const paint = (offset: number, armed: boolean, settle: boolean) => {
    const mover = moverRef.current, glyph = glyphRef.current;
    if (!mover || !glyph) return;
    const ease = settle ? "transform 360ms cubic-bezier(0.34, 1.4, 0.64, 1), opacity 200ms ease-out" : "none";
    mover.style.transition = ease;
    mover.style.transform = offset && !g.current?.still ? `translateX(${offset}px)` : "";
    glyph.style.transition = settle ? "opacity 200ms ease-out, transform 200ms ease-out" : "transform 120ms ease-out";
    const p = Math.min(1, -offset / SWIPE_REPLY);
    glyph.style.opacity = String(armed ? 1 : p * 0.5);
    glyph.style.transform = `scale(${armed ? 1 : 0.6 + p * 0.3})`;
  };

  const end = (reply: boolean) => {
    const s = g.current;
    if (!s) return;
    g.current = null;
    paint(0, false, true);
    if (reply && s.armed) onReply();
    if (s.swiped) {
      // A finger lifted off a swipe is not a tap on whatever it ended over.
      const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
      rootRef.current?.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => rootRef.current?.removeEventListener("click", swallow, { capture: true }), 400);
    }
  };

  // One shape whether or not it can reply now, so a reply finishing changes no DOM.
  return (
    <div
      ref={rootRef}
      className="relative [touch-action:pan-y_pinch-zoom]"
      onPointerDown={(e) => {
        if (disabled || e.pointerType !== "touch" || !e.isPrimary) return;
        const off = inSideScroller(e.target, e.currentTarget);
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        g.current = { id: e.pointerId, x: e.clientX, y: e.clientY, phase: off ? "off" : "pending", armed: false, still, swiped: false };
      }}
      onPointerMove={(e) => {
        const s = g.current;
        if (!s || e.pointerId !== s.id || s.phase === "off") return;
        const next = swipeStep(s.phase, e.clientX - s.x, e.clientY - s.y);
        s.phase = next.phase;
        if (next.phase !== "swipe") return;
        s.swiped = true;
        if (next.armed && !s.armed) haptic("tap");
        s.armed = next.armed;
        paint(next.offset, next.armed, false);
      }}
      onPointerUp={(e) => { if (g.current?.id === e.pointerId) end(true); }}
      // The page took the touch (a scroll, a table's own swipe): back, no reply.
      onPointerCancel={(e) => { if (g.current?.id === e.pointerId) end(false); }}
      // The second press of a double-click on empty space selects nothing (the browser
      // would snap it to the nearest word); on a word it selects that word, as ever.
      onMouseDown={(e) => {
        if (!disabled && e.detail === 2 && !(e.target as Element).closest?.(INTERACTIVE) && !onText(e.clientX, e.clientY)) e.preventDefault();
      }}
      onDoubleClick={(e) => {
        if (disabled || (e.target as Element).closest?.(INTERACTIVE)) return;
        if (doubleClickReplies(window.getSelection()?.toString())) onReply();
      }}
    >
      <span ref={glyphRef} aria-hidden className="pointer-events-none absolute top-1/2 right-0 grid -translate-y-1/2 size-8 place-items-center rounded-full bg-fill text-muted-foreground opacity-0">
        <Reply className="size-4" />
      </span>
      <div ref={moverRef} className={cn("relative", className)}>{children}</div>
    </div>
  );
}
