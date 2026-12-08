import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: string[] = [];

const { destroySession } = vi.hoisted(() => ({ destroySession: vi.fn() }));
vi.mock("@/lib/sandbox/client", () => ({ destroySession }));
// What retiring a space actually does to the vault is Postgres behaviour and is
// asserted in vault/__tests__/spaces.integration; here it is one more step whose
// place in the order matters.
const { retireProjectSpace } = vi.hoisted(() => ({ retireProjectSpace: vi.fn() }));
vi.mock("@/lib/vault/spaces", () => ({ retireProjectSpace }));
vi.mock("@/lib/log", () => ({ log: { info: () => {}, error: () => {} } }));
const { deleteServer } = vi.hoisted(() => ({ deleteServer: vi.fn() }));
vi.mock("@/lib/mcp/service", () => ({ deleteServer }));
// The SET NULL collision it prevents is asserted in conversations/__tests__/main.integration.
const { retireProjectMain } = vi.hoisted(() => ({ retireProjectMain: vi.fn() }));
vi.mock("@/lib/conversations/main", () => ({ retireProjectMain }));

const h = vi.hoisted(() => {
  let selectRows: Record<string, unknown>[] = [];
  return {
    setSelectRows: (r: Record<string, unknown>[]) => { selectRows = r; },
    db: {
      delete: (tbl: unknown) => ({ where: () => { (globalThis as { __c?: string[] }).__c?.push(`delete:${String((tbl as { _?: unknown }) && "t")}`); return Promise.resolve(); } }),
      select: () => ({ from: () => ({ where: () => Promise.resolve(selectRows) }) }),
    },
  };
});
vi.mock("@/lib/db", () => ({ db: h.db }));

// Tables are referenced only as opaque markers in the mock; import after mocks.
import { teardownProject, retryPendingProjectTeardowns } from "@/lib/projects/teardown";

beforeEach(() => {
  calls.length = 0;
  (globalThis as { __c?: string[] }).__c = calls;
  destroySession.mockReset().mockImplementation(async () => { calls.push("destroySession"); });
  retireProjectSpace.mockReset().mockImplementation(async () => { calls.push("retireProjectSpace"); });
  h.setSelectRows([]);
  retireProjectMain.mockReset().mockImplementation(async () => { calls.push("retireProjectMain"); });
  deleteServer.mockReset().mockImplementation(async () => { calls.push("deleteServer"); return "updated"; });
});

describe("teardownProject", () => {
  it("kills the sandbox, then removes the DB rows (idempotent order)", async () => {
    await teardownProject({ id: "p1", userId: "u1" });
    expect(destroySession).toHaveBeenCalledWith("p1", "u1");
    // destroySession runs before the physical row deletes.
    expect(calls[0]).toBe("destroySession");
    expect(calls.filter((c) => c.startsWith("delete:")).length).toBe(2); // folders + project
    // The project's vault memory is retired before its row goes; no FK does this
    // for us, so a missing call would silently leave the memory behind.
    expect(retireProjectSpace).toHaveBeenCalledWith("p1");
    expect(calls.indexOf("retireProjectSpace")).toBeLessThan(calls.lastIndexOf("delete:t"));
    // The project's main conversation is demoted before SET NULL could make it a
    // second personal main.
    expect(retireProjectMain).toHaveBeenCalledWith("p1");
    expect(calls.indexOf("retireProjectMain")).toBeLessThan(calls.lastIndexOf("delete:t"));
  });

  // The FK cascade would drop the connector rows without deleteServer, leaving
  // their cached tool schemas behind; each goes through the service first.
  it("removes the project's connectors through deleteServer before the row goes", async () => {
    h.setSelectRows([{ id: "mcp1" }, { id: "mcp2" }]);
    await teardownProject({ id: "p1", userId: "u1" });
    expect(deleteServer.mock.calls.map((c) => c[0])).toEqual(["mcp1", "mcp2"]);
    expect(calls.lastIndexOf("deleteServer")).toBeLessThan(calls.lastIndexOf("delete:t"));
  });
});

describe("retryPendingProjectTeardowns", () => {
  it("re-drives teardown for each tombstoned project", async () => {
    h.setSelectRows([{ id: "p1", userId: "u1" }, { id: "p2", userId: "u1" }]);
    await retryPendingProjectTeardowns(0);
    expect(destroySession).toHaveBeenCalledTimes(2);
  });

  it("no-ops when nothing is tombstoned", async () => {
    h.setSelectRows([]);
    await retryPendingProjectTeardowns(0);
    expect(destroySession).not.toHaveBeenCalled();
  });
});
