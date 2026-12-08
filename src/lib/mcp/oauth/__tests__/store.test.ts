import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * consumeState is the single-use gate on the OAuth callback. It must claim the state
 * in ONE statement: a select-then-delete let two concurrent callbacks both read the
 * row before either deleted it, so one state was consumed twice.
 */
const claimed = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], returningCalls: 0, selects: 0 }));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => { claimed.selects++; throw new Error("consumeState must not read before it claims"); },
    delete: () => ({
      where: () => {
        const p = Promise.resolve({ rowCount: 0 }) as Promise<unknown> & { returning?: () => Promise<unknown> };
        p.returning = async () => {
          claimed.returningCalls++;
          // The database hands the row to exactly one caller.
          return claimed.rows.splice(0, 1);
        };
        return p;
      },
    }),
  },
}));
vi.mock("@/lib/crypto", () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }));
vi.mock("@/lib/settings", () => ({ getMasterKey: async () => "k" }));

import { consumeState } from "../store";

beforeEach(() => {
  claimed.rows = [{ state: "st", userId: "u1", serverId: "s1", codeVerifier: "v", createdAt: new Date() }];
  claimed.returningCalls = 0;
  claimed.selects = 0;
});

describe("consumeState", () => {
  it("hands a state to exactly one of two concurrent callbacks", async () => {
    const [a, b] = await Promise.all([consumeState("st"), consumeState("st")]);
    expect([a, b].filter(Boolean)).toEqual([{ userId: "u1", serverId: "s1", codeVerifier: "v" }]);
    expect(claimed.returningCalls).toBe(2);
    expect(claimed.selects).toBe(0);
  });

  it("returns null for an unknown, expired or used state", async () => {
    claimed.rows = [];
    expect(await consumeState("st")).toBeNull();
  });
});
