import { redirect } from "next/navigation";
import { nanoid } from "nanoid";

// /chat with no id always starts a new branch (in a project with ?projectId=).
export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { projectId } = await searchParams;
  const chatId = nanoid();
  const url = projectId ? `/chat/${chatId}?projectId=${projectId}` : `/chat/${chatId}`;
  redirect(url);
}
