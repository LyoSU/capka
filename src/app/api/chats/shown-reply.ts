import { replyTextFrom } from "@/lib/chat/steps";
import { replyText } from "@/lib/chat/tree";
import { withoutReplies } from "@/lib/chat/quick-replies";
import { pinSnippet } from "@/lib/chat/pin-snippet";
import type { StoredPart } from "@/lib/chat/contracts";

/**
 * A reply as the web draws it, in one plain line for the nav and the branch lists: the
 * words after its last step (not what it said on its way between tools), without the
 * quick-replies line, Markdown gone, a table or code block skipped for the prose around
 * it. Null when no words are left (a reply that is only a table).
 */
export function shownReply(content: string | null, status: string | null, parts: { type: string; text?: string }[] | null): string | null {
  const drawn = parts?.length && status !== "running"
    ? replyText(parts.slice(replyTextFrom(parts, status, false)) as StoredPart[])
    : "";
  return pinSnippet(withoutReplies(drawn || content || "")).text || null;
}
