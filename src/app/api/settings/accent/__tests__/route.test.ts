import { describe, it, expect, vi, beforeEach } from "vitest";

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession };
});
const h = vi.hoisted(() => ({ set: null as Record<string, unknown> | null }));
vi.mock("@/lib/db", () => ({
  db: { update: () => ({ set: (v: Record<string, unknown>) => { h.set = v; return { where: () => Promise.resolve() }; } }) },
}));

import { PUT } from "@/app/api/settings/accent/route";
import { ACCENTS } from "@/lib/accent";

const put = (body: string) => PUT(new Request("http://x/api/settings/accent", { method: "PUT", body }));

beforeEach(() => {
  h.set = null;
  requireSession.mockReset().mockResolvedValue({ userId: "u1", role: "user" });
});

describe("PUT /api/settings/accent", () => {
  it.each(["null", "42", '"blue"', "[]", "{}", '{"accent":"nope"}'])("answers 400 to %s and writes nothing", async (body) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(h.set).toBeNull();
  });

  it("saves a known accent", async () => {
    const res = await put(JSON.stringify({ accent: ACCENTS[0] }));
    expect(res.status).toBe(200);
    expect(h.set).toEqual({ accent: ACCENTS[0] });
  });
});
