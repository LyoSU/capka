import { describe, it, expect, vi, afterEach } from "vitest";

// The hook is plain timers behind useRef/useCallback; outside a renderer those two
// are just a box and the function itself.
vi.mock("react", () => ({
  useRef: <T,>(v: T) => ({ current: v }),
  useCallback: <T,>(fn: T) => fn,
}));

const { useLongPress } = await import("@/hooks/use-long-press");

const touch = (x = 10, y = 10) => ({ touches: [{ clientX: x, clientY: y }] }) as unknown as React.TouchEvent;

afterEach(() => vi.useRealTimers());

describe("useLongPress", () => {
  it("fires after the hold", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const h = useLongPress(fn);
    h.onTouchStart(touch());
    vi.advanceTimersByTime(450);
    expect(fn).toHaveBeenCalledOnce();
  });

  // A cancelled touch used to leave the timer armed, so the action sheet opened
  // by itself 450ms after the OS took the gesture away.
  it("a cancelled touch never fires", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const h = useLongPress(fn);
    h.onTouchStart(touch());
    h.onTouchCancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });

  it("a scroll past the slop never fires", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const h = useLongPress(fn);
    h.onTouchStart(touch());
    h.onTouchMove(touch(10, 30));
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });
});
