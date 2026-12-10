import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { chats, messages } from "@/lib/db/schema";
import { AppError, NotFoundError } from "@/lib/errors";
import { activePath, loadSkeleton, messageText, replyText } from "./tree";
import { replyTextFrom } from "./steps";
import { withoutReplies } from "./quick-replies";
import { PIN_LIMIT, pinSnippet, type Pin } from "./pin-snippet";
import type { MessageMeta } from "./contracts";
import en from "../../../messages/en.json";
import uk from "../../../messages/uk.json";

// What the composer sends for files alone, in whichever language it was sent from.
const AUTO = [en.chat.hook.processFiles, uk.chat.hook.processFiles];

/**
 * Messages pinned to the bar under a conversation's header. A pin is the row's own
 * `pinned_at`, so it follows the row: an edited or regenerated message leaves its pin
 * on the version it was set on (shown again when that version is), and a deleted row
 * takes its pin with it. The limit counts what the bar lists, the shown branch's pins,
 * so the person is never told to unpin one they cannot see. Only the chat's owner reads or writes them (the route checks),
 * and they are the person's navigation only: no prompt ever reads them.
 */

/** The pins on the branch being shown, oldest first (the bar shows the last). */
export async function listPins(chatId: string, activeLeafId: string | null): Promise<Pin[]> {
  const rows = await db
    .select({ id: messages.id, content: messages.content, metadata: messages.metadata })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), isNotNull(messages.pinnedAt)));
  if (!rows.length) return [];
  const at = new Map(activePath(await loadSkeleton(chatId), activeLeafId).map((p, i) => [p.node.id, i]));
  return rows
    .filter((r) => at.has(r.id))
    .sort((a, b) => at.get(a.id)! - at.get(b.id)!)
    // A reply pins as the web draws it: its words after the last step (replyTextFrom),
    // not the sentences it said on its way; a row with none shown keeps its whole text.
    .map((r) => {
      const m = r.metadata as MessageMeta | null;
      const shown = m?.parts && m.status !== "running" ? withoutReplies(replyText(m.parts.slice(replyTextFrom(m.parts, m.status, false)))) : "";
      return { id: r.id, ...pinSnippet(shown || messageText(r), m?.attachedFiles, AUTO) };
    });
}

/** Pin or unpin one message of a chat the caller has ALREADY checked is theirs. */
export async function setPin(chatId: string, messageId: string, pinned: boolean) {
  await db.transaction(async (tx) => {
    // One pin at a time per chat, so two at once cannot both pass the bound. NO KEY
    // UPDATE, so a running turn's message inserts (KEY SHARE on the chat) never wait.
    const [chat] = await tx.select({ leaf: chats.activeLeafId }).from(chats).where(eq(chats.id, chatId)).for("no key update");
    if (pinned && (await listPins(chatId, chat?.leaf ?? null)).filter((p) => p.id !== messageId).length >= PIN_LIMIT) {
      throw new AppError(`At most ${PIN_LIMIT} pinned messages per chat`, 409, "PIN_LIMIT");
    }
    const done = await tx
      .update(messages)
      // Pinning again keeps the first time: a retried request changes nothing.
      .set({ pinnedAt: pinned ? sql`coalesce(${messages.pinnedAt}, now())` : null })
      .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)))
      .returning({ id: messages.id });
    if (!done.length) throw new NotFoundError("Message");
  });
}
