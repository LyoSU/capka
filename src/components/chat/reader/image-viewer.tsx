"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ZoomIn, ZoomOut } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { fileStatusFromHttp } from "@/lib/chat/file-status";
import { applyGesture, swipeVerdict, tapZoomTarget, wheelZoomFactor, TAP_SLOP_PX, type Geometry, type Point } from "@/lib/chat/image-view";
import { cn } from "@/lib/utils";
import { inlineUrl, type PreviewFile } from "../files/file-status";
import { UnavailableNotice, ViewerLoading } from "./load";

// The workspace is scratch space, so a thumbnail/preview can resolve to a
// missing or unreachable file. The download route returns 404 (file deleted),
// a 5xx (controller temporarily down — retryable), or other errors. A raw <img>
// would just render the browser's broken-image glyph for all of these, so we
// fetch first to learn *why* it failed and show an honest notice instead.
type ImgState =
  | { state: "loading" }
  | { state: "ok"; url: string }
  | { state: "gone" }       // 404 → file is permanently gone
  | { state: "temporary" }  // 5xx / network → try again shortly
  | { state: "error" };     // anything else

function useFileImage(file: PreviewFile): ImgState {
  const [img, setImg] = useState<ImgState>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    let url: string | null = null;
    // No synchronous reset to "loading" here — the overlay keys <Viewer> by
    // file.path, so this hook remounts (and useState re-inits) per file.
    (async () => {
      try {
        const res = await fetch(inlineUrl(file));
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          // Same classifier the chips, tiles and PDF viewer use (never "ok" here
          // since the response failed) — one verdict for a file across the app.
          const fs = fileStatusFromHttp(res.status);
          if (alive) setImg({ state: fs === "ok" ? "error" : fs });
          return;
        }
        url = URL.createObjectURL(await res.blob());
        if (alive) setImg({ state: "ok", url });
        else URL.revokeObjectURL(url);
      } catch {
        // Network blip / aborted fetch — treat as retryable, not a hard error.
        if (alive) setImg({ state: "temporary" });
      }
    })();
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);
  return img;
}

/** How far a swipe travels before the outgoing image is at its dimmest. */
const SWIPE_FADE_PX = 320;

/** The frame's own centre — where a command that has no pointer behind it (a
 *  button, a key, a re-fit) anchors its zoom. */
const ORIGIN: Point = { x: 0, y: 0 };

/** Safari's proprietary pinch event. Not in lib.dom, and only Safari fires it. */
type SafariGestureEvent = Event & { scale: number; clientX: number; clientY: number };

/**
 * Image pane with zoom and pan. Fit-to-window alone is not a viewer: a chart, a
 * scan or a screenshot is precisely the thing someone opens in order to read
 * something small in it, and `object-contain` at 85vh offered no way in.
 *
 * The arithmetic — anchoring, bounds, the wheel curve — lives in
 * `lib/chat/image-view.ts`, where it is tested against numbers instead of a DOM.
 * What is left here is the part that is genuinely about the platform.
 *
 * FOUR WAYS IN, ONE WRITER. Wheel, pinch, drag and the buttons all end at
 * `apply`, the only thing that touches `view`, so all four get the same bounds
 * check and the same anchoring. They used to be two paths that agreed about
 * neither.
 *
 * WHO REPORTS A PINCH, AND HOW. Chrome, Edge and Firefox deliver a trackpad
 * pinch as a wheel event with `ctrlKey` set — a lie they tell on purpose, and
 * the closest thing to a standard here. Safari on macOS does not: it has its own
 * `gesturestart`/`gesturechange` carrying an accumulated `scale`, and an
 * implementation that only listens for ctrl-wheel leaves Mac Safari users
 * pinching the whole browser instead of the picture. Touchscreens are neither,
 * and are handled from raw pointers below.
 */
export function ImageViewer({ file, onPage }: { file: PreviewFile; onPage?: (delta: number) => void }) {
  const t = useTranslations("chat.preview");
  const img = useFileImage(file);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0, animate: false });
  const [dragging, setDragging] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  // Every pointer currently down on the frame: one is a drag, two are a pinch.
  // Keeping the whole set (rather than a single "last position") is what lets a
  // finger join or leave mid-gesture without the image jumping.
  const pointers = useRef(new Map<number, Point>());
  // What the next move is measured against — a lone pointer's position, or the
  // midpoint and spread of two.
  const gesture = useRef<{ at: Point; spread: number } | null>(null);
  // A one-finger drag across a FITTED image pages to the next file rather than
  // panning: at fit there is nothing to pan to, and sideways is how a stack of
  // photos is read on a phone. `dx` follows the finger, so the gesture is visible
  // while it is being made and can be called off by simply not letting go.
  const [swipeX, setSwipeX] = useState(0);
  // The pane width belongs to the ref, not to state: a fast tap can end before
  // React has re-rendered, and a threshold measured against a width of 0 is no
  // threshold at all — every twitch would page.
  const swiping = useRef<{ x: number; y: number; at: number; width: number } | null>(null);
  // Where the lone pointer went down, so letting go without having travelled can
  // be told apart from the end of a pan. Cleared the moment a second pointer
  // joins: a pinch is never a click. The pointer type rides along because a
  // mouse click zooms while a finger's single tap does not (a tap is how a swipe
  // starts, and touch has double-tap for this).
  const tap = useRef<{ at: Point; x: number; y: number; type: string } | null>(null);
  // `dblclick` is a MouseEvent with no pointer type of its own; this is the type
  // of the last pointer that touched the frame, which is what produced it.
  const lastPointerType = useRef("");

  const geometry = useCallback((): Geometry | null => {
    const el = picture.current;
    const box = frame.current;
    if (!el || !box) return null;
    return {
      image: { w: el.offsetWidth, h: el.offsetHeight },
      frame: { w: box.clientWidth, h: box.clientHeight },
      naturalWidth: el.naturalWidth,
    };
  }, []);

  /**
   * The single writer. Takes the NEXT scale as a function of the current one and
   * resolves it inside the updater, so no caller ever reads `view.scale` from its
   * closure — that is what lets the listeners below be bound once, with no
   * dependency on the live scale, and it removes the class of bug where the scale
   * and the offset are computed from two different renders' values. The geometry
   * is read in the same place, for the same reason.
   */
  const apply = useCallback(
    (next: (cur: number, g: Geometry) => number, from: Point, to: Point, animate: boolean) => {
      setView((v) => {
        const g = geometry();
        if (!g) return v;
        const moved = applyGesture(v, g, next(v.scale, g), from, to);
        // Dragging against a bound, or a resize that changed nothing, must not
        // re-render sixty times a second to say so.
        if (moved.scale === v.scale && moved.x === v.x && moved.y === v.y && animate === v.animate) return v;
        return { ...moved, animate };
      });
    },
    [geometry],
  );

  /** A client point in the frame's coordinates, measured from its centre — which
   *  is where the transform's origin sits. See the note in `image-view.ts`. */
  const framePoint = (e: { clientX: number; clientY: number }, el: HTMLElement): Point => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  /** The anchor of whatever is touching the frame right now. */
  const readGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length === 0) return null;
    if (pts.length === 1) return { at: pts[0], spread: 0 };
    return {
      at: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
      spread: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
    };
  };

  // Bound by hand rather than with onWheel, because React registers wheel handlers
  // as PASSIVE: `preventDefault` inside a React onWheel is ignored (with a console
  // warning) and the dialog scrolls behind the zoom. Re-runs when the image
  // arrives, since the frame does not exist during the loading state.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = framePoint(e, el);
      apply((cur) => cur * wheelZoomFactor(e), at, at, false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });

    // Safari's own pinch, wanted for opposite reasons on its two platforms. On
    // macOS this is the ONLY signal, so it drives the zoom. On iOS the pointers
    // below already do that and these listeners exist purely to refuse the
    // event: `touch-action: none` does not stop iOS from zooming the page —
    // Safari keeps that gesture for accessibility — and preventing
    // `gesturestart` is Apple's documented way to take it back. macOS Safari is
    // the one engine with GestureEvent and no TouchEvent, which is the feature
    // test for "drives the zoom" versus "is only suppressed".
    const drivesZoom = "GestureEvent" in window && !("TouchEvent" in window);
    let anchor = ORIGIN;
    let reported = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      anchor = framePoint(e as SafariGestureEvent, el);
      reported = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (!drivesZoom) return;
      const g = e as SafariGestureEvent;
      // `scale` accumulates from the start of the gesture, so the step is the
      // ratio against what it said last time.
      const factor = reported > 0 ? g.scale / reported : 1;
      const at = framePoint(g, el);
      reported = g.scale;
      apply((cur) => cur * factor, anchor, at, false);
      anchor = at;
    };
    const onGestureEnd = (e: Event) => e.preventDefault();
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });

    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, [apply, img.state]);

  // Going fullscreen re-fits the image: a pan that was legal is now out of
  // bounds, and a scale that was 1:1 no longer is. Re-running the clamp with the
  // anchor at the centre leaves a view that is still legal exactly as it was.
  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => apply((cur) => cur, ORIGIN, ORIGIN, true));
    ro.observe(el);
    return () => ro.disconnect();
  }, [apply, img.state]);

  if (img.state === "loading")
    return <ViewerLoading />;
  if (img.state !== "ok") return <UnavailableNotice state={img.state} />;

  const zoomed = view.scale > 1;
  const step = (factor: number) => apply((cur) => cur * factor, ORIGIN, ORIGIN, true);
  const nudge = (x: number, y: number) => apply((cur) => cur, ORIGIN, { x, y }, true);
  // Let go: the swipe offset eases back to nothing rather than being cut to it.
  // The re-clamp is a no-op that exists to turn the easing back on through the
  // one writer, instead of giving `animate` a second one.
  const settle = () => {
    if (swipeX) setSwipeX(0);
    apply((cur) => cur, ORIGIN, ORIGIN, true);
  };
  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    pointers.current.delete(e.pointerId);
    // Lifting one finger of a pinch must not teleport the image: the survivor
    // becomes the new anchor rather than the now-meaningless midpoint.
    gesture.current = readGesture();
    setDragging(pointers.current.size === 1);

    const started = swiping.current;
    swiping.current = null;
    // A mouse button released where it was pressed is a click, and the cursor
    // has been promising one zooms. Touch is left out on purpose: see `tap`.
    const pressed = tap.current;
    if (pressed && pointers.current.size === 0) {
      tap.current = null;
      if (pressed.type === "mouse" && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < TAP_SLOP_PX) {
        apply((cur, g) => tapZoomTarget(g, cur), pressed.at, pressed.at, true);
        return;
      }
    }
    if (started && onPage) {
      const delta = swipeVerdict({
        dx: e.clientX - started.x,
        dy: e.clientY - started.y,
        elapsedMs: e.timeStamp - started.at,
        width: started.width,
      });
      // `FilePreview` keys the viewer by path, so paging unmounts this one and
      // there is nothing left here to tidy up.
      if (delta) return onPage(delta);
    }
    settle();
  };

  return (
    // The controls are a SIBLING of the zoom surface, not a child of it. As a
    // child, every click on them bubbled into the surface's own handlers: a
    // double-click on "+" reached `onDoubleClick` and reset the zoom, so the
    // buttons fought whoever used them twice in a row.
    <div className="relative h-full">
      <div
        ref={frame}
        // The whole frame is the zoom surface, and it takes focus so +/-/0 and
        // the arrows reach it.
        tabIndex={0}
        // `group`, NOT `img`: role="img" makes every descendant presentational,
        // which would hide the zoom controls from assistive tech entirely. The
        // picture itself is named by the <img>'s own alt.
        role="group"
        aria-label={file.name}
        onDoubleClick={(e) => {
          // Touch and pen only: on a mouse each click already toggles the zoom, so
          // the pair would toggle twice and this handler would flip it a third time.
          if (lastPointerType.current === "mouse") return;
          const at = framePoint(e, e.currentTarget);
          apply((cur, g) => tapZoomTarget(g, cur), at, at, true);
        }}
        onPointerDown={(e) => {
          // Captured so a fast drag that leaves the frame keeps feeding us moves
          // instead of stranding the image mid-pan.
          e.currentTarget.setPointerCapture(e.pointerId);
          const at = framePoint(e, e.currentTarget);
          pointers.current.set(e.pointerId, at);
          lastPointerType.current = e.pointerType;
          // Only the primary button is a click here: a right-click opens the context
          // menu and a middle-click is whatever the browser makes of it, and neither
          // should zoom the picture on release.
          tap.current =
            pointers.current.size === 1 && (e.pointerType !== "mouse" || e.button === 0)
              ? { at, x: e.clientX, y: e.clientY, type: e.pointerType }
              : null;
          gesture.current = readGesture();
          setDragging(pointers.current.size === 1);
          // Touch and pen only. On a desktop the arrows and the header buttons
          // already page, and a mouse drag that navigates is a surprise; a second
          // finger means a pinch, which outranks paging.
          swiping.current =
            onPage && !zoomed && pointers.current.size === 1 && e.pointerType !== "mouse"
              ? { x: e.clientX, y: e.clientY, at: e.timeStamp, width: e.currentTarget.clientWidth }
              : null;
          if (swiping.current) {
            setSwipeX(0);
            apply((cur) => cur, ORIGIN, ORIGIN, false);
          } else if (swipeX) setSwipeX(0);
        }}
        onPointerMove={(e) => {
          const from = gesture.current;
          if (!from || !pointers.current.has(e.pointerId)) return;
          pointers.current.set(e.pointerId, framePoint(e, e.currentTarget));
          const swiped = swiping.current;
          if (swiped) {
            // Paging, not panning: a raw finger delta, carried by the image so the
            // gesture can be seen while it happens.
            setSwipeX(e.clientX - swiped.x);
            return;
          }
          const to = readGesture();
          if (!to) return;
          // One finger has no spread, so the factor is 1 and this is a pure pan;
          // two fingers make the same call a pinch. Deltas come from the tracked
          // positions rather than `movementX/Y`, which touch and pen report as 0
          // in several browsers — panning by finger simply wouldn't move.
          const factor = from.spread > 0 && to.spread > 0 ? to.spread / from.spread : 1;
          apply((cur) => cur * factor, from.at, to.at, false);
          gesture.current = to;
        }}
        onPointerUp={endPointer}
        // A touch interrupted by the system (a call, a gesture) fires cancel, not
        // up — without this the frame would stay stuck in its grabbing state.
        onPointerCancel={endPointer}
        onKeyDown={(e) => {
          const PAN = 48;
          if (e.key === "+" || e.key === "=") step(1.4);
          else if (e.key === "-") step(1 / 1.4);
          else if (e.key === "0") apply(() => 1, ORIGIN, ORIGIN, true);
          else if (zoomed && e.key.startsWith("Arrow")) {
            // Arrows page between files (a window listener in `FilePreview`), and
            // that stays true at fit. But once the image is bigger than the frame
            // they mean panning, and with the pan now bounded a keyboard user
            // otherwise has no way to reach a corner at all. Stopping propagation
            // is what keeps the native event from also reaching that listener.
            e.stopPropagation();
            nudge(
              e.key === "ArrowLeft" ? PAN : e.key === "ArrowRight" ? -PAN : 0,
              e.key === "ArrowUp" ? PAN : e.key === "ArrowDown" ? -PAN : 0,
            );
          } else return;
          e.preventDefault();
        }}
        className={cn(
          // `touch-none`: the browser's own pan/zoom must be off for two fingers
          // to reach us as plain pointers.
          "flex h-full touch-none items-center justify-center overflow-hidden p-4 outline-none",
          // The cursor is the contract: a plus that zooms in on click, a minus that
          // zooms out on click, and a fist only while a pan is actually under way.
          zoomed ? (dragging ? "cursor-grabbing" : "cursor-zoom-out") : "cursor-zoom-in",
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={picture}
          src={img.url}
          alt={file.name}
          draggable={false}
          style={{
            transform: `translate(${view.x + swipeX}px, ${view.y}px) scale(${view.scale})`,
            // Fading as it travels turns the swap at the end of a swipe into a
            // crossfade rather than a cut, without a second image having to exist.
            // A fixed ramp rather than a fraction of the pane: this is a cosmetic
            // cue, and tying it to a measurement would put a DOM read in render.
            opacity: 1 - Math.min(0.5, Math.abs(swipeX) / SWIPE_FADE_PX),
          }}
          className={cn(
            "max-h-full max-w-full object-contain",
            // Only the discrete commands ease. A wheel, a pinch, a pan or a swipe
            // that eases behind the hand reads as lag rather than as polish — and
            // with a trackpad firing sixty events a second it reads as rubber.
            view.animate && "transition-[transform,opacity] duration-150 motion-reduce:transition-none",
          )}
        />
      </div>
      <div className="glass absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full p-1">
        <IconButton label={t("zoomOut")} onClick={() => step(1 / 1.4)}><ZoomOut /></IconButton>
        <Hint label={t("zoomReset")}>
          <Button variant="ghost" className="min-w-12 px-2 text-caption tabular-nums text-muted-foreground" onClick={() => apply(() => 1, ORIGIN, ORIGIN, true)}>
            {Math.round(view.scale * 100)}%
          </Button>
        </Hint>
        <IconButton label={t("zoomIn")} onClick={() => step(1.4)}><ZoomIn /></IconButton>
      </div>
    </div>
  );
}
