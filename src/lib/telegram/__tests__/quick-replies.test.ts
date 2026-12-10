import { describe, expect, it } from "vitest";
import { pickQuickReply } from "../quick-replies";

describe("pickQuickReply — the text a tapped button stands for, re-read server-side", () => {
  const chat = { id: "c1", userId: "u1", activeLeafId: "m1" };
  const row = { id: "m1", role: "assistant", chatId: "c1", content: "Надіслати?\n<replies>Так, надішли|Ні</replies>" };
  it("the stored option at that index", () => {
    expect(pickQuickReply(row, chat, "u1", 0)).toBe("Так, надішли");
    expect(pickQuickReply(row, chat, "u1", 1)).toBe("Ні");
  });
  it("nothing for an index past the options, another person, another chat, an older reply, a user row", () => {
    expect(pickQuickReply(row, chat, "u1", 2)).toBeNull();
    expect(pickQuickReply(row, { ...chat, userId: "u2" }, "u1", 0)).toBeNull();
    expect(pickQuickReply({ ...row, chatId: "c2" }, chat, "u1", 0)).toBeNull();
    expect(pickQuickReply(row, { ...chat, activeLeafId: "m2" }, "u1", 0)).toBeNull();
    expect(pickQuickReply({ ...row, role: "user" }, chat, "u1", 0)).toBeNull();
    expect(pickQuickReply(undefined, chat, "u1", 0)).toBeNull();
  });
});
