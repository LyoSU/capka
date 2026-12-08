import { eq, asc } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { requireActive, apiHandler } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats, messages } from "@/lib/db/schema";
import { requireOwned } from "@/lib/db/ownership";
import { safeFilename, contentDisposition } from "@/lib/download-filename";
import { messageText } from "@/lib/chat/tree";
import type { MessageMeta } from "@/lib/chat/contracts";

export const GET = apiHandler(async (req, { params }) => {
  const { userId, role } = await requireActive();
  const { id } = await params;

  const chat = await requireOwned(chats, id, userId, "Chat");

  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.chatId, id))
    .orderBy(asc(messages.createdAt))
    .limit(5000);

  const { searchParams } = new URL(req.url);
  const format = searchParams.get("format") || "json";
  // Cross-platform sanitizing lives in one place for every download we serve: a
  // chat titled `Q4: plan` is unsaveable on Windows, and `CON` unsaveable even
  // with an extension.
  const t = await getTranslations("chat");
  const title = chat.kind === "main" ? (await getTranslations("conversation"))("main") : (chat.title as string | null) || t("untitled");
  const base = safeFilename(title, t("untitled"));
  const disposition = (ext: string) => contentDisposition(`${base}.${ext}`);

  if (format === "markdown") {
    const lines: string[] = [`# ${title}`, ""];
    for (const msg of rows) {
      const ts = msg.createdAt
        ? new Date(msg.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
        : "";
      const label = msg.role === "user" ? "You" : "Assistant";
      // Through messageText: a reply still streaming has its text only in its parts.
      lines.push(`### ${label}${ts ? ` — ${ts}` : ""}`, "", messageText(msg), "");
    }
    return new Response(lines.join("\n"), {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": disposition("md"),
      },
    });
  }

  return Response.json({
    chat: { id: chat.id, title: chat.title, model: chat.model, createdAt: chat.createdAt, updatedAt: chat.updatedAt },
    messages: rows.map((m) => {
      // The user's own data in full (tool calls included), minus what is the
      // operator's: provider routing, and the raw provider error unless the failing
      // key was the user's own.
      const meta = m.metadata as MessageMeta | null;
      if (!meta || role === "admin") return { id: m.id, role: m.role, content: messageText(m), platform: m.platform, metadata: meta, createdAt: m.createdAt };
      const own = { ...meta };
      for (const k of ["upstreamProvider", "generationId", "configId", "aux"] as const) delete own[k];
      if (!meta.errorOwned) delete own.errorDetail;
      return { id: m.id, role: m.role, content: messageText(m), platform: m.platform, metadata: own, createdAt: m.createdAt };
    }),
  }, {
    headers: { "Content-Disposition": disposition("json") },
  });
});
