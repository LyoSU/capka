import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { currentSession } from "@/lib/auth";
import { isSetupComplete } from "@/lib/settings";
import { ensureMainConversation } from "@/lib/conversations/main";
import { ChatView } from "./chat/[id]/chat-view";

export async function generateMetadata() {
  const t = await getTranslations("conversation");
  return { title: t("main") };
}

/** Home is the person's main conversation, created on first visit. */
export default async function MainConversationPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  // The layout's own redirects do not stop this page from rendering (Next.js renders
  // segments in parallel), so it repeats them before creating anything: a fresh
  // install goes to /setup, a parked account to its screen with no main made for it.
  if (!(await isSetupComplete())) redirect("/setup");
  const session = await currentSession();
  if (!session) redirect("/login");
  const status = (session.user as Record<string, unknown>).status;
  if (status === "pending" || status === "suspended") redirect(`/${status}`);
  const main = await ensureMainConversation(session.user.id, null);
  if (!main) notFound();
  return <ChatView chatId={main.id} home m={(await searchParams).m} />;
}
