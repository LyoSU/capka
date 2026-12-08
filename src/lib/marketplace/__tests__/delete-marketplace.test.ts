import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Deleting a marketplace used to be a bare row delete: the FK cascade took the
 * install rows and left every skill and connector they routed (linked only by a
 * `catalog:<id>` tag) orphaned. Each install now goes through its own uninstall first.
 */
const state = vi.hoisted(() => ({ installs: [] as { id: string; manifest: unknown }[], deleted: 0 }));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => state.installs }) }),
    delete: () => ({ where: async () => { state.deleted++; } }),
  },
}));
const uninstallPlugin = vi.hoisted(() => vi.fn<(id: string) => Promise<void>>(async () => {}));
vi.mock("../install", () => ({ uninstallPlugin }));

import { deleteMarketplace } from "../service";
import { FencedWriteError } from "../fence";
import { isAppError } from "@/lib/errors";

beforeEach(() => {
  state.installs = [];
  state.deleted = 0;
  uninstallPlugin.mockReset();
});

const applying = { schemaVersion: 2, inventory: {}, installSurface: null, committedRevision: 0, applyState: { status: "applying", kind: "install" } };

describe("deleteMarketplace", () => {
  it("uninstalls each of its plugins before deleting the row", async () => {
    state.installs = [{ id: "i1", manifest: null }, { id: "i2", manifest: null }];
    await deleteMarketplace("m1");
    expect(uninstallPlugin.mock.calls.map((c) => c[0])).toEqual(["i1", "i2"]);
    expect(state.deleted).toBe(1);
  });

  it("refuses, touching nothing, while one of its plugins is mid-apply", async () => {
    state.installs = [{ id: "i1", manifest: null }, { id: "i2", manifest: applying }];
    const err = await deleteMarketplace("m1").catch((e: unknown) => e);
    expect(isAppError(err) && err.code).toBe("VALIDATION_ERROR");
    expect(uninstallPlugin).not.toHaveBeenCalled();
    expect(state.deleted).toBe(0);
  });

  it("turns a fence hit during uninstall into a refusal and keeps the row", async () => {
    state.installs = [{ id: "i1", manifest: null }];
    uninstallPlugin.mockRejectedValueOnce(new FencedWriteError("connector x"));
    const err = await deleteMarketplace("m1").catch((e: unknown) => e);
    expect(isAppError(err) && err.code).toBe("VALIDATION_ERROR");
    expect(state.deleted).toBe(0);
  });
});
