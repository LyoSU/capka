import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { pool } from "../../db";
import { placeInRunningTurn, readSteers, commitTurnOutcome, STEER_MAX_PER_TURN, type KeptInbox } from "../queue";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run steer.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "steertest-user";
const OTHER = "steertest-other";
const C = "steertest-chat";
const T = "steertest-task";
const R = "steertest-reply";
const W = "steertest-worker";

const msg = (id: string, extra: object = {}) => ({ id, text: `note ${id}`, at: new Date().toISOString(), ...extra });
// Lease NULL keeps reconcileZombies off it; worker_id lets commitTurnOutcome own it.
const insertTask = (status: string, cancel = false) =>
  pool.query(
    `INSERT INTO tasks (id, chat_id, user_id, status, worker_id, cancel_requested) VALUES ($1,$2,$3,$4,$5,$6)`,
    [T, C, U, status, W, cancel],
  );
const path = async () => {
  const { rows } = await pool.query<{ id: string }>(
    `WITH RECURSIVE up AS (
       SELECT m.id, m.parent_id, 0 AS d FROM messages m JOIN chats c ON c.active_leaf_id = m.id WHERE c.id = $1
       UNION ALL SELECT m.id, m.parent_id, up.d + 1 FROM messages m JOIN up ON m.id = up.parent_id
     ) SELECT id FROM up ORDER BY d DESC`, [C]);
  return rows.map((r) => r.id);
};

run("placing a message into a running turn", () => {
  beforeAll(async () => {
    for (const id of [U, OTHER]) {
      await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'S',$2) ON CONFLICT (id) DO NOTHING`, [id, `${id}@test.local`]);
    }
  });
  beforeEach(async () => {
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING`, [C, U]);
    await pool.query(`INSERT INTO messages (id, chat_id, role, content, metadata) VALUES ('steertest-u0', $1, 'user', 'hi', null)`, [C]);
    await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ($2, $1, 'steertest-u0', 'assistant', '', '{"status":"running","parts":[]}')`, [C, R]);
    await pool.query(`UPDATE chats SET active_leaf_id = $2 WHERE id = $1`, [C, R]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM "user" WHERE id = ANY($1)`, [[U, OTHER]]);
  });

  it("folds text into the running turn, oldest first", async () => {
    await insertTask("running");
    expect(await placeInRunningTurn(C, U, msg("s1"))).toEqual({ taskId: T, placement: "steer" });
    expect(await placeInRunningTurn(C, U, msg("s2"))).toEqual({ taskId: T, placement: "steer" });
    expect((await readSteers(T)).map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("a resend of the same id is the same message, not a second one", async () => {
    await insertTask("running");
    await placeInRunningTurn(C, U, msg("s1"));
    expect(await placeInRunningTurn(C, U, msg("s1"))).toEqual({ taskId: T, placement: "steer" });
    expect(await readSteers(T)).toHaveLength(1);
  });

  it("nothing running, someone else's turn, or a stopping turn: a turn of its own", async () => {
    expect(await placeInRunningTurn(C, U, msg("s1"))).toBeNull();
    await insertTask("queued");
    expect(await placeInRunningTurn(C, U, msg("s1"))).toBeNull();
    await pool.query(`UPDATE tasks SET status = 'running' WHERE id = $1`, [T]);
    expect(await placeInRunningTurn(C, OTHER, msg("s1"))).toBeNull();
    await pool.query(`UPDATE tasks SET cancel_requested = true WHERE id = $1`, [T]);
    expect(await placeInRunningTurn(C, U, msg("s1"))).toBeNull();
    expect(await readSteers(T)).toEqual([]);
  });

  it("files and the 11th message wait in the inbox for the next turn, in order", async () => {
    await insertTask("running");
    for (let i = 0; i < STEER_MAX_PER_TURN; i++) await placeInRunningTurn(C, U, msg(`s${i}`));
    expect((await placeInRunningTurn(C, U, msg("over")))?.placement).toBe("next");
    expect((await readSteers(T)).at(-1)).toMatchObject({ id: "over", next: true });
  });

  it("concurrent sends all land", async () => {
    await insertTask("running");
    await Promise.all([1, 2, 3, 4, 5].map((n) => placeInRunningTurn(C, U, msg(`c${n}`))));
    expect((await readSteers(T)).map((s) => s.id).sort()).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("a turn that ends keeps what it never read as the person's own rows, under their ids", async () => {
    await insertTask("running");
    await placeInRunningTurn(C, U, msg("s1"));
    await placeInRunningTurn(C, U, msg("s2", { attachedFiles: [{ name: "a.csv", type: "text/csv" }], replyTo: { messageId: R, quote: "q" } }));
    const inbox: { chatId: string; platform: string; carried: never[]; read: number; kept?: KeptInbox | null } = { chatId: C, platform: "web", carried: [], read: 1 };
    expect(await commitTurnOutcome({ taskId: T, workerId: W, status: "completed", message: { id: R, content: "done", metadata: { status: "completed", parts: [] } }, inbox })).toBe(true);
    expect(inbox.kept).toMatchObject({ ids: ["s2"], activated: true, attachedFiles: [{ name: "a.csv", type: "text/csv" }] });
    expect(await path()).toEqual(["steertest-u0", R, "s2"]);
    const { rows } = await pool.query(`SELECT metadata FROM messages WHERE id = 's2'`);
    expect(rows[0].metadata.replyTo).toEqual({ messageId: R, quote: "q" });
  });

  // Stop with messages pending, then a send right after Stop: the send is its own turn
  // and hangs under the reply first, yet the earlier messages stay ahead of it.
  it("Stop with pending messages, then a send: the order on screen holds", async () => {
    await insertTask("running");
    await placeInRunningTurn(C, U, msg("s1"));
    await pool.query(`UPDATE tasks SET cancel_requested = true WHERE id = $1`, [T]);
    expect(await placeInRunningTurn(C, U, msg("m2"))).toBeNull();
    // What the chat route does for a turn of its own: chained to the leaf (the reply).
    await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content) VALUES ('m2', $1, $2, 'user', 'after stop')`, [C, R]);
    await pool.query(`UPDATE chats SET active_leaf_id = 'm2' WHERE id = $1`, [C]);
    const inbox: { chatId: string; platform: string; carried: never[]; read: number; kept?: KeptInbox | null } = { chatId: C, platform: "web", carried: [], read: 0 };
    await commitTurnOutcome({ taskId: T, workerId: W, status: "cancelled", message: { id: R, content: "", metadata: { status: "cancelled", parts: [] } }, inbox });
    // Not the leaf-taker: m2's own turn answers, and reads s1 on its way.
    expect(inbox.kept).toMatchObject({ ids: ["s1"], activated: false });
    expect(await path()).toEqual(["steertest-u0", R, "s1", "m2"]);
  });
});
