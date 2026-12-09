import { redirect, notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";

import { currentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import { projectNotDeleted } from "@/lib/projects/live";
import { ensureMainConversation } from "@/lib/conversations/main";
import { ChatView } from "../../chat/[id]/chat-view";

// The project's own name in the tab. Same ownership filter as the page: no
// metadata read may be looser than the render it labels.
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return {};
  const { id } = await params;
  const [project] = await db
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.userId, session.user.id), projectNotDeleted))
    .limit(1);
  return project ? { title: project.name } : {};
}

/** A project is a channel: its URL opens its own main conversation. The retired
 *  hub's tabs still resolve — `?tab=chats` to the project's branches, `?tab=settings`
 *  to the conversation with the settings dialog over it (ProjectDialogs reads it),
 *  anything else to the conversation. */
export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; m?: string }>;
}) {
  const session = await currentSession();
  if (!session) redirect("/login");
  const { id } = await params;
  const { tab, m } = await searchParams;
  if (tab === "chats") redirect(`/branches?project=${encodeURIComponent(id)}`);
  if (tab && tab !== "settings") redirect(`/projects/${encodeURIComponent(id)}`);
  // Not for a parked account: the layout's redirect does not stop this page rendering.
  const status = (session.user as Record<string, unknown>).status;
  if (status === "pending" || status === "suspended") redirect(`/${status}`);
  const main = await ensureMainConversation(session.user.id, id);
  if (!main) notFound();
  return <ChatView chatId={main.id} home m={m} />;
}
