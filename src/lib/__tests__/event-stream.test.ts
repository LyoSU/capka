import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * The point of the module is that two consumers cost one connection, so the
 * things worth asserting are all about arithmetic on that count — not about
 * events, which are a pass-through.
 */

type Handler = ((e: unknown) => void) | null;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  closed = false;
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  named = new Map<string, (e: unknown) => void>();
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.named.set(type, fn);
  }
  ping(build: string | null) {
    this.named.get("ping")?.({ data: JSON.stringify({ build }) });
  }
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.({});
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  fail() {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.({});
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

vi.stubGlobal("EventSource", FakeEventSource);

let subscribeEvents: typeof import("../event-stream").subscribeEvents;
let getConnection: typeof import("../event-stream").getConnection;

beforeEach(async () => {
  FakeEventSource.instances = [];
  vi.resetModules();
  // Plain node: just enough of a browser for the online/visibility listeners —
  // fresh per test, since each re-imported module registers its own.
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  ({ subscribeEvents, getConnection } = await import("../event-stream"));
});

const latest = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];

describe("subscribeEvents", () => {
  it("opens one connection for two listeners and closes it with the last", () => {
    const a = subscribeEvents({ onMessage: () => {} });
    const b = subscribeEvents({ onMessage: () => {} });
    expect(FakeEventSource.instances).toHaveLength(1);

    a();
    expect(latest().closed).toBe(false);
    b();
    expect(latest().closed).toBe(true);
  });

  it("delivers each parsed event to every listener", () => {
    const seen: unknown[] = [];
    subscribeEvents({ onMessage: (d) => seen.push(d) });
    subscribeEvents({ onMessage: (d) => seen.push(d) });
    latest().emit({ type: "task:finish", chatId: "c1" });
    expect(seen).toEqual([
      { type: "task:finish", chatId: "c1" },
      { type: "task:finish", chatId: "c1" },
    ]);
  });

  it("tells a late listener the stream is already open", () => {
    // Without this the chat panel reads a healthy stream as a dead one and falls
    // back to polling every three seconds for the whole turn.
    subscribeEvents({ onMessage: () => {} });
    latest().open();
    const onOpen = vi.fn();
    subscribeEvents({ onMessage: () => {}, onOpen });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("retries once for everyone, and not at all once nobody is listening", () => {
    vi.useFakeTimers();
    try {
      const onError = vi.fn();
      const stop = subscribeEvents({ onMessage: () => {}, onError });
      subscribeEvents({ onMessage: () => {} });
      latest().fail();
      expect(onError).toHaveBeenCalledTimes(1);

      // A second subscriber arriving mid-backoff must join the pending retry, not
      // race it with a connection of its own.
      subscribeEvents({ onMessage: () => {} });
      expect(FakeEventSource.instances).toHaveLength(1);
      vi.advanceTimersByTime(500);
      expect(FakeEventSource.instances).toHaveLength(2);

      stop();
      latest().fail();
      vi.advanceTimersByTime(60_000);
      // Two listeners remain, so exactly one reconnect — not one per listener.
      expect(FakeEventSource.instances).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reopens a stream that went silent, and keeps one that pings", () => {
    vi.useFakeTimers();
    try {
      const onError = vi.fn();
      subscribeEvents({ onMessage: () => {}, onError });
      latest().open();
      // Pings keep it alive well past the watchdog.
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(15_000);
        latest().ping(null);
      }
      expect(FakeEventSource.instances).toHaveLength(1);
      expect(getConnection().down).toBe(false);

      // Then nothing — a laptop lid closed on an "open" socket.
      vi.advanceTimersByTime(35_000);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(FakeEventSource.instances[0].closed).toBe(true);
      expect(getConnection().down).toBe(true);
      vi.advanceTimersByTime(500);
      expect(FakeEventSource.instances).toHaveLength(2);
      latest().open();
      expect(getConnection().down).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the backoff at ten seconds and skips it when the browser comes back online", () => {
    vi.useFakeTimers();
    try {
      subscribeEvents({ onMessage: () => {} });
      for (let i = 0; i < 8; i++) {
        latest().fail();
        vi.advanceTimersByTime(10_000);
      }
      expect(FakeEventSource.instances).toHaveLength(9);
      latest().fail();
      vi.advanceTimersByTime(9_999);
      expect(FakeEventSource.instances).toHaveLength(9);

      window.dispatchEvent(new Event("online"));
      expect(FakeEventSource.instances).toHaveLength(10);
      // No second stream from the cancelled retry.
      vi.advanceTimersByTime(60_000);
      expect(FakeEventSource.instances).toHaveLength(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes down the moment the browser goes offline, and comes back on online", () => {
    vi.useFakeTimers();
    try {
      subscribeEvents({ onMessage: () => {} });
      latest().open();
      window.dispatchEvent(new Event("offline"));
      // Not after the 35s watchdog: now.
      expect(getConnection().down).toBe(true);
      expect(FakeEventSource.instances[0].closed).toBe(true);
      // Retries while offline fail like any other drop.
      vi.advanceTimersByTime(500);
      latest().fail();
      expect(getConnection().down).toBe(true);
      window.dispatchEvent(new Event("online"));
      latest().open();
      expect(getConnection().down).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores offline with nobody listening", () => {
    subscribeEvents({ onMessage: () => {} })();
    window.dispatchEvent(new Event("offline"));
    expect(getConnection().down).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("leaves a healthy stream alone on online/visible", () => {
    subscribeEvents({ onMessage: () => {} });
    latest().open();
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("flags a new build only when the server's identity changes", () => {
    subscribeEvents({ onMessage: () => {} });
    latest().ping("build-a");
    latest().ping("build-a");
    expect(getConnection().stale).toBe(false);
    latest().ping("build-b");
    expect(getConnection().stale).toBe(true);
  });

  it("never flags a server with no build identity (next dev)", () => {
    subscribeEvents({ onMessage: () => {} });
    latest().ping(null);
    latest().ping(null);
    expect(getConnection().stale).toBe(false);
  });
});
