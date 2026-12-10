import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run branch-outcome.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "outcome-test-user";

const { requireSession, requireRole } = vi.hoisted(() => ({ requireSession: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession, requireRole };
});

type Row = { id: string; unread: boolean; lastReply?: string | null; lastErrorCategory?: string | null };

run("branch outcome line and mark-all-read", () => {
  const q = async (sql: string, args: unknown[] = []) => (await import("@/lib/db")).pool.query(sql, args);

  beforeAll(async () => {
    await q(`INSERT INTO "user" (id, name, email) VALUES ($1,'O','outcome@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
  });
  afterAll(async () => {
    await q(`DELETE FROM chats WHERE user_id = $1`, [U]);
    await q(`DELETE FROM "user" WHERE id = $1`, [U]);
  });
  beforeEach(async () => {
    await q(`DELETE FROM chats WHERE user_id = $1`, [U]);
    const s = { userId: U, role: "user", status: "active" };
    requireSession.mockReset().mockResolvedValue(s);
    requireRole.mockReset().mockResolvedValue(s);
  });

  const chat = (id: string, kind = "branch") => q(`INSERT INTO chats (id, user_id, title, kind) VALUES ($1,$2,'Звіт',$3)`, [id, U, kind]);
  const msg = (id: string, chatId: string, content: string, meta: object | null, secondsAgo: number) =>
    q(`INSERT INTO messages (id, chat_id, role, content, metadata, created_at) VALUES ($1,$2,'assistant',$3,$4, now() - ($5 || ' seconds')::interval)`,
      [id, chatId, content, meta && JSON.stringify(meta), String(secondsAgo)]);
  const list = async (query = ""): Promise<Row[]> => {
    const { GET } = await import("../route");
    return (await GET(new Request(`http://x/api/chats${query}`))).json();
  };
  const read = async (body: object) => {
    const { POST } = await import("../read/route");
    return POST(new Request("http://x/api/chats/read", { method: "POST", body: JSON.stringify(body) }));
  };

  it("a branch carries its last non-empty reply; a failed one its category, never the stored sentence", async () => {
    await chat("o-done");
    await msg("o-done-1", "o-done", "Перша", null, 30);
    await msg("o-done-2", "o-done", "Друга відповідь", null, 20);
    await msg("o-done-3", "o-done", "", null, 10);
    await chat("o-fail");
    await msg("o-fail-1", "o-fail", "частково", { status: "failed", error: "The AI model stopped responding.", errorCategory: "provider_unresponsive" }, 5);
    await chat("o-old");
    await msg("o-old-1", "o-old", "", { status: "failed", error: "Something went wrong." }, 5);
    const rows = await list();
    expect(rows.find((r) => r.id === "o-done")?.lastReply).toBe("Друга відповідь");
    const failed = rows.find((r) => r.id === "o-fail");
    expect(failed?.lastReply).toBeNull();
    expect(failed?.lastErrorCategory).toBe("provider_unresponsive");
    expect(JSON.stringify(rows)).not.toContain("stopped responding");
    expect(rows.find((r) => r.id === "o-old")?.lastErrorCategory).toBe("unknown");
  });

  it("the outcome is the reply as drawn: after the last step, tables skipped", async () => {
    await chat("o-steps");
    await msg("o-steps-1", "o-steps", "Передаю це окремій гілці.\n\n| Канал | Виручка |\n|---|---|\n| Сайт | 1 |\n\nГотово: сайт попереду.", {
      status: "completed",
      parts: [
        { type: "text", text: "Передаю це окремій гілці." },
        { type: "tool-call", id: "c1", name: "start_branch", input: { big: "x".repeat(100000) } },
        { type: "tool-result", id: "c1", name: "start_branch", output: "ok" },
        { type: "text", text: "| Канал | Виручка |\n|---|---|\n| Сайт | 1 |\n\nГотово: сайт попереду.\n\n<replies>Так|Ні</replies>" },
      ],
    }, 5);
    expect((await list()).find((r) => r.id === "o-steps")?.lastReply).toBe("Готово: сайт попереду.");
  });

  it("a main keeps its nav line only with mains=all", async () => {
    await chat("o-main", "main");
    await msg("o-main-1", "o-main", "Головна", null, 5);
    const rows = await list("?attention=true&mains=all");
    expect(rows.find((r) => r.id === "o-main")?.lastReply).toBe("Головна");
    expect((await list("?attention=true")).find((r) => r.id === "o-main")).toBeUndefined();
  });

  it("marks many read and the undo puts each lastReadAt back", async () => {
    await chat("o-a");
    await chat("o-b");
    await msg("o-a-1", "o-a", "a", null, 5);
    await msg("o-b-1", "o-b", "b", null, 5);
    await q(`UPDATE chats SET last_read_at = now() - interval '1 hour' WHERE id = 'o-b'`);
    const before = (await q(`SELECT id, last_read_at FROM chats WHERE user_id = $1 ORDER BY id`, [U])).rows;
    expect((await list()).every((r) => r.unread)).toBe(true);

    const res = await read({ ids: ["o-a", "o-b", "someone-elses"] });
    const { previous } = await res.json();
    expect(Object.keys(previous).sort()).toEqual(["o-a", "o-b"]);
    expect(previous["o-a"]).toBeNull();
    expect((await list()).some((r) => r.unread)).toBe(false);

    expect((await read({ restore: previous })).status).toBe(204);
    expect((await q(`SELECT id, last_read_at FROM chats WHERE user_id = $1 ORDER BY id`, [U])).rows).toEqual(before);
    expect((await list()).every((r) => r.unread)).toBe(true);
  });
});
