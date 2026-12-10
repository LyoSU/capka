import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach } from "vitest";
import { keepInbox } from "../queue";

// The messages a turn never took in become the person's own rows, written inside the
// transaction that ends the turn. This drives the write against a fake client and pins
// that the throwing path reaches it too.
const calls: { text: string; params: unknown[] }[] = [];
let steers: { id: string; text: string; at: string; next?: true }[] = [];
let taken = new Set<string>();
let leafIsReply = true;
const client = {
  query: async (text: string, params: unknown[]) => {
    calls.push({ text, params });
    if (text.startsWith("SELECT steers")) return { rows: [{ steers }] };
    if (text.includes("INSERT INTO messages")) {
      const id = params[0] as string;
      if (taken.has(id)) return { rows: [] };
      taken.add(id);
      return { rows: [{ id }] };
    }
    if (text.includes("UPDATE chats")) return { rows: [], rowCount: leafIsReply ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  },
};
const steer = (id: string, text: string) => ({ id, text, at: new Date().toISOString() });
const keep = (over: Partial<Parameters<typeof keepInbox>[3]> = {}) =>
  keepInbox(client, "t1", "reply", { chatId: "c1", platform: "web", carried: [], read: 0, ...over });
const inserts = () => calls.filter((c) => c.text.includes("INSERT INTO messages")).map((c) => c.params);

beforeEach(() => {
  calls.length = 0;
  steers = [];
  taken = new Set();
  leafIsReply = true;
});

describe("keepInbox", () => {
  it("writes each unread message as its own row, under its own id, chained in order", async () => {
    steers = [steer("s1", "also chart it"), steer("s2", "and in euros")];
    const kept = await keep();
    expect(kept).toMatchObject({ ids: ["s1", "s2"], count: 2, activated: true });
    const [a, b] = inserts();
    // (id, chat, parent, text): s1 under the reply, s2 under s1.
    expect(a.slice(0, 4)).toEqual(["s1", "c1", "reply", "also chart it"]);
    expect(b.slice(0, 4)).toEqual(["s2", "c1", "s1", "and in euros"]);
  });

  it("moves what already hangs under the reply to follow them, and the leaf only off the reply", async () => {
    steers = [steer("s1", "x")];
    await keep();
    const reparent = calls.find((c) => c.text.includes("UPDATE messages SET parent_id"))!;
    expect(reparent.params.slice(0, 2)).toEqual(["s1", "reply"]);
    const leaf = calls.find((c) => c.text.includes("UPDATE chats"))!;
    expect(leaf.params).toEqual(["s1", "c1", "reply"]);
  });

  it("reports a leaf already taken by a newer send: that send's turn answers", async () => {
    leafIsReply = false;
    steers = [steer("s1", "x")];
    expect((await keep())?.activated).toBe(false);
  });

  it("an id some other row holds gets a fresh one rather than being lost", async () => {
    taken.add("s1");
    steers = [steer("s1", "x")];
    const kept = await keep();
    expect(kept?.ids[0]).not.toBe("s1");
    expect(kept?.count).toBe(1);
  });

  it("writes nothing when the turn read everything, or nothing was sent", async () => {
    steers = [steer("s1", "folded")];
    expect(await keep({ read: 1 })).toBeNull();
    steers = [];
    expect(await keep()).toBeNull();
    expect(inserts()).toEqual([]);
  });

  it("puts the suspended half's carried messages ahead of this task's own", async () => {
    steers = [steer("s2", "second")];
    const kept = await keep({ carried: [steer("s1", "first")] });
    expect(kept?.ids).toEqual(["s1", "s2"]);
  });
});

describe("the path that handles a thrown turn keeps the messages too", () => {
  const runner = readFileSync(new URL("../runner.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const thrownPath = runner.slice(runner.indexOf("const isAbort = e instanceof Error"));

  it("hands the inbox to the commit, asked of lateSteerPlan, and never answers from there", () => {
    expect(thrownPath).not.toBe("");
    const plan = thrownPath.indexOf("lateSteerPlan(");
    const commit = thrownPath.indexOf("commitTurnOutcome(");
    expect(plan).toBeGreaterThan(-1);
    expect(commit).toBeGreaterThan(plan);
    expect(thrownPath.slice(commit, thrownPath.indexOf("});", commit))).toContain("inbox");
    expect(thrownPath.slice(commit)).not.toContain("enqueueTask(");
  });
});
