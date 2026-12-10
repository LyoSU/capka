import { redirect } from "next/navigation";
import { eq, and } from "drizzle-orm";
import { getTranslations } from "next-intl/server";

import { currentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { projects, chats, users } from "@/lib/db/schema";
import { resolveInitialModel } from "@/lib/providers/default-model";
import { parseThinkAmount } from "@/lib/models/thinking";
import { projectNotDeleted } from "@/lib/projects/live";
import { isShareImportEnabled } from "@/lib/import/flag";
import { loadTranscript } from "@/lib/chat/transcript";
import { showsReasoning } from "@/lib/chat/reasoning-visibility";
import { ChatPanel } from "@/components/chat/chat-panel";
import type { TranscriptMessage } from "@/hooks/use-background-chat";
import { ChatTitleSync } from "@/components/chat/chat-title-sync";
import { BranchesPanel } from "@/components/branches/branch-list";

/**
 * One conversation, server-loaded: a branch at /chat/<id>, the person's main
 * conversation at /, a project's at /projects/<id>. A main reached by its /chat/<id>
 * URL (search, an old link) is sent home, keeping `?m=` so the jump still lands.
 */
export async function ChatView({ chatId, qsProjectId, home, m }: {
  chatId: string;
  qsProjectId?: string;
  /** Rendered at the main conversation's own URL rather than /chat/<id>. */
  home?: boolean;
  m?: string;
}) {
  const session = await currentSession();
  if (!session) redirect("/login");

  // activeLeafId tells us, on the server, whether this chat already has messages
  // (null = empty) — the client uses it to render the right shell on first paint
  // instead of flashing the empty channel while history is still being fetched.
  const [existingChat] = await db
    .select({ title: chats.title, kind: chats.kind, projectId: chats.projectId, parentChatId: chats.parentChatId, model: chats.model, thinkAmount: chats.thinkAmount, activeLeafId: chats.activeLeafId, lastReadAt: chats.lastReadAt })
    .from(chats)
    .where(and(eq(chats.id, chatId), eq(chats.userId, session.user.id)))
    .limit(1);

  // There is no "new chat" any more: a conversation is a main or a branch its agent
  // started, so an unknown /chat/<id> goes to the conversation it would have joined
  // rather than becoming a stray chat on its first send.
  if (!existingChat && !home) redirect(qsProjectId ? `/projects/${encodeURIComponent(qsProjectId)}` : "/");
  const main = existingChat?.kind === "main";
  if (main && !home) {
    redirect(`${existingChat.projectId ? `/projects/${existingChat.projectId}` : "/"}${m ? `?m=${encodeURIComponent(m)}` : ""}`);
  }

  const projectId = existingChat?.projectId ?? qsProjectId ?? null;

  // The transcript rides along with the page, so opening a chat is one round trip
  // instead of the page and then the client's own GET /api/chat queued behind the
  // panel's other boot requests. Same loader as that route, so the same answer;
  // the row above is already scoped to this user, which is the route's ownership
  // check. Started now, awaited last: it needs only the chat row. A chat with no
  // row (a fresh /chat/<id>), or no messages, has nothing to load; a failed read
  // leaves the panel to fetch it as it always did, rather than failing the page.
  const userRowPromise = db.select({ role: users.role }).from(users).where(eq(users.id, session.user.id)).limit(1).then((r) => r[0]);
  const leafId = existingChat?.activeLeafId;
  // Hidden unless this person (or the admin, for everyone) turned it on — and then
  // not served at all, rather than sent and left unrendered.
  const reasoningPromise = showsReasoning(session.user.id);
  const transcript = leafId
    // Reaching back to `?m=` so a jump from search finds its message on the page.
    ? Promise.all([userRowPromise, reasoningPromise]).then(([u, reasoning]) => loadTranscript(chatId, session.user.id, u?.role === "admin", leafId, undefined, { around: m }, reasoning)).catch(() => undefined)
    : undefined;

  const project = projectId
    ? await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, session.user.id), projectNotDeleted))
        .limit(1)
        .then((r) => r[0])
    : undefined;

  const [defaultModel, userRow, t, showReasoning] = await Promise.all([
    resolveInitialModel(session.user.id, {
      chatModel: existingChat?.model,
      projectDefaultModel: project?.defaultModel,
    }),
    userRowPromise,
    getTranslations("conversation"),
    reasoningPromise,
  ]);
  const initialMessages = await transcript;

  return (
    <>
      {/* The title from generateMetadata is a first-paint snapshot; this keeps it
          live once the generated name (or a rename) arrives. */}
      <ChatTitleSync chatId={chatId} />
      <ChatPanel
        key={chatId}
        chatId={chatId}
        defaultModel={defaultModel}
        initialThinkAmount={parseThinkAmount(existingChat?.thinkAmount)}
        projectId={projectId ?? undefined}
        parentChatId={existingChat?.parentChatId ?? undefined}
        isAdmin={userRow?.role === "admin"}
        showReasoning={showReasoning}
        projectName={project?.name}
        main={main}
        aside={main ? <BranchesPanel projectId={projectId ?? undefined} /> : undefined}
        initialHasHistory={!!existingChat?.activeLeafId}
        initialMessages={initialMessages as TranscriptMessage[] | undefined}
        shareImportEnabled={isShareImportEnabled()}
        // A main has no title of its own; it is called what it is.
        title={main ? t("main") : existingChat?.title}
        lastReadAt={existingChat?.lastReadAt?.toISOString()}
      />
    </>
  );
}
