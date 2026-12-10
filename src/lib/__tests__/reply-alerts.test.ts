import { describe, it, expect, beforeEach, vi } from "vitest";

// Node environment: every browser API the module touches is faked here, so each test
// states exactly which browser it is in. Several "tabs" share one process, so the fake
// document reads the state of whichever tab is handling a channel message right now.

type TabState = { visible: boolean; focus: boolean };
const tabs: Record<string, TabState> = {};
let current = "A";
const state = () => tabs[current] ?? { visible: false, focus: false };

function listeners() {
  const map = new Map<string, Set<(e?: unknown) => void>>();
  return {
    addEventListener: (t: string, f: (e?: unknown) => void) => { if (!map.has(t)) map.set(t, new Set()); map.get(t)!.add(f); },
    removeEventListener: (t: string, f: (e?: unknown) => void) => { map.get(t)?.delete(f); },
    fire: (t: string, e?: unknown) => { for (const f of [...(map.get(t) ?? [])]) f(e); },
  };
}

class FakeChannel {
  static all: FakeChannel[] = [];
  owner = current;
  private l = listeners();
  constructor(public name: string) { FakeChannel.all.push(this); }
  addEventListener(t: string, f: (e?: unknown) => void) { this.l.addEventListener(t, f); }
  removeEventListener(t: string, f: (e?: unknown) => void) { this.l.removeEventListener(t, f); }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) {
      if (c === this || c.name !== this.name) continue;
      setTimeout(() => {
        const was = current;
        current = c.owner;
        c.l.fire("message", { data });
        current = was;
      }, 0);
    }
  }
  close() { FakeChannel.all = FakeChannel.all.filter((c) => c !== this); }
}

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  static shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(public title: string, public options: NotificationOptions) { FakeNotification.shown.push(this); }
}

const held = new Set<string>();
const fakeLocks = {
  request: async (name: string, _o: unknown, cb: (lock: unknown) => unknown) => {
    if (held.has(name)) return cb(null);
    held.add(name);
    try { return await cb({ name }); } finally { held.delete(name); }
  },
};

let store: Map<string, string>;
let doc: ReturnType<typeof listeners>;
let win: ReturnType<typeof listeners>;
let rows: unknown[] | null;

function install({ locks = true, channel = true } = {}) {
  store = new Map();
  doc = listeners();
  win = listeners();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal("document", {
    get visibilityState() { return state().visible ? "visible" : "hidden"; },
    hasFocus: () => state().focus,
    addEventListener: doc.addEventListener,
    removeEventListener: doc.removeEventListener,
  });
  vi.stubGlobal("window", { addEventListener: win.addEventListener, removeEventListener: win.removeEventListener, focus: vi.fn() });
  vi.stubGlobal("navigator", locks ? { locks: fakeLocks } : {});
  vi.stubGlobal("BroadcastChannel", channel ? FakeChannel : undefined);
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("fetch", vi.fn(async () => (rows ? { ok: true, json: async () => rows } : { ok: false })));
}

const strings = { done: "Відповідь готова", failed: "Не вдалося", ask: "Потрібна ваша відповідь", approval: "Потрібне ваше погодження" };
const ctx = (activeChatId: string | null = null, open = vi.fn()) => () => ({ activeChatId, title: () => "Звіт за квартал", strings, open });
const finish = (status: string, messageId = "m1", chatId = "c1") => ({ type: "task:finish", taskId: `t-${messageId}`, chatId, messageId, status });
const webTurn = (text: string, extra: Record<string, unknown> = {}) => [
  { id: "u1", role: "user", parts: [{ type: "text", text: "Порахуй" }], metadata: { platform: "web" } },
  { id: "m1", role: "assistant", parts: [{ type: "reasoning", text: "ДУМКИ" }, { type: "text", text }], metadata: { taskStatus: "completed", ...extra } },
];

let mod: typeof import("@/lib/reply-alerts");
beforeEach(async () => {
  vi.unstubAllGlobals();
  vi.resetModules();
  for (const k of Object.keys(tabs)) delete tabs[k];
  current = "A";
  FakeChannel.all = [];
  FakeNotification.shown = [];
  FakeNotification.permission = "granted";
  held.clear();
  rows = webTurn("**Готово.** Загальна сума — 1 200 грн.");
  install();
  mod = await import("@/lib/reply-alerts");
  mod.writePrefs({ on: true });
});

describe("what triggers", () => {
  it("maps events to kinds: own Stop and stream chunks say nothing", () => {
    expect(mod.alertKind(finish("completed"))).toBe("done");
    expect(mod.alertKind(finish("failed"))).toBe("failed");
    expect(mod.alertKind(finish("cancelled"))).toBeNull();
    expect(mod.alertKind({ type: "task:ask" })).toBe("ask");
    expect(mod.alertKind({ type: "task:tool-approval" })).toBe("approval");
    expect(mod.alertKind({ type: "task:text-delta" })).toBeNull();
    expect(mod.alertKind({ type: "chat:memory_saved" })).toBeNull();
  });

  it("hidden tab: one notification with the conversation name, the reply's start and a per-chat tag", async () => {
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    expect(FakeNotification.shown).toHaveLength(1);
    const [n] = FakeNotification.shown;
    expect(n.title).toBe("Звіт за квартал");
    expect(n.options.body).toBe("Готово. Загальна сума — 1 200 грн.");
    expect(n.options.tag).toBe("capka:c1");
  });

  it("visible and focused: nothing", async () => {
    tabs.A = { visible: true, focus: true };
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("visible but unfocused: nothing on that conversation, yes on another", async () => {
    tabs.A = { visible: true, focus: false };
    const onIt = mod.createReplyAlerts(ctx("c1"));
    await onIt.handle(finish("completed"));
    onIt.dispose();
    expect(FakeNotification.shown).toHaveLength(0);
    await mod.createReplyAlerts(ctx("c2")).handle(finish("completed", "m1", "c1"));
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("stopped: nothing; failed: the plain failure sentence, without reading the turn", async () => {
    const alerts = mod.createReplyAlerts(ctx());
    await alerts.handle(finish("cancelled"));
    expect(FakeNotification.shown).toHaveLength(0);
    await alerts.handle(finish("failed", "m2"));
    expect(FakeNotification.shown.map((n) => n.options.body)).toEqual([strings.failed]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ask and approval announce; the turn's own 'completed' after the card does not; the answered continuation does", async () => {
    const alerts = mod.createReplyAlerts(ctx());
    await alerts.handle({ type: "task:ask", taskId: "t1", chatId: "c1", messageId: "m1", toolCallId: "k1" });
    await alerts.handle({ type: "task:tool-approval", taskId: "t1", chatId: "c2", messageId: "m9", toolCallId: "k2" });
    await alerts.handle(finish("completed"));
    expect(FakeNotification.shown.map((n) => n.options.body)).toEqual([strings.ask, strings.approval]);
    await alerts.handle({ type: "task:start", taskId: "t2", chatId: "c1", messageId: "m1" });
    await alerts.handle({ ...finish("completed"), taskId: "t2" });
    expect(FakeNotification.shown).toHaveLength(3);
  });

  it("not announced: automation, Telegram, quiet and stopped-on-card turns", async () => {
    const alerts = mod.createReplyAlerts(ctx());
    const turns = [
      [{ id: "u1", role: "user", metadata: { platform: "automation" } }, { id: "m1", role: "assistant", parts: [], metadata: {} }],
      [{ id: "u1", role: "user", metadata: { platform: "telegram" } }, { id: "m2", role: "assistant", parts: [], metadata: {} }],
      webTurn("x", { quiet: { reason: "nothing new" } }).map((r) => (r.id === "m1" ? { ...r, id: "m3" } : r)),
      webTurn("x", { taskStatus: "awaiting_answer" }).map((r) => (r.id === "m1" ? { ...r, id: "m4" } : r)),
    ];
    for (const [i, turn] of turns.entries()) {
      rows = turn;
      await alerts.handle(finish("completed", `m${i + 1}`));
    }
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("the body is the reply the transcript draws: after the last step, without the replies line", () => {
    const parts = [{ type: "text", text: "Створюю файл…" }, { type: "dynamic-tool" }, { type: "text", text: "Готово: звіт у файлі.\n<replies>Дякую|Ще</replies>" }];
    // Before: "Створюю файл…\nГотово: звіт у файлі." — the interim sentence led the notification.
    expect(mod.readTurn([{ id: "u", role: "user", metadata: { platform: "web" } }, { id: "m", role: "assistant", parts, metadata: { taskStatus: "completed" } }], "m").text)
      .toBe("Готово: звіт у файлі.");
  });

  it("an agent-started branch finishing is announced", () => {
    expect(mod.readTurn([{ id: "u", role: "user", metadata: { platform: "branch" } }, { id: "m", role: "assistant", parts: [{ type: "text", text: "Зроблено" }] }], "m"))
      .toEqual({ skip: false, text: "Зроблено" });
  });

  it("switched off, or permission denied: nothing", async () => {
    mod.writePrefs({ on: false });
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    mod.writePrefs({ on: true });
    FakeNotification.permission = "denied";
    await mod.createReplyAlerts(ctx()).handle(finish("completed", "m2"));
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("text hidden by the person: the generic sentence, never the reply", async () => {
    mod.writePrefs({ text: false });
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    expect(FakeNotification.shown[0].options.body).toBe(strings.done);
  });

  it("a redelivered event is not announced twice; the memory of seen events is bounded", async () => {
    const alerts = mod.createReplyAlerts(ctx());
    await alerts.handle(finish("failed"));
    await alerts.handle(finish("failed"));
    expect(FakeNotification.shown).toHaveLength(1);
    mod.writePrefs({ on: false });
    for (let i = 0; i < 200; i++) await alerts.handle(finish("failed", `f${i}`));
    mod.writePrefs({ on: true });
    held.clear();
    await alerts.handle(finish("failed"));
    expect(FakeNotification.shown).toHaveLength(2);
  });

  it("click focuses and opens the conversation at the message; returning closes it", async () => {
    const open = vi.fn();
    await mod.createReplyAlerts(ctx(null, open)).handle(finish("completed"));
    const [n] = FakeNotification.shown;
    n.onclick!();
    expect(window.focus).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("c1", "m1");
    n.close.mockClear();
    tabs.A = { visible: true, focus: true };
    doc.fire("visibilitychange");
    expect(n.close).toHaveBeenCalled();
  });
});

describe("the title", () => {
  const s = { home: "Головна", untitled: "Гілка без назви", fallback: "Capka" };
  it("main: Home; project channel: the project; branch: its own title", () => {
    expect(mod.alertTitle({ kind: "main", title: "Розмова", projectId: null }, s)).toBe("Головна");
    expect(mod.alertTitle({ kind: "main", title: "Розмова", projectId: "p1", projectName: "Продажі" }, s)).toBe("Продажі");
    expect(mod.alertTitle({ kind: "branch", title: "Звіт за квартал", projectId: "p1", projectName: "Продажі" }, s)).toBe("Звіт за квартал");
    expect(mod.alertTitle({ kind: "branch", title: null, projectId: null }, s)).toBe("Гілка без назви");
  });
  it("unread: the app's name, never a wrong channel", () => {
    expect(mod.alertTitle(null, s)).toBe("Capka");
    expect(mod.alertTitle({ kind: "main", title: null, projectId: "p1", projectName: null }, s)).toBe("Capka");
  });
  it("an async title is awaited", async () => {
    await mod.createReplyAlerts(() => ({ ...ctx()(), title: async () => "Продажі" })).handle(finish("completed"));
    expect(FakeNotification.shown[0].title).toBe("Продажі");
  });
});

describe("one tab announces", () => {
  async function twoTabs() {
    current = "A";
    const a = mod.createReplyAlerts(ctx());
    current = "B";
    const b = mod.createReplyAlerts(ctx("c1"));
    current = "A";
    return { a, b };
  }

  it("two hidden tabs, one event: exactly one notification (Web Locks)", async () => {
    const { a, b } = await twoTabs();
    await Promise.all([a.handle(finish("completed")), b.handle(finish("completed"))]);
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("without Web Locks the localStorage claim still yields one", async () => {
    vi.stubGlobal("navigator", {});
    const { a, b } = await twoTabs();
    await Promise.all([a.handle(finish("completed")), b.handle(finish("completed"))]);
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("none when another Capka tab is visible on that conversation, or focused anywhere", async () => {
    const { a } = await twoTabs();
    tabs.B = { visible: true, focus: false };
    await a.handle(finish("completed"));
    expect(FakeNotification.shown).toHaveLength(0);
    tabs.B = { visible: true, focus: true };
    await a.handle(finish("failed", "m2", "c9"));
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("without BroadcastChannel a lone tab still announces", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    expect(FakeNotification.shown).toHaveLength(1);
  });
});

describe("shaping the snippet", () => {
  it("strips markdown, code, links' targets and file paths", () => {
    expect(mod.snippet("# Підсумок\n\n- **Виручка** зросла на [12%](https://x.io)\n```js\nsecret()\n```\nФайл /workspace/out/report.xlsx готовий"))
      .toBe("Підсумок Виручка зросла на 12% Файл готовий");
    expect(mod.snippet("Дивіться `./data/a.csv` і C:\\Users\\me\\x.txt")).toBe("Дивіться і");
  });

  it("caps at 120 characters with an ellipsis", () => {
    const s = mod.snippet("слово ".repeat(60));
    expect(Array.from(s)).toHaveLength(120);
    expect(s.endsWith("…")).toBe(true);
  });
});

describe("permission and settings", () => {
  it("defaults: off, chime and text on; persisted per device; corrupt storage reads as defaults", async () => {
    store.clear();
    expect(mod.readPrefs()).toEqual({ on: false, chime: true, text: true });
    mod.writePrefs({ chime: false });
    vi.resetModules();
    const fresh = await import("@/lib/reply-alerts");
    expect(fresh.readPrefs()).toEqual({ on: false, chime: false, text: true });
    store.set("capka:reply-alerts", "{not json");
    expect(fresh.readPrefs()).toEqual({ on: false, chime: true, text: true });
  });

  it("enabling asks only when undecided, and turns on only when granted", async () => {
    store.clear();
    FakeNotification.permission = "default";
    FakeNotification.requestPermission.mockResolvedValueOnce("granted");
    expect(await mod.enableAlerts()).toBe("granted");
    expect(mod.readPrefs().on).toBe(true);
    FakeNotification.permission = "denied";
    FakeNotification.requestPermission.mockClear();
    expect(await mod.enableAlerts()).toBe("denied");
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(mod.readPrefs().on).toBe(false);
  });

  it("Safari/iOS without Notification: 'unsupported', no throw, stays off", async () => {
    vi.stubGlobal("Notification", undefined);
    expect(mod.permission()).toBe("unsupported");
    expect(await mod.enableAlerts()).toBe("unsupported");
    expect(mod.readPrefs().on).toBe(false);
    await expect(mod.createReplyAlerts(ctx()).handle(finish("completed"))).resolves.toBeUndefined();
  });
});

describe("chime", () => {
  it("never throws without AudioContext, or when its constructor throws", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => { mod.primeChime(); mod.chime(); }).not.toThrow();
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("autoplay"); } });
    expect(() => { mod.primeChime(); mod.chime(); }).not.toThrow();
  });

  it("two soft notes from a running context, only when the tab is not visible", async () => {
    const starts: number[] = [];
    const param = { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
    vi.stubGlobal("AudioContext", class {
      state = "running"; currentTime = 0; destination = {};
      resume = async () => {};
      createOscillator() { return { type: "", frequency: { value: 0 }, connect: (g: unknown) => g, start: (t: number) => starts.push(t), stop: () => {} }; }
      createGain() { return { gain: param, connect: (d: unknown) => d }; }
    });
    mod.primeChime();
    await mod.createReplyAlerts(ctx()).handle(finish("completed"));
    expect(starts).toHaveLength(2);
    tabs.A = { visible: true, focus: false };
    await mod.createReplyAlerts(ctx("c2")).handle(finish("failed", "m5"));
    expect(FakeNotification.shown).toHaveLength(2);
    expect(starts).toHaveLength(2);
  });
});
