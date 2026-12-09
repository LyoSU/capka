import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { pool } from "../db";
import { provisionTelegramUser, unlinkTelegramIdentity } from "../auth";
import { getSetting, setSetting } from "../settings";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run telegram-provision.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

// Test ids in a high range that won't collide with real Telegram accounts.
const IDS = [990_000_001, 990_000_002, 990_000_003, 990_000_004, 990_000_005, 990_000_006];

async function cleanup() {
  await pool.query(`DELETE FROM account WHERE provider_id = 'telegram' AND account_id = ANY($1)`, [IDS.map(String)]);
  await pool.query(`DELETE FROM telegram_links WHERE telegram_user_id = ANY($1)`, [IDS]);
  await pool.query(`DELETE FROM "user" WHERE email LIKE 'tg99000%@telegram.local'`);
}

async function accountCount(id: number) {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM account WHERE provider_id = 'telegram' AND account_id = $1`,
    [String(id)],
  );
  return Number(rows[0].n);
}
async function linkCount(id: number) {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM telegram_links WHERE telegram_user_id = $1`,
    [id],
  );
  return Number(rows[0].n);
}

run("provisionTelegramUser", () => {
  let origMode: string | null;
  let origSetup: string | null;

  beforeAll(async () => {
    origMode = await getSetting("registration_mode");
    origSetup = await getSetting("setup_complete");
    await cleanup();
  });
  afterAll(async () => {
    await cleanup();
    if (origMode !== null) await setSetting("registration_mode", origMode);
    if (origSetup !== null) await setSetting("setup_complete", origSetup);
  });
  beforeEach(async () => {
    await cleanup();
    await setSetting("setup_complete", "true");
  });

  it("open: creates one active user with exactly one account + link, and is idempotent", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[0];
    const first = await provisionTelegramUser(id, { name: "Alice", username: "alice" });
    expect(first).toMatchObject({ status: "active" });
    if ("refused" in first) throw new Error("unexpected refusal");
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);

    // Second contact resolves the SAME user, never a duplicate account.
    const second = await provisionTelegramUser(id, { name: "Alice", username: "alice2" });
    expect(second).toEqual({ userId: first.userId, status: "active" });
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);
  });

  it("approval: parks the new account as pending", async () => {
    await setSetting("registration_mode", "approval");
    const r = await provisionTelegramUser(IDS[1], { name: "Bob", username: null });
    expect(r).toMatchObject({ status: "pending" });
  });

  it("closed: refuses and creates nothing", async () => {
    await setSetting("registration_mode", "closed");
    const id = IDS[2];
    const r = await provisionTelegramUser(id, { name: "Carol", username: null });
    expect(r).toEqual({ refused: "closed" });
    expect(await accountCount(id)).toBe(0);
    expect(await linkCount(id)).toBe(0);
  });

  it("setup incomplete: refuses even in open mode", async () => {
    await setSetting("setup_complete", "false");
    await setSetting("registration_mode", "open");
    const id = IDS[3];
    const r = await provisionTelegramUser(id, { name: "Dave", username: null });
    expect(r).toEqual({ refused: "setup_incomplete" });
    expect(await accountCount(id)).toBe(0);
  });

  it("concurrent first contacts create exactly one user/account/link (advisory lock)", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[4];
    const [a, b] = await Promise.all([
      provisionTelegramUser(id, { name: "Eve", username: "eve" }),
      provisionTelegramUser(id, { name: "Eve", username: "eve" }),
    ]);
    if ("refused" in a || "refused" in b) throw new Error("unexpected refusal under race");
    expect(a.userId).toBe(b.userId);
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);
  });

  it("heals an orphaned user (email row exists, no account) without duplicating it, preserving its status", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[5];
    const email = `tg${id}@telegram.local`;
    const orphanId = `heal-orphan-${id}`;
    // A user row with the synthetic email but NO account/link (a half-finished
    // signup). Park it as pending to prove provisioning reports the ROW's status,
    // not the fresh "open → active" decision.
    await pool.query(`INSERT INTO "user" (id, name, email, role, status) VALUES ($1, 'Orphan', $2, 'user', 'pending')`, [orphanId, email]);
    expect(await accountCount(id)).toBe(0);

    const r = await provisionTelegramUser(id, { name: "Orphan", username: null });
    expect(r).toEqual({ userId: orphanId, status: "pending" });
    // No duplicate user minted for the same synthetic email; account + link attached.
    const { rows } = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM "user" WHERE email = $1`, [email]);
    expect(Number(rows[0].n)).toBe(1);
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);
  });

  it("refuses to heal a synthetic-email row that already signs in another way", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[5];
    const email = `tg${id}@telegram.local`;
    const squatId = `heal-squat-${id}`;
    // A row holding the synthetic email but carrying a password: whoever made it
    // can sign in to it, so binding the Telegram id there would hand them the
    // Telegram user's account.
    await pool.query(`INSERT INTO "user" (id, name, email, role, status) VALUES ($1, 'Squat', $2, 'user', 'active')`, [squatId, email]);
    await pool.query(
      `INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES ($1, $2, 'credential', $2, 'hash')`,
      [`cred-${squatId}`, squatId],
    );

    const r = await provisionTelegramUser(id, { name: "Victim", username: null });
    expect(r).toEqual({ refused: "conflict" });
    expect(await accountCount(id)).toBe(0);
    expect(await linkCount(id)).toBe(0);
  });

  it("treats a concurrent web sign-in's own Telegram account as known, not a conflict", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[5];
    const email = `tg${id}@telegram.local`;
    const webId = `web-race-${id}`;
    // The web OIDC sign-in writes user + telegram account in one transaction. Hold it
    // open so provisioning's account lookup misses and its insert waits on the email.
    const web = await pool.connect();
    try {
      await web.query("BEGIN");
      await web.query(`INSERT INTO "user" (id, name, email, role, status) VALUES ($1, 'Web', $2, 'user', 'active')`, [webId, email]);
      await web.query(`INSERT INTO account (id, account_id, provider_id, user_id) VALUES ($1, $2, 'telegram', $3)`, [
        `acc-${webId}`,
        String(id),
        webId,
      ]);
      const { rows: [{ pid }] } = await web.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      const pending = provisionTelegramUser(id, { name: "Web", username: "web" });
      await vi.waitFor(
        async () => {
          // Provisioning's insert, blocked by THIS transaction: another file's lock wait on
          // the same database must neither satisfy the probe early nor push the count to 2.
          const { rows } = await pool.query(
            `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE 'insert into "user"%'`,
            [pid],
          );
          expect(rows.length).toBeGreaterThanOrEqual(1);
        },
        // Reaching that insert takes a transaction, an advisory lock and three reads, which
        // under a loaded host took longer than 5s once. The wait is a budget, not a race:
        // nothing commits until the probe sees the insert blocked.
        { timeout: 15_000, interval: 20 },
      );
      await web.query("COMMIT");

      expect(await pending).toEqual({ userId: webId, status: "active" });
    } finally {
      await web.query("ROLLBACK").catch(() => {});
      web.release();
    }
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);
  }, 30_000);

  it("unlink revokes BOTH the delivery link and the login identity (account row)", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[0];
    const provisioned = await provisionTelegramUser(id, { name: "Alice", username: "alice" });
    if ("refused" in provisioned) throw new Error("unexpected refusal");
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);

    await unlinkTelegramIdentity(provisioned.userId);

    // The Telegram login identity must be gone too — not just the delivery link —
    // so the old Telegram account can no longer sign in as this user.
    expect(await accountCount(id)).toBe(0);
    expect(await linkCount(id)).toBe(0);
  });

  it("unlink leaves OTHER auth methods (email account row) intact", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[1];
    const provisioned = await provisionTelegramUser(id, { name: "Bob", username: "bob" });
    if ("refused" in provisioned) throw new Error("unexpected refusal");
    // Give the user a second, non-Telegram credential (email/password).
    await pool.query(
      `INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES ($1, $2, 'credential', $3, 'hash')`,
      [`cred-${id}`, provisioned.userId, provisioned.userId],
    );

    await unlinkTelegramIdentity(provisioned.userId);

    expect(await accountCount(id)).toBe(0);
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM account WHERE user_id = $1 AND provider_id = 'credential'`,
      [provisioned.userId],
    );
    expect(Number(rows[0].n)).toBe(1);
    await pool.query(`DELETE FROM account WHERE id = $1`, [`cred-${id}`]);
  });

  it("reattaches an orphaned link to the existing account without duplicating the user", async () => {
    await setSetting("registration_mode", "open");
    const id = IDS[0];
    const first = await provisionTelegramUser(id, { name: "Alice", username: "alice" });
    if ("refused" in first) throw new Error("unexpected refusal");
    // Simulate an orphaned link (account row survives, link dropped).
    await pool.query(`DELETE FROM telegram_links WHERE telegram_user_id = $1`, [id]);
    expect(await linkCount(id)).toBe(0);

    const again = await provisionTelegramUser(id, { name: "Alice", username: "alice" });
    expect(again).toEqual({ userId: first.userId, status: "active" });
    expect(await accountCount(id)).toBe(1);
    expect(await linkCount(id)).toBe(1);
  });
});
