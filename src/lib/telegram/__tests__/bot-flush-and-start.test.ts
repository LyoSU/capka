import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Two things bot.ts does around the burst collector and the poller, pinned here:
//  - flushes for one Telegram chat run in order: `ingest` reads the active leaf, then
//    spends seconds before inserting under it, so overlapping flushes fork the tree;
//  - a bot.start() that rejects (revoked token, 409, failed getMe) hands the poll
//    lock back and re-campaigns on the retry cadence instead of going dead.
const captured = vi.hoisted(() => ({ onFlush: null as null | ((chatId: number, batch: unknown) => Promise<void>) }));
vi.mock("@/lib/telegram/burst", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telegram/burst")>();
  return {
    ...actual,
    createBurstCollector: (onFlush: (chatId: number, batch: unknown) => Promise<void>) => {
      captured.onFlush = onFlush;
      return { add: vi.fn(), drain: vi.fn(async () => {}), drainAll: vi.fn(async () => {}) };
    },
  };
});

// Every flush starts with ensureUser's link lookup; each one gets a deferred the
// test settles, so the order of lookups IS the order of flushes.
const lookups = vi.hoisted(() => [] as { reject: (e: Error) => void }[]);
const pool = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "innerJoin", "where"]) chain[m] = () => chain;
  chain.limit = () => new Promise((_res, reject) => { lookups.push({ reject }); });
  return { db: { select: () => chain }, pool };
});
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async () => "123:TESTTOKEN"),
  setSetting: vi.fn(async () => {}),
}));
const start = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("grammy", () => {
  class Bot {
    api = { deleteWebhook: vi.fn(async () => {}), setMyCommands: vi.fn(async () => {}) };
    on() { return this; }
    command() { return this; }
    callbackQuery() { return this; }
    catch() { return this; }
    start = start;
    async stop() {}
  }
  class InlineKeyboard { url() { return this; } text() { return this; } }
  return { Bot, InlineKeyboard };
});

import { startBot, stopBot } from "../bot";

const batch = { ctx: { from: { id: 9 }, chat: { id: 7, type: "group" } }, text: "hi", files: [] };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("burst flushes for one Telegram chat", () => {
  beforeEach(() => { lookups.length = 0; });

  it("run one after another, and a failed flush does not block the next", async () => {
    const first = captured.onFlush!(7, batch);
    const second = captured.onFlush!(7, batch);
    await tick();
    expect(lookups).toHaveLength(1); // the second waits for the first

    lookups[0].reject(new Error("db down")); // ingest fails — logged, not rethrown
    await first;
    await tick();
    expect(lookups).toHaveLength(2);

    lookups[1].reject(new Error("db down"));
    await expect(second).resolves.toBeUndefined();
  });

  it("does not hold back a different chat", async () => {
    const a = captured.onFlush!(7, batch);
    const b = captured.onFlush!(8, batch);
    await tick();
    expect(lookups).toHaveLength(2);
    for (const l of lookups) l.reject(new Error("x"));
    await Promise.all([a, b]);
  });
});

describe("a bot.start() that rejects", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => { await stopBot(); vi.useRealTimers(); });

  it("releases the poll lock and campaigns again only after the retry interval", async () => {
    const client = { query: vi.fn(async () => ({ rows: [{ locked: true }] })), on: vi.fn(), release: vi.fn() };
    pool.connect.mockResolvedValue(client);
    start.mockRejectedValue(Object.assign(new Error("401: Unauthorized"), { error_code: 401 }));

    await startBot();
    await vi.advanceTimersByTimeAsync(0);
    // The session holding the advisory lock is ended, not parked in the pool.
    expect(client.release).toHaveBeenCalledWith(true);
    expect(start).toHaveBeenCalledTimes(1);

    // No tight loop on a permanently bad token: the next try waits out the cadence.
    await vi.advanceTimersByTimeAsync(14_000);
    expect(start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
