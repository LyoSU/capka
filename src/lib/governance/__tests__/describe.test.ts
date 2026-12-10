import { describe, it, expect } from "vitest";
import { describeCall, hasReadable, toolVerb } from "../describe";

describe("describeCall", () => {
  it("lifts an email into recipients, subject, body and attachment names", () => {
    const c = describeCall("mcp__gmail__send_email", {
      to: ["ann@x.com", { name: "Bob", email: "bob@x.com" }], cc: "c1@x.com, c2@x.com",
      subject: "Звіт", body: "Добрий день", attachments: [{ filename: "q3.xlsx", data: "AAAA" }, "/tmp/out/a.pdf"],
      threadId: "t1",
    });
    expect(c.outgoing).toBe(true);
    expect(c.to).toEqual(["ann@x.com", "Bob <bob@x.com>"]);
    expect(c.cc).toEqual(["c1@x.com", "c2@x.com"]);
    expect(c.subject).toBe("Звіт");
    expect(c.body).toBe("Добрий день");
    expect(c.attachments).toEqual(["q3.xlsx", "a.pdf"]);
    expect(c.rest).toEqual({ threadId: "t1" });
  });

  it("reads a calendar invite: summary as subject, Google's {dateTime} times, attendees as recipients", () => {
    const c = describeCall("mcp__cal__create_event", {
      summary: "Планування", start: { dateTime: "2026-12-11T10:00", timeZone: "Europe/Kyiv" }, end: "2026-12-11T11:00",
      attendees: [{ email: "a@x.com" }],
    });
    expect(c.outgoing).toBe(true);
    expect(c.subject).toBe("Планування");
    expect(c.start).toBe("2026-12-11T10:00 (Europe/Kyiv)");
    expect(c.end).toBe("2026-12-11T11:00");
    expect(c.to).toEqual(["a@x.com"]);
  });

  it("a channel post is outgoing; a read naming a channel is not", () => {
    expect(describeCall("mcp__slack__post_message", { channel: "#general", text: "hi" }).outgoing).toBe(true);
    expect(describeCall("mcp__slack__get_channel_history", { channel: "#general" }).outgoing).toBe(false);
    expect(describeCall("mcp__notes__search", { q: "x" }).outgoing).toBe(false);
  });

  it("keeps anything of the wrong shape, or a second value for a field, under rest — nothing is dropped", () => {
    const c = describeCall("mcp__x__send", { body: { html: "<b>" }, text: "plain", message: "second", attachments: [{ data: "AAAA" }] });
    expect(c.body).toBe("plain");
    expect(c.rest).toEqual({ body: { html: "<b>" }, message: "second", attachments: [{ data: "AAAA" }] });
    expect(c.attachments).toEqual([]);
  });

  it("survives missing or non-object input", () => {
    for (const input of [undefined, null, "x", [1, 2], 3]) {
      const c = describeCall("mcp__x__do_thing", input);
      expect(c.outgoing).toBe(false);
      expect(hasReadable(c)).toBe(false);
    }
    expect(hasReadable(describeCall("mcp__x__create_page", { title: "T" }))).toBe(true);
  });
});

describe("toolVerb", () => {
  it("groups by name, then by annotations", () => {
    expect(toolVerb("search_threads")).toBe("read");
    expect(toolVerb("mcp__gmail__getMessage")).toBe("read");
    expect(toolVerb("create_draft")).toBe("draft");
    expect(toolVerb("send_draft")).toBe("send");
    expect(toolVerb("reply")).toBe("send");
    expect(toolVerb("update_values")).toBe("change");
    expect(toolVerb("trash_message")).toBe("delete");
    expect(toolVerb("lookup_or_frob", { readOnlyHint: false })).toBe("read");
  });

  it("a name that sends or deletes outranks a read-only annotation", () => {
    expect(toolVerb("send_message", { readOnlyHint: true })).toBe("send");
    expect(toolVerb("delete_note", { readOnlyHint: true })).toBe("delete");
  });

  it("unknown names fall to annotations, then to 'other' — missing annotations never read as read-only", () => {
    expect(toolVerb("frobnicate", { readOnlyHint: true })).toBe("read");
    expect(toolVerb("frobnicate", { destructiveHint: true })).toBe("change");
    expect(toolVerb("frobnicate")).toBe("other");
    expect(toolVerb("frobnicate", {})).toBe("other");
  });
});
