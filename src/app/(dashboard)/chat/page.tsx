import { redirect } from "next/navigation";

/** The old "new chat" landing. There is one conversation per place now and the
 *  agent starts branches itself, so /chat goes to the conversation it belonged to. */
export default async function ChatPage({ searchParams }: { searchParams: Promise<{ projectId?: string }> }) {
  const { projectId } = await searchParams;
  redirect(projectId ? `/projects/${encodeURIComponent(projectId)}` : "/");
}
