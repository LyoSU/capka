import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run counts.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "proj-counts-user";
const P = "proj-counts-p";
// A UTC wall-clock instant, as every timestamp column stores it.
const AT = "2026-01-01 10:00:00";

const { requireSession, requireAdmin } = vi.hoisted(() => ({ requireSession: vi.fn(), requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession, requireAdmin };
});

// The list route once rendered its correlated `projects.id` bare, which bound to the
// chats row inside the subquery and reported 0 branches for every project; and the
// raw max() timestamps reached the browser without a zone, read there as local time.
run("project and person activity figures", () => {
  beforeAll(async () => {
    const { pool } = await import("@/lib/db");
    requireSession.mockResolvedValue({ userId: U, role: "user", status: "active" });
    requireAdmin.mockResolvedValue({ userId: "proj-counts-admin", role: "admin", status: "active" });
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'C','proj-counts@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO projects (id, user_id, name) VALUES ($1,$2,'P')`, [P, U]);
    await pool.query(
      `INSERT INTO chats (id, user_id, project_id, kind, archived, updated_at) VALUES
         ('pc-main',$1,$2,'main',false,$3), ('pc-b1',$1,$2,'branch',false,$3),
         ('pc-b2',$1,$2,'branch',false,$3), ('pc-b3',$1,$2,'branch',false,$3),
         ('pc-arch',$1,$2,'branch',true,$3)`,
      [U, P, AT],
    );
    await pool.query(`INSERT INTO "session" (id, user_id, token, expires_at, updated_at) VALUES ('pc-s',$1,'pc-tok',now() + interval '1 day',$2)`, [U, AT]);
  });
  afterAll(async () => {
    const { pool } = await import("@/lib/db");
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("GET /api/projects counts the live branches, not the main or an archived one", async () => {
    const { GET } = await import("@/app/api/projects/route");
    const rows = (await (await GET()).json()) as { id: string; chatCount: number; lastChatAt: string }[];
    expect(rows.find((r) => r.id === P)).toMatchObject({ chatCount: 3, lastChatAt: "2026-01-01T10:00:00.000Z" });
  });

  it("GET /api/projects/[id] agrees", async () => {
    const { GET } = await import("@/app/api/projects/[id]/route");
    const res = await GET(new Request(`http://x/api/projects/${P}`), { params: Promise.resolve({ id: P }) });
    expect(await res.json()).toMatchObject({ chatCount: 3, lastChatAt: "2026-01-01T10:00:00.000Z" });
  });

  it("GET /api/admin/users reports last activity as an instant, in the list and the detail", async () => {
    const { GET } = await import("@/app/api/admin/users/route");
    const list = (await (await GET(new Request("http://x/api/admin/users"))).json()) as { users: { id: string; lastActivityAt: string }[] };
    expect(list.users.find((u) => u.id === U)?.lastActivityAt).toBe("2026-01-01T10:00:00.000Z");
    const detail = await (await GET(new Request(`http://x/api/admin/users?detail=${U}`))).json();
    expect(detail.workload).toEqual({ chats: 3, projects: 1, lastChatAt: "2026-01-01T10:00:00.000Z" });
  });
});
