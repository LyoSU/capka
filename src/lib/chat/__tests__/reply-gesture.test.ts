import { describe, expect, it } from "vitest";
import { doubleClickReplies, swipeStep, SWIPE_INTENT, SWIPE_MAX, SWIPE_REPLY } from "../reply-gesture";

describe("swipeStep", () => {
  it("waits until the move is past the intent slop", () => {
    expect(swipeStep("pending", -SWIPE_INTENT + 1, 2)).toEqual({ phase: "pending", offset: 0, armed: false });
  });

  it("starts following 1:1 on a plainly sideways-left move", () => {
    expect(swipeStep("pending", -12, 3)).toEqual({ phase: "swipe", offset: -12, armed: false });
    expect(swipeStep("swipe", -40, 20).offset).toBe(-40);
  });

  it("hands a vertical move to the page for the rest of the touch", () => {
    const s = swipeStep("pending", -8, 14);
    expect(s.phase).toBe("off");
    // Even if it then turns sideways: the scroll owns this touch.
    expect(swipeStep(s.phase, -80, 14)).toEqual({ phase: "off", offset: 0, armed: false });
  });

  it("ignores a rightward swipe and a diagonal one", () => {
    expect(swipeStep("pending", 20, 0).phase).toBe("off");
    expect(swipeStep("pending", -12, 12).phase).toBe("off");
  });

  it("arms at the reply threshold and stops travelling at the max", () => {
    expect(swipeStep("swipe", -SWIPE_REPLY + 1, 0).armed).toBe(false);
    expect(swipeStep("swipe", -SWIPE_REPLY, 0).armed).toBe(true);
    expect(swipeStep("swipe", -300, 0)).toEqual({ phase: "swipe", offset: -SWIPE_MAX, armed: true });
  });

  it("a swipe brought back past its start rests at zero, disarmed", () => {
    expect(swipeStep("swipe", 30, 0)).toEqual({ phase: "swipe", offset: 0, armed: false });
  });
});

describe("doubleClickReplies", () => {
  it("replies when the double-click selected nothing", () => {
    expect(doubleClickReplies("")).toBe(true);
    expect(doubleClickReplies(null)).toBe(true);
    expect(doubleClickReplies(" \n")).toBe(true);
  });
  it("leaves a selected word selected, no reply", () => {
    expect(doubleClickReplies("звіт")).toBe(false);
  });
});
