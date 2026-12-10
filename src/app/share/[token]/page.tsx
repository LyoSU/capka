import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";

import { getAuth } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats } from "@/lib/db/schema";
import { loadActivePath } from "@/lib/chat/tree";
import { toUIMessages } from "@/lib/chat/presenter";
import { resolveShareAccess } from "@/lib/chat/sharing";
import { SharedChatView } from "@/components/chat/shared-chat-view";
import { ShareGate } from "@/components/chat/share-gate";

// Metadata on a public route is also the link preview messengers fetch, so the
// title runs through the SAME gate as the render below — never a looser one. A
// private chat, an unknown token and a members-only chat seen by a signed-out
// visitor all fall back to the bare brand name: no title, nothing to infer.
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const [chat] = await db
    .select({ title: chats.title, visibility: chats.visibility })
    .from(chats)
    .where(eq(chats.shareToken, token))
    .limit(1);
  if (!chat) return {};

  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  if (resolveShareAccess(chat.visibility, !!session) !== "ok") return {};

  return chat.title ? { title: chat.title } : {};
}

// A published conversation, viewable by its share token. This route lives
// OUTSIDE the (dashboard) group on purpose — no authed sidebar/chrome, and the
// visibility gate is enforced here server-side (never trust the client).
export default async function SharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const [chat] = await db
    .select({
      id: chats.id,
      title: chats.title,
      visibility: chats.visibility,
      activeLeafId: chats.activeLeafId,
    })
    .from(chats)
    .where(eq(chats.shareToken, token))
    .limit(1);

  // A logged-out visitor has no session — and getSession can throw on a bad
  // cookie, which on a public page must degrade to "anonymous", not a crash.
  const auth = await getAuth();
  const session = await auth.api
    .getSession({ headers: await headers() })
    .catch(() => null);
  const access = chat ? resolveShareAccess(chat.visibility, !!session) : "not-found";

  // Private / unknown / no-such-token all 404 identically — a private chat must
  // be indistinguishable from one that never existed.
  if (!chat || access === "not-found") notFound();
  // Shared only to members: show a sign-in gate rather than the conversation.
  if (access === "needs-auth") return <ShareGate />;

  const path = await loadActivePath(chat.id, chat.activeLeafId ?? null);
  const rows = path.map((p) => ({ ...p.node, siblingIndex: p.siblingIndex, siblingCount: p.siblingCount }));
  // An anonymous payload: no raw error text, and none of the routing/cost/cache
  // internals the (i) popover shows to admins only — nobody here is one.
  const messages = toUIMessages(rows, {}, { isAdmin: false, reasoning: false }).map((m) => ({
    ...m,
    metadata: {
      ...m.metadata,
      upstreamProvider: undefined, costUsd: undefined, costSource: undefined, aux: undefined, hasGeneration: undefined,
      usage: m.metadata.usage && { input: m.metadata.usage.input, output: m.metadata.usage.output },
    },
  }));

  return (
    <SharedChatView
      title={chat.title}
      token={token}
      messages={messages}
      canClone={!!session}
    />
  );
}
