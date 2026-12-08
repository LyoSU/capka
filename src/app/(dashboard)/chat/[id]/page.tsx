import { eq, and } from "drizzle-orm";
import { getTranslations } from "next-intl/server";

import { currentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats } from "@/lib/db/schema";
import { ChatView } from "./chat-view";

// The browser tab carries the conversation's own name, so a window with three
// chats open is readable. Scoped by userId like every other read here — a title
// is user content, and a guessed id must not reveal someone else's. An unsaved
// chat (no row yet) and an untitled one both fall back to the same placeholder
// the branch list shows, so the tab and the list agree.
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return {};

  const { id } = await params;
  const [chat] = await db
    .select({ title: chats.title })
    .from(chats)
    .where(and(eq(chats.id, id), eq(chats.userId, session.user.id)))
    .limit(1);

  const t = await getTranslations("chat");
  return { title: chat?.title || t("untitled") };
}

export default async function ChatIdPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ projectId?: string; m?: string }>;
}) {
  const { id } = await params;
  const { projectId, m } = await searchParams;
  return <ChatView chatId={id} qsProjectId={projectId} m={m} />;
}
