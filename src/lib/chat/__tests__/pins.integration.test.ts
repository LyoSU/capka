import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { listPins, setPin } from "@/lib/chat/pins";
import { PIN_LIMIT } from "@/lib/chat/pin-snippet";

/**
 * The pin limit counts what the bar lists: the shown branch's pins. Pins left on a
 * version the person moved off (an edit, a regenerate) neither show nor count, and
 * count again once that version is shown.
 */
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "pins-user";
const C = "pins-chat";
// u0 a0 … u(N-1) a(N-1) in one line, and an older version of a(N-1) beside the last.
const N = PIN_LIMIT;
const ids = Array.from({ length: N }, (_, i) => [`pins-u${i}`, `pins-a${i}`]).flat();
const leaf = ids[ids.length - 1];
const old = "pins-old";

run("pin limit", () => {
  const clear = async () => {
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C]);
  };
  const leafTo = (id: string) => pool.query(`UPDATE chats SET active_leaf_id = $2 WHERE id = $1`, [C, id]);

  beforeAll(async () => {
    await clear();
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','pins@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id, kind) VALUES ($1,$2,'main')`, [C, U]);
    const rows = [...ids.map((id, i) => [id, i ? ids[i - 1] : null, i % 2 ? "assistant" : "user"]), [old, ids[ids.length - 2], "assistant"]];
    await pool.query(
      `INSERT INTO messages (id, chat_id, parent_id, role, content, created_at)
       SELECT id, $1, parent, role, 'text of ' || id, now() - make_interval(secs => 1000 - ord)
       FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS t(id, parent, role, ord)`,
      [C, rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])],
    );
  });

  afterAll(clear);

  it("counts only the shown branch's pins, as the bar lists them", async () => {
    // The older version shown: pin it and N-2 rows of the shared line (N-1 in all).
    await leafTo(old);
    await setPin(C, old, true);
    for (const id of ids.slice(0, N - 2)) await setPin(C, id, true);
    expect(await listPins(C, old)).toHaveLength(N - 1);

    // The newer version shown: the old one's pin is off the bar, so one more fits.
    await leafTo(leaf);
    expect(await listPins(C, leaf)).toHaveLength(N - 2);
    await setPin(C, leaf, true);
    await setPin(C, ids[N - 2], true);
    expect(await listPins(C, leaf)).toHaveLength(N);
    await expect(setPin(C, ids[N - 1], true)).rejects.toMatchObject({ code: "PIN_LIMIT" });
    // Pinning one already pinned is not one more.
    await setPin(C, leaf, true);

    // Back on the old version, its pin is there again, beside the shared ones.
    expect((await listPins(C, old)).map((p) => p.id)).toContain(old);
  });
});

run("pinned reply snippet", () => {
  const C2 = "pins-shown-chat";
  const clear = async () => {
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C2]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C2]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C2]);
  };
  beforeAll(async () => {
    await clear();
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','pins@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id, kind) VALUES ($1,$2,'main')`, [C2, U]);
    const parts = [{ type: "text", text: "Створюю файл…" }, { type: "tool-call", id: "t1", name: "write_file", input: {} }, { type: "text", text: "Звіт готовий.\n<replies>Дякую|Ще</replies>" }];
    await pool.query(
      `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata, pinned_at) VALUES ($1,$2,NULL,'assistant',$3,$4,now())`,
      ["pins-shown-a", C2, "Створюю файл…\n\nЗвіт готовий.\n<replies>Дякую|Ще</replies>", JSON.stringify({ status: "completed", parts })],
    );
    await pool.query(`UPDATE chats SET active_leaf_id = 'pins-shown-a' WHERE id = $1`, [C2]);
  });
  afterAll(clear);

  it("is the reply the web draws: the words after the last step, no replies line", async () => {
    // Before: "Створюю файл… Звіт готовий." — the sentence on the way led the pin.
    expect((await listPins(C2, "pins-shown-a")).map((p) => p.text)).toEqual(["Звіт готовий."]);
  });
});
