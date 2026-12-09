import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run main-sync.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "main-sync-user";
const TG = 990_200_001;
const MAIN = "main-sync-main";
const BRANCH = "main-sync-branch";

const { requireRole, resolveUserModelInfo, reserveBudget, releaseHold, enqueueTask, publishTaskEvent, flush } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  resolveUserModelInfo: vi.fn(),
  reserveBudget: vi.fn(),
  releaseHold: vi.fn(),
  enqueueTask: vi.fn(),
  publishTaskEvent: vi.fn(),
  flush: { fn: undefined as undefined | ((chatId: number, batch: unknown) => Promise<void>) },
}));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), requireRole }));
vi.mock("@/lib/providers/resolve", () => ({ resolveUserModelInfo }));
vi.mock("@/lib/billing/limits", () => ({ reserveBudget, releaseHold }));
// No task row is written: a live worker on the same database would claim it.
vi.mock("@/lib/tasks/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks/queue")>()),
  enqueueTask,
}));
vi.mock("@/lib/rate-limit", () => ({ take: () => ({ ok: true }) }));
vi.mock("@/lib/tasks/events", () => ({ publishTaskEvent }));
// The burst collector is the only way into the bot's `ingest`; capture its flush.
vi.mock("@/lib/telegram/burst", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telegram/burst")>()),
  createBurstCollector: (cb: (chatId: number, batch: unknown) => Promise<void>) => {
    flush.fn = cb;
    return { add: vi.fn(), drain: vi.fn(async () => {}), drainAll: vi.fn(async () => {}) };
  },
}));

import { pool } from "@/lib/db";
import { POST } from "@/app/api/chat/route";
import "@/lib/telegram/bot";
import { mainConversationOrigin } from "@/lib/tasks/runner";

/**
 * The web page and the Telegram DM write ONE main conversation. Two sends at nearly the
 * same moment both read the same leaf before saving; each must chain onto the other,
 * never become two versions of one parent with one hidden behind "1/2".
 */
run("one main conversation, two windows", () => {
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const web = (userMessageId: string, extra: Record<string, unknown> = {}) =>
    POST(new Request("http://x/api/chat", { method: "POST", body: JSON.stringify({ chatId: MAIN, userMessage: userMessageId, userMessageId, ...extra }) }));
  const telegram = (text: string) => flush.fn!(TG, {
    ctx: {
      chat: { id: TG, type: "private" }, from: { id: TG, language_code: "en" }, message: { message_id: 1 },
      replyWithChatAction: vi.fn(async () => {}), replyWithRichMessage: vi.fn(async () => {}),
    },
    text, files: [],
  });

  // Backends waiting on `holder`, directly or behind another waiter (a second waiter on
  // a row queues behind the first, which is the one pg_blocking_pids names).
  const waitingOn = async (holder: { query: typeof pool.query }) => {
    const [{ pid }] = (await holder.query("SELECT pg_backend_pid() AS pid")).rows;
    const [{ n }] = await q(`
      WITH RECURSIVE w(pid) AS (
        SELECT $1::int
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN w ON pg_blocking_pids(a.pid) @> ARRAY[w.pid]
      ) SELECT count(*)::int - 1 AS n FROM w`, [pid]);
    return n as number;
  };

  // Hold the chat row's lock while both sends start, and release it only once both are
  // waiting on it: each has then read the old leaf, which is exactly the race.
  async function race(...sends: (() => Promise<unknown>)[]) {
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM chats WHERE id = $1 FOR UPDATE", [MAIN]);
      const results = Promise.all(sends.map((s) => s()));
      await vi.waitFor(async () => expect(await waitingOn(holder)).toBe(sends.length), { timeout: 10_000, interval: 20 });
      await holder.query("COMMIT");
      return await results;
    } finally {
      holder.release();
    }
  }
  const children = async (parent: string) =>
    (await q(`SELECT id FROM messages WHERE chat_id = $1 AND parent_id = $2`, [MAIN, parent])).map((r) => r.id as string);

  const clean = async () => {
    await q(`DELETE FROM telegram_links WHERE user_id = $1`, [U]);
    await q(`UPDATE chats SET active_leaf_id = NULL WHERE user_id = $1`, [U]);
    await q(`DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE user_id = $1)`, [U]);
    await q(`DELETE FROM chats WHERE user_id = $1`, [U]);
    await q(`UPDATE "user" SET locale = NULL WHERE id = $1`, [U]);
  };
  beforeAll(async () => {
    await q(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','main-sync@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
  });
  afterAll(async () => {
    await clean();
    await q(`DELETE FROM "user" WHERE id = $1`, [U]);
  });
  beforeEach(async () => {
    await clean();
    await q(`INSERT INTO chats (id, user_id, kind) VALUES ($1, $2, 'main'), ($3, $2, 'branch')`, [MAIN, U, BRANCH]);
    await q(`INSERT INTO messages (id, chat_id, parent_id, role, content) VALUES
      ('ms-u0', $1, NULL, 'user', 'hi'), ('ms-a0', $1, 'ms-u0', 'assistant', 'hello')`, [MAIN]);
    await q(`UPDATE chats SET active_leaf_id = 'ms-a0' WHERE id = $1`, [MAIN]);
    await q(`INSERT INTO telegram_links (id, user_id, telegram_user_id, active_chat_id) VALUES ('ms-link', $1, $2, $3)`, [U, TG, MAIN]);

    requireRole.mockReset().mockResolvedValue({ userId: U, status: "active", role: "user" });
    resolveUserModelInfo.mockReset().mockResolvedValue({ isShared: false, modelId: "m1", provider: "openai" });
    reserveBudget.mockReset().mockResolvedValue({ allowed: true });
    releaseHold.mockReset().mockResolvedValue(undefined);
    enqueueTask.mockReset().mockImplementation(async (t: { id: string }) => ({ id: t.id, created: true }));
    publishTaskEvent.mockReset().mockResolvedValue(undefined);
  });

  it("chains two simultaneous web sends instead of making them versions of one reply", async () => {
    const [a, b] = await race(() => web("ms-w1"), () => web("ms-w2"));
    expect([(a as Response).status, (b as Response).status]).toEqual([200, 200]);

    const [first] = await children("ms-a0");
    expect(await children("ms-a0")).toHaveLength(1);
    const second = first === "ms-w1" ? "ms-w2" : "ms-w1";
    expect(await children(first)).toEqual([second]);
    expect((await q(`SELECT active_leaf_id FROM chats WHERE id = $1`, [MAIN]))[0].active_leaf_id).toBe(second);
  });

  it("chains a web send and a Telegram message sent at the same moment", async () => {
    await race(() => web("ms-w1"), () => telegram("from the phone"));

    expect(await children("ms-a0")).toHaveLength(1);
    const [first] = await children("ms-a0");
    const [second] = await children(first);
    expect(second).toBeDefined();
    const platforms = (await q(`SELECT platform FROM messages WHERE id = ANY($1) ORDER BY platform`, [[first, second]])).map((r) => r.platform);
    expect(platforms).toEqual(["telegram", "web"]);
    expect((await q(`SELECT active_leaf_id FROM chats WHERE id = $1`, [MAIN]))[0].active_leaf_id).toBe(second);
  });

  it("settles a card the moved leaf waits on, though the send read the leaf before it", async () => {
    // A reply waiting on an approval lands between the send's read and its save.
    await q(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ('ms-a1', $1, 'ms-a0', 'assistant', '', $2::jsonb)`, [
      MAIN, JSON.stringify({ status: "awaiting_approval", parts: [{ type: "tool-call", id: "c1", name: "manage", input: {}, approval: { id: "ap1" } }] }),
    ]);
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM chats WHERE id = $1 FOR UPDATE", [MAIN]);
      const sent = web("ms-w1");
      await vi.waitFor(async () => expect(await waitingOn(holder)).toBe(1), { timeout: 10_000, interval: 20 });
      await holder.query("UPDATE chats SET active_leaf_id = 'ms-a1' WHERE id = $1", [MAIN]);
      await holder.query("COMMIT");
      expect((await sent).status).toBe(200);
    } finally {
      holder.release();
    }
    expect(await children("ms-a1")).toEqual(["ms-w1"]);
    expect((await q(`SELECT metadata->>'status' AS s FROM messages WHERE id = 'ms-a1'`))[0].s).toBe("completed");
  });

  // A turn starting the moment the message commits answers it and absorbs the queued
  // task for it; a task enqueued only after that commit found nothing to absorb it and
  // answered the same message again, as a sibling reply.
  it("enqueues each message's turn before the message is visible to a starting turn", async () => {
    const visibleAtEnqueue: number[] = [];
    enqueueTask.mockImplementation(async (t: { id: string; payload: { replyParentId: string } }) => {
      visibleAtEnqueue.push((await q(`SELECT 1 FROM messages WHERE id = $1`, [t.payload.replyParentId])).length);
      return { id: t.id, created: true };
    });
    expect((await web("ms-w1")).status).toBe(200);
    await telegram("from the phone");
    expect(visibleAtEnqueue).toEqual([0, 0]);
  });

  it("records the browser's language for someone who never picked one, and only then", async () => {
    const send = (id: string, lang: string) =>
      POST(new Request("http://x/api/chat", { method: "POST", headers: { "accept-language": lang }, body: JSON.stringify({ chatId: MAIN, userMessage: id, userMessageId: id }) }));
    expect((await send("ms-l1", "uk-UA,uk;q=0.9,en;q=0.8")).status).toBe(200);
    expect((await q(`SELECT locale FROM "user" WHERE id = $1`, [U]))[0].locale).toBe("uk");
    // A choice already made, in the switcher or by this, is not overwritten.
    expect((await send("ms-l2", "en-US")).status).toBe(200);
    expect((await q(`SELECT locale FROM "user" WHERE id = $1`, [U]))[0].locale).toBe("uk");
  });

  it("keeps an edit on the parent it names", async () => {
    expect((await web("ms-e1", { parentId: null })).status).toBe(200);
    expect((await q(`SELECT parent_id FROM messages WHERE id = 'ms-e1'`))[0].parent_id).toBeNull();
    expect((await q(`SELECT count(*)::int AS n FROM messages WHERE chat_id = $1 AND parent_id IS NULL`, [MAIN]))[0].n).toBe(2);
  });

  it("leaves the chat where it is when a send is retried after the conversation went on", async () => {
    expect((await web("ms-w1")).status).toBe(200);
    // Its reply, now waiting on an approval.
    await q(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ('ms-a1', $1, 'ms-w1', 'assistant', '', $2::jsonb)`, [
      MAIN, JSON.stringify({ status: "awaiting_approval", parts: [{ type: "tool-call", id: "c1", name: "manage", input: {}, approval: { id: "ap1" } }] }),
    ]);
    await q(`UPDATE chats SET active_leaf_id = 'ms-a1' WHERE id = $1`, [MAIN]);
    // The same send again (a resend after a lost response).
    expect((await web("ms-w1")).status).toBe(200);
    expect((await q(`SELECT active_leaf_id FROM chats WHERE id = $1`, [MAIN]))[0].active_leaf_id).toBe("ms-a1");
    // The retry went past nothing, so it settled nothing.
    expect((await q(`SELECT metadata->>'status' AS s FROM messages WHERE id = 'ms-a1'`))[0].s).toBe("awaiting_approval");
  });

  it("reaches Telegram only for the main conversation the link is pinned to", async () => {
    expect(await mainConversationOrigin(MAIN, U)).toEqual({ platform: "telegram", telegramChatId: TG, locale: undefined, promptsOnly: true });
    // A branch is not the conversation the phone shows.
    await q(`UPDATE telegram_links SET active_chat_id = $1 WHERE user_id = $2`, [BRANCH, U]);
    expect(await mainConversationOrigin(BRANCH, U)).toBeUndefined();
    expect(await mainConversationOrigin(MAIN, U)).toBeUndefined();
    // Nor someone else's link.
    await q(`UPDATE telegram_links SET active_chat_id = $1 WHERE user_id = $2`, [MAIN, U]);
    expect(await mainConversationOrigin(MAIN, "someone-else")).toBeUndefined();
  });

  it("keeps a web turn's prompts off Telegram when the person switched copying off", async () => {
    await q(`INSERT INTO settings (key, value) VALUES ($1, 'true')`, [`telegram_prompts_off:${U}`]);
    try {
      expect(await mainConversationOrigin(MAIN, U)).toBeUndefined();
      // A reply to a message typed in Telegram still goes back there.
      expect(await mainConversationOrigin(MAIN, U, true)).toMatchObject({ telegramChatId: TG, promptsOnly: false });
    } finally {
      await q(`DELETE FROM settings WHERE key = $1`, [`telegram_prompts_off:${U}`]);
    }
    expect(await mainConversationOrigin(MAIN, U)).toMatchObject({ promptsOnly: true });
  });

  it("another person's off switch leaves this person's prompts on", async () => {
    await q(`INSERT INTO settings (key, value) VALUES ($1, 'true')`, [`telegram_prompts_off:someone-else`]);
    try {
      expect(await mainConversationOrigin(MAIN, U)).toMatchObject({ telegramChatId: TG, promptsOnly: true });
    } finally {
      await q(`DELETE FROM settings WHERE key = $1`, [`telegram_prompts_off:someone-else`]);
    }
  });
});
