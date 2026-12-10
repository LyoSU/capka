import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run usage-scope.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const { requireAdmin } = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireAdmin };
});

const SHARED = "usage-scope-shared";
const OWN = "usage-scope-own";

// The report's reply counts must describe the same population as its money: a person
// on their own key, whose failures never reached a provider, used to show up as the
// shared key's failures.
run("GET /api/admin/usage — counts follow the key scope like the money", () => {
  const get = async (scope: string) => {
    const { GET } = await import("@/app/api/admin/usage/route");
    const res = await GET(new Request(`http://localhost/api/admin/usage?scope=${scope}&days=30`));
    expect(res.status).toBe(200);
    return res.json();
  };

  beforeAll(async () => {
    const { pool } = await import("@/lib/db");
    requireAdmin.mockResolvedValue({ userId: OWN, role: "admin", status: "active" });
    for (const u of [SHARED, OWN]) {
      await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,$1,$1 || '@test.local') ON CONFLICT (id) DO NOTHING`, [u]);
      await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2)`, [`${u}-chat`, u]);
    }
    let n = 0;
    const turn = async (user: string, status: string, key: boolean | null, cost = 0.0011) => {
      const id = `${user}-m${n++}`;
      await pool.query(
        `INSERT INTO messages (id, chat_id, role, content, metadata) VALUES ($1,$2,'assistant','',$3)`,
        [id, `${user}-chat`, JSON.stringify({ status, taskId: `${id}-task` })],
      );
      // null: the turn never reached a provider, so it has no settled usage at all.
      if (key != null) {
        await pool.query(
          `INSERT INTO usage (id, user_id, task_id, provider, model, cost_usd, on_shared_key) VALUES ($1,$2,$3,'p','m',$4,$5)`,
          [`${id}-u`, user, `${id}-task`, cost, key],
        );
      }
    };
    await turn(SHARED, "completed", true);
    await turn(SHARED, "completed", true);
    await turn(OWN, "completed", false, 0.2);
    await turn(OWN, "completed", null);
    await turn(OWN, "failed", null);
    await turn(OWN, "failed", null);
  });
  afterAll(async () => {
    const { pool } = await import("@/lib/db");
    await pool.query(`DELETE FROM usage WHERE user_id = ANY($1)`, [[SHARED, OWN]]);
    await pool.query(`DELETE FROM messages WHERE chat_id = ANY($1)`, [[`${SHARED}-chat`, `${OWN}-chat`]]);
    await pool.query(`DELETE FROM chats WHERE id = ANY($1)`, [[`${SHARED}-chat`, `${OWN}-chat`]]);
    await pool.query(`DELETE FROM "user" WHERE id = ANY($1)`, [[SHARED, OWN]]);
  });

  it("the shared view counts only the shared key's replies", async () => {
    const d = await get("shared");
    expect(d.turns).toEqual({ completed: 2, failed: 0, cancelled: 0 });
    expect(d.totals.cost).toBeCloseTo(0.0022, 6);
    expect(d.activeMembers).toBe(1);
  });

  it("the own-key view counts only its own, and replies that cost nothing are on neither bill", async () => {
    const d = await get("own");
    expect(d.turns).toEqual({ completed: 1, failed: 0, cancelled: 0 });
    expect(d.totals.cost).toBeCloseTo(0.2, 6);
  });
});
