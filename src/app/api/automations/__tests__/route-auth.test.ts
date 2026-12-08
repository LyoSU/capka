import { describe, it, expect, vi } from "vitest";
import { ForbiddenError } from "@/lib/errors";

// Keep apiHandler + the real error classes so a thrown ForbiddenError maps to 403;
// stub only the auth gates. A pending/rejected account must be refused BEFORE any
// handler body runs; list and delete gate on requireActive, while create, edit and
// run spend the shared key and gate on requireWriter (no viewer). (vi.hoisted
// because the mock factory is lifted above imports and can't close over a plain const.)
const { requireActive, requireWriter } = vi.hoisted(() => ({ requireActive: vi.fn(), requireWriter: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireActive, requireWriter };
});
// db is only reached on the happy path; a chainable stub that resolves to no rows.
// `where` is awaited directly by the list query and followed by `.limit(1)` by the
// Telegram-link probe, so it is a promise that also chains.
const noRows = () => Object.assign(Promise.resolve([]), { limit: () => Promise.resolve([]) });
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: noRows }) }),
    update: () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) }),
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
}));

import { GET, POST as CREATE } from "@/app/api/automations/route";
import { PATCH, DELETE } from "@/app/api/automations/[id]/route";
import { POST as RUN } from "@/app/api/automations/[id]/run/route";

const params = Promise.resolve({ id: "a1" });
// The list handler reads the request's headers to derive the instance's public
// origin (for a webhook automation's URL), so it gets a real Request like every
// other handler here — not a bare call.
const listReq = () => new Request("http://x/api/automations");
const patchWith = (body: unknown) =>
  PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), { params });

describe("automations routes — require an ACTIVE account (not just a session)", () => {
  it("a pending/rejected account is refused (403) on list, enable/disable, delete, and manual run", async () => {
    // mockImplementation (not mockRejectedValue) so the rejected promise is created
    // per-call at await time — avoids vitest flagging an eager unhandled rejection.
    requireActive.mockImplementation(() => Promise.reject(new ForbiddenError("Your account is awaiting administrator approval.")));
    requireWriter.mockImplementation(() => Promise.reject(new ForbiddenError("Your account is awaiting administrator approval.")));

    const list = await GET(listReq());
    expect(list.status).toBe(403);

    const patch = await patchWith({ enabled: true });
    expect(patch.status).toBe(403);

    const del = await DELETE(new Request("http://x", { method: "DELETE" }), { params });
    expect(del.status).toBe(403);

    // A manual run spends the shared key on demand — same gate as the rest.
    const run = await RUN(new Request("http://x", { method: "POST" }), { params });
    expect(run.status).toBe(403);

    // Creating from the settings page is the same act as creating from chat.
    const create = await CREATE(new Request("http://x", {
      method: "POST",
      body: JSON.stringify({ title: "t", prompt: "p", cron: "0 9 * * *", timezone: "Europe/Kyiv" }),
    }));
    expect(create.status).toBe(403);
  });

  it("rejects an edit that asks for nothing rather than reporting a no-op as saved", async () => {
    requireWriter.mockImplementation(() => Promise.resolve({ userId: "u1", role: "user", status: "active" }));
    expect((await patchWith({})).status).toBe(400);
    expect((await patchWith(null)).status).toBe(400);
    // A title is still a real edit; this one gets past validation to the row lookup.
    expect((await patchWith({ title: "Weekly digest" })).status).toBe(404);
  });

  it("an active account passes the gate and reaches the handler", async () => {
    requireActive.mockImplementation(() => Promise.resolve({ userId: "u1", role: "user", status: "active" }));
    const list = await GET(listReq());
    expect(list.status).toBe(200);
    expect(requireActive).toHaveBeenCalled();
  });

  // An active viewer passes requireActive but must not create, edit or run one:
  // each is an unattended agent turn billed to the shared key.
  it("create, edit and manual run gate on requireWriter (a viewer is refused)", async () => {
    requireActive.mockImplementation(() => Promise.resolve({ userId: "u1", role: "viewer", status: "active" }));
    requireWriter.mockImplementation(() => Promise.reject(new ForbiddenError()));
    expect((await patchWith({ enabled: true })).status).toBe(403);
    expect((await RUN(new Request("http://x", { method: "POST" }), { params })).status).toBe(403);
    const create = await CREATE(new Request("http://x", {
      method: "POST",
      body: JSON.stringify({ title: "t", prompt: "p", cron: "0 9 * * *", timezone: "Europe/Kyiv" }),
    }));
    expect(create.status).toBe(403);
    // Removing one's own only ever stops spend, so it stays open to a viewer.
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), { params })).status).toBe(404);
  });
});
