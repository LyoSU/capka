import { describe, it, expect, vi, beforeEach } from "vitest";

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession };
});
const h = vi.hoisted(() => ({ set: null as Record<string, unknown> | null, own: null as boolean | null, orgDefault: null as string | null }));
vi.mock("@/lib/db", () => ({
  db: {
    update: () => ({ set: (v: Record<string, unknown>) => { h.set = v; return { where: () => Promise.resolve() }; } }),
    select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve([{ own: h.own }]) }) }) }),
  },
}));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => h.orgDefault) }));

import { GET, PUT } from "@/app/api/settings/reasoning/route";
import { resolveShowReasoning } from "@/lib/chat/reasoning-visibility";

const put = (body: string) => PUT(new Request("http://x/api/settings/reasoning", { method: "PUT", body }));

beforeEach(() => {
  h.set = null;
  h.own = null;
  h.orgDefault = null;
  requireSession.mockReset().mockResolvedValue({ userId: "u1", role: "user" });
});

describe("PUT /api/settings/reasoning", () => {
  it.each(["null", "42", "true", '"yes"', "[]", "{}", '{"show":"true"}', '{"show":1}', '{"show":null}'])("answers 400 to %s and writes nothing", async (body) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(h.set).toBeNull();
  });

  it.each([
    [true, null, true],
    [false, "true", false],
  ] as const)("saves a choice that differs from the admin default (%s, default %s)", async (show, def, stored) => {
    h.orgDefault = def;
    const res = await put(JSON.stringify({ show }));
    expect(res.status).toBe(200);
    expect(h.set).toEqual({ showReasoning: stored });
  });

  it.each([
    [false, null],
    [false, "false"],
    [true, "true"],
  ] as const)("a choice equal to the admin default goes back to following it (%s, default %s)", async (show, def) => {
    h.orgDefault = def;
    const res = await put(JSON.stringify({ show }));
    expect(res.status).toBe(200);
    expect(h.set).toEqual({ showReasoning: null });
  });
});

describe("GET /api/settings/reasoning", () => {
  it("follows the admin default when the person has not chosen", async () => {
    h.orgDefault = "true";
    expect(await (await GET()).json()).toEqual({ show: true });
  });

  it("puts the person's own choice above the admin default", async () => {
    h.own = false;
    h.orgDefault = "true";
    expect(await (await GET()).json()).toEqual({ show: false });
  });
});

describe("resolveShowReasoning", () => {
  it.each([
    [null, null, false],
    [undefined, "false", false],
    [null, "true", true],
    [true, "false", true],
    [false, "true", false],
    [null, "garbage", false],
  ] as const)("own=%s, default=%s → %s", (own, def, want) => {
    expect(resolveShowReasoning(own, def)).toBe(want);
  });
});
