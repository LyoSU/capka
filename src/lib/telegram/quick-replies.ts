import { splitReplies } from "@/lib/chat/quick-replies";

/**
 * The answer a quick-reply button stands for. The button carries only
 * `qr:<messageId>:<n>` (callback data is 64 bytes and is not to be trusted with
 * text), so the text is re-read from the stored reply — and only when that reply is
 * the tapper's own, in the conversation Telegram writes to, and still its latest
 * message: a button under an older reply answers a question no longer asked.
 */
export function pickQuickReply(
  row: { id: string; role: string; content: string; chatId: string } | undefined,
  chat: { id: string; userId: string; activeLeafId: string | null },
  userId: string,
  index: number,
): string | null {
  if (!row || row.role !== "assistant" || row.chatId !== chat.id || chat.userId !== userId || chat.activeLeafId !== row.id) return null;
  return splitReplies(row.content).replies[index] ?? null;
}
