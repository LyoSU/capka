import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run main.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "mainconv-user";
const U2 = "mainconv-user-2";

const { requireRole } = vi.hoisted(() => ({ requireRole: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireRole };
});
// No sandbox-controller in CI: the teardown's container kill is not what is under test.
vi.mock("@/lib/sandbox/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sandbox/client")>();
  return { ...actual, destroySession: vi.fn(async () => {}) };
});

/** The backfill half of the migration: every statement after its DDL. */
const BACKFILL = readFileSync(path.join(__dirname, "../../../../drizzle/0083_main_conversation.sql"), "utf8")
  .split("--> statement-breakpoint")
  .filter((s) => /UPDATE chats c SET kind|INSERT INTO chats/.test(s));

run("main conversations", () => {
  let app: {
    pool: typeof import("@/lib/db").pool;
    main: typeof import("../main");
    teardown: typeof import("@/lib/projects/teardown");
    chatRoute: typeof import("@/app/api/chats/[id]/route");
    projectRoute: typeof import("@/app/api/projects/[id]/route");
  };

  async function wipe() {
    const { pool } = app;
    await pool.query(`DELETE FROM chats WHERE user_id = ANY($1)`, [[U, U2]]);
    await pool.query(`DELETE FROM projects WHERE user_id = ANY($1)`, [[U, U2]]);
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U2]);
  }

  beforeAll(async () => {
    app = {
      pool: (await import("@/lib/db")).pool,
      main: await import("../main"),
      teardown: await import("@/lib/projects/teardown"),
      chatRoute: await import("@/app/api/chats/[id]/route"),
      projectRoute: await import("@/app/api/projects/[id]/route"),
    };
    expect(BACKFILL).toHaveLength(3);
    await app.pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'M','mainconv@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
  });
  beforeEach(async () => {
    await wipe();
    requireRole.mockResolvedValue({ userId: U, role: "user", status: "active" });
  });
  afterAll(async () => {
    await wipe();
    await app.pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  const project = async (id: string, userId = U, deleted = false) => {
    await app.pool.query(
      `INSERT INTO projects (id, user_id, name, deleted_at) VALUES ($1,$2,$3,$4)`,
      [id, userId, `Project ${id}`, deleted ? new Date() : null],
    );
  };
  const kindsOf = async (userId: string) =>
    (await app.pool.query(`SELECT id, kind, project_id, title FROM chats WHERE user_id = $1 ORDER BY id`, [userId])).rows;

  it("concurrent first reads create exactly one main per scope", async () => {
    await project("mc-p1");
    const personal = await Promise.all(Array.from({ length: 8 }, () => app.main.ensureMainConversation(U, null)));
    const inProject = await Promise.all(Array.from({ length: 8 }, () => app.main.ensureMainConversation(U, "mc-p1")));
    expect(new Set(personal.map((c) => c!.id)).size).toBe(1);
    expect(new Set(inProject.map((c) => c!.id)).size).toBe(1);
    expect(personal[0]!.id).not.toBe(inProject[0]!.id);
    const rows = await kindsOf(U);
    expect(rows.filter((r) => r.kind === "main")).toHaveLength(2);
  });

  it("creates no main for a tombstoned or someone else's project", async () => {
    await app.pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'N','mainconv2@test.local')`, [U2]);
    await project("mc-gone", U, true);
    await project("mc-theirs", U2);
    expect(await app.main.ensureMainConversation(U, "mc-gone")).toBeNull();
    expect(await app.main.ensureMainConversation(U, "mc-theirs")).toBeNull();
    expect(await kindsOf(U)).toEqual([]);
  });

  it("the CHECK refuses an archived or shared main", async () => {
    const main = await app.main.ensureMainConversation(U, null);
    await expect(app.pool.query(`UPDATE chats SET archived = true WHERE id = $1`, [main!.id])).rejects.toMatchObject({ code: "23514" });
    await expect(app.pool.query(`UPDATE chats SET visibility = 'link' WHERE id = $1`, [main!.id])).rejects.toMatchObject({ code: "23514" });
    await expect(app.pool.query(`UPDATE chats SET kind = 'other' WHERE id = $1`, [main!.id])).rejects.toMatchObject({ code: "23514" });
  });

  it("PATCH and DELETE refuse a main; thinking depth still changes", async () => {
    const main = await app.main.ensureMainConversation(U, null);
    const ctx = { params: Promise.resolve({ id: main!.id }) };
    const patch = (body: unknown) =>
      app.chatRoute.PATCH(new Request("http://x/api/chats/" + main!.id, { method: "PATCH", body: JSON.stringify(body) }), ctx);
    for (const body of [{ title: "x" }, { pinned: true }, { archived: true }, { projectId: null }, { visibility: "link" }]) {
      const res = await patch(body);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("main_conversation_locked");
    }
    expect((await patch({ thinkAmount: "deep" })).status).toBe(200);
    const del = await app.chatRoute.DELETE(new Request("http://x/api/chats/" + main!.id, { method: "DELETE" }), ctx);
    expect(del.status).toBe(409);
    const [row] = (await app.pool.query(`SELECT kind, title, pinned, archived, think_amount FROM chats WHERE id = $1`, [main!.id])).rows;
    expect(row).toEqual({ kind: "main", title: null, pinned: false, archived: false, think_amount: "deep" });
    const got = await app.chatRoute.GET(new Request("http://x/api/chats/" + main!.id), ctx);
    expect((await got.json()).kind).toBe("main");
  });

  it("deleting a project archives its main as a branch named after the project; its branches stay live", async () => {
    await project("mc-del");
    await app.main.ensureMainConversation(U, null);
    const main = await app.main.ensureMainConversation(U, "mc-del");
    await app.pool.query(`INSERT INTO chats (id, user_id, project_id, kind, parent_chat_id) VALUES ('mc-del-br', $1, 'mc-del', 'branch', $2)`, [U, main!.id]);
    const res = await app.projectRoute.DELETE(new Request("http://x/api/projects/mc-del", { method: "DELETE" }), { params: Promise.resolve({ id: "mc-del" }) });
    expect(res.status).toBe(204);
    expect((await app.pool.query(`SELECT 1 FROM projects WHERE id = 'mc-del'`)).rowCount).toBe(0);
    const [row] = (await app.pool.query(`SELECT kind, project_id, title, archived FROM chats WHERE id = $1`, [main!.id])).rows;
    expect(row).toEqual({ kind: "branch", project_id: null, title: "Project mc-del", archived: true });
    const [branch] = (await app.pool.query(`SELECT project_id, archived FROM chats WHERE id = 'mc-del-br'`)).rows;
    expect(branch).toEqual({ project_id: null, archived: false });
  });

  it("teardown also demotes a main that appeared after the tombstone", async () => {
    await project("mc-race");
    await app.main.ensureMainConversation(U, null);
    // A main inserted behind the tombstone, as a request that read the project live would.
    await app.pool.query(`UPDATE projects SET deleted_at = now() WHERE id = 'mc-race'`);
    await app.pool.query(`INSERT INTO chats (id, user_id, project_id, kind) VALUES ('mc-race-main', $1, 'mc-race', 'main')`, [U]);
    await app.teardown.teardownProject({ id: "mc-race", userId: U });
    const [row] = (await app.pool.query(`SELECT kind, project_id, archived FROM chats WHERE id = 'mc-race-main'`)).rows;
    expect(row).toEqual({ kind: "branch", project_id: null, archived: true });
  });

  it("without the demotion the physical delete would be refused (why retireProjectMain exists)", async () => {
    await project("mc-raw");
    await app.main.ensureMainConversation(U, null);
    await app.main.ensureMainConversation(U, "mc-raw");
    await expect(app.pool.query(`DELETE FROM projects WHERE id = 'mc-raw'`)).rejects.toMatchObject({ code: "23505" });
  });

  it("deleting the user cascades through a personal and a project main", async () => {
    await app.pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'N','mainconv2@test.local')`, [U2]);
    await project("mc-u2", U2);
    await app.main.ensureMainConversation(U2, null);
    await app.main.ensureMainConversation(U2, "mc-u2");
    await app.pool.query(`DELETE FROM "user" WHERE id = $1`, [U2]);
    expect((await app.pool.query(`SELECT 1 FROM chats WHERE user_id = $1`, [U2])).rowCount).toBe(0);
  });

  it("backfill: promotes the live Telegram chat, fills the rest, and is a no-op the second time", async () => {
    const c = await app.pool.connect();
    try {
      await c.query("BEGIN");
      // Everything below rolls back: the backfill touches every user in the database.
      await c.query(`INSERT INTO "user" (id, name, email) VALUES
        ('bf-tg','T','bf-tg@test.local'), ('bf-tgproj','P','bf-tgproj@test.local'),
        ('bf-tgarch','A','bf-tgarch@test.local'), ('bf-plain','W','bf-plain@test.local')`);
      await c.query(`INSERT INTO projects (id, user_id, name, deleted_at) VALUES
        ('bf-p-live','bf-tgproj','Live',NULL), ('bf-p-dead','bf-tgproj','Dead',now())`);
      await c.query(`INSERT INTO chats (id, user_id, project_id, title, source, pinned, archived, updated_at) VALUES
        ('bf-tg-old','bf-tg',NULL,'Old','telegram',false,false,now() - interval '2 days'),
        ('bf-tg-live','bf-tg',NULL,'Live one','telegram',true,false,now()),
        ('bf-tgproj-c','bf-tgproj','bf-p-live','In project','telegram',false,false,now()),
        ('bf-tgarch-c','bf-tgarch',NULL,'Archived','telegram',false,true,now()),
        ('bf-plain-c','bf-plain',NULL,'Web','web',false,false,now())`);
      await c.query(`INSERT INTO telegram_links (id, user_id, telegram_user_id, active_chat_id) VALUES
        ('bf-l1','bf-tg',990000001,'bf-tg-live'), ('bf-l2','bf-tgproj',990000002,'bf-tgproj-c'),
        ('bf-l3','bf-tgarch',990000003,'bf-tgarch-c')`);

      const snapshot = async () => (await c.query(
        `SELECT id, user_id, project_id, kind, title, source, pinned FROM chats ORDER BY id`)).rows;
      for (const s of BACKFILL) await c.query(s);
      const once = await snapshot();
      for (const s of BACKFILL) await c.query(s);
      expect(await snapshot()).toEqual(once);

      const mine = once.filter((r) => String(r.user_id).startsWith("bf-"));
      const mains = mine.filter((r) => r.kind === "main");
      // The live Telegram chat IS the main, history kept; the older one stays a branch.
      expect(mains.find((r) => r.user_id === "bf-tg")).toMatchObject({ id: "bf-tg-live", title: "Live one", source: "web", pinned: false });
      expect(mine.find((r) => r.id === "bf-tg-old")).toMatchObject({ kind: "branch" });
      // A project or archived Telegram chat is not promoted: those users get a fresh main.
      expect(mine.find((r) => r.id === "bf-tgproj-c")).toMatchObject({ kind: "branch" });
      expect(mine.find((r) => r.id === "bf-tgarch-c")).toMatchObject({ kind: "branch" });
      for (const u of ["bf-tg", "bf-tgproj", "bf-tgarch", "bf-plain"]) {
        expect(mains.filter((r) => r.user_id === u && r.project_id === null)).toHaveLength(1);
      }
      // One main for the live project, none for the tombstoned one.
      expect(mains.filter((r) => r.project_id === "bf-p-live")).toHaveLength(1);
      expect(mains.filter((r) => r.project_id === "bf-p-dead")).toHaveLength(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
