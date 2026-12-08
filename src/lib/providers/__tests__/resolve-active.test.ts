import { describe, it, expect, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

/**
 * A connection an admin switched off must stop resolving by id, or every chat pinned
 * to a `${configId}:model` ref keeps spending on it. Both lookups (own and shared)
 * must carry the isActive filter.
 */
vi.mock("@/lib/settings", () => ({
  getAuxModelRef: vi.fn(async () => null),
  getMasterKey: vi.fn(async () => "k"),
  sharedKeyEnabled: vi.fn(async () => true),
  getModelMaxPrice: vi.fn(async () => 0),
  getBlockPrivateProviderUrls: vi.fn(async () => false),
}));
const wheres = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/db", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (w: unknown) => { wheres.push(w); return chain; },
    limit: async () => [],
  };
  return { db: { select: () => chain } };
});

import { resolveConfigById } from "../resolve";

describe("resolveConfigById", () => {
  it("filters both the own and the shared lookup on is_active", async () => {
    expect(await resolveConfigById("u1", "cfg-1")).toBeNull();
    expect(wheres).toHaveLength(2);
    const dialect = new PgDialect();
    for (const w of wheres) expect(dialect.sqlToQuery(w as SQL).sql).toContain('"is_active" = $');
  });
});
