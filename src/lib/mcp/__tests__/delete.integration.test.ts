import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { deleteServer } from "../service";

/**
 * Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run delete.integration
 *
 * Deleting a connector takes its governance with it — the admin's policy and the
 * people's remembered per-tool yes — so one re-added under the same name starts clean.
 */
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "dl-user";
const rules = async () => (await pool.query(
  `SELECT capability_type, capability_key FROM capability_policies WHERE capability_key IN ('dlnotes', 'dlnotes-x') OR capability_key LIKE 'mcp__dlnotes%' ORDER BY capability_key`,
)).rows.map((r) => `${r.capability_type}:${r.capability_key}`);
const server = (id: string, name: string, scope = "system", userId: string | null = null) => pool.query(
  `INSERT INTO mcp_servers (id, scope, user_id, name, url) VALUES ($1, $2, $3, $4, 'https://e.x/mcp')`, [id, scope, userId, name],
);
const rule = (type: string, key: string, scope = "system", userId: string | null = null) => pool.query(
  `INSERT INTO capability_policies (id, scope, user_id, capability_type, capability_key, effect) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, 'allow')`,
  [scope, userId, type, key],
);

run("deleteServer", () => {
  beforeAll(async () => {
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'D','dl@test.local') ON CONFLICT DO NOTHING`, [U]);
  });
  beforeEach(async () => {
    await pool.query(`DELETE FROM mcp_servers WHERE id LIKE 'dl-%'`);
    await pool.query(`DELETE FROM capability_policies WHERE capability_key IN ('dlnotes', 'dlnotes-x') OR capability_key LIKE 'mcp__dlnotes%'`);
    await rule("connector", "dlnotes");
    await rule("connector_tool", "mcp__dlnotes__search", "user", U);
    // Another connector whose name merely starts the same way keeps its rules.
    await rule("connector", "dlnotes-x");
    await rule("connector_tool", "mcp__dlnotes-x__search", "user", U);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM mcp_servers WHERE id LIKE 'dl-%'`);
    await pool.query(`DELETE FROM capability_policies WHERE capability_key IN ('dlnotes', 'dlnotes-x') OR capability_key LIKE 'mcp__dlnotes%'`);
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("drops the connector's policy and every remembered tool allow", async () => {
    await server("dl-1", "dlnotes");
    expect(await deleteServer("dl-1")).toBe("updated");
    expect(await rules()).toEqual(["connector:dlnotes-x", "connector_tool:mcp__dlnotes-x__search"]);
  });

  it("keeps them while a connector of that name is left in another scope", async () => {
    await server("dl-1", "dlnotes");
    await server("dl-2", "dlnotes", "user", U);
    await deleteServer("dl-2");
    expect(await rules()).toContain("connector:dlnotes");
    expect(await rules()).toContain("connector_tool:mcp__dlnotes__search");
  });
});
