import { eq, and, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { requireRole, apiHandler } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats, tasks, attachedFolders } from "@/lib/db/schema";
import { requireOwned } from "@/lib/db/ownership";
import { NotFoundError } from "@/lib/errors";
import { isShared, generateShareToken } from "@/lib/chat/sharing";
import { workspaceSessionKey } from "@/lib/sandbox/workspace";
import { listFiles, copyWorkspace } from "@/lib/sandbox/client";
import { isLiveProject } from "@/lib/projects/live";
import { deleteChat } from "@/lib/chat/teardown";
import { assertNotMain } from "@/lib/conversations/main";
import { THINK_AMOUNTS } from "@/lib/models/thinking";
import { log } from "@/lib/log";

export const PATCH = apiHandler(async (req, { params }) => {
  const { userId } = await requireRole("admin", "user");
  const { id } = await params;
  const existing = await requireOwned(chats, id, userId, "Chat");

  const body = await req.json();
  // Typed before anything is written: `{"pinned":"yes"}` would otherwise reach the
  // column as a DB error, and an unbounded title is served in every sidebar list.
  const edits = z.object({
    title: z.string().trim().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  }).parse(body);
  // A main conversation keeps its name, place and privacy: only settings that are not
  // organization (thinking depth) may change. Refused before anything is touched.
  if (["title", "pinned", "archived", "projectId", "visibility"].some((k) => k in body)) assertNotMain(existing);
  const oldProjectId = (existing.projectId as string | null) ?? null;
  // Folders the move could NOT bring along (their name is already taken in the
  // target project). Reported to the caller rather than failing the move.
  const foldersNotCarried: string[] = [];
  // A "projectId" key present in the body is a move (to a project, or to null =
  // "remove from project"). Distinguish "absent" (no move) from "null" (unassign).
  const movingProject = Object.prototype.hasOwnProperty.call(body, "projectId");
  const newProjectId = movingProject ? ((body.projectId as string | null) ?? null) : undefined;

  if (movingProject && newProjectId !== oldProjectId) {
    // The target project must be the caller's and still live (not tombstoned).
    if (newProjectId && !(await isLiveProject(newProjectId, userId))) {
      throw new NotFoundError("Project");
    }

    // Precondition: a move relocates the workspace, so refuse while a turn is live
    // for this chat — a mid-flight write would land in the wrong workspace.
    const [active] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .where(and(eq(tasks.chatId, id), inArray(tasks.status, ["queued", "running"])));
    if (active && active.n > 0) {
      return Response.json({ error: "This chat is still working — wait for the reply to finish.", code: "TASK_RUNNING" }, { status: 409 });
    }

    // Chat WITHOUT a project → a project: the chat's own scratch files are carried
    // into the project's shared workspace under a stable, deterministic subdir, so a
    // retry after a failed switch replaces (not duplicates) the copy. Moving between
    // projects (or to none) does NOT copy: a project's files are shared by all its
    // chats and stay put; "→ none" gets a fresh empty workspace under the chat id.
    if (!oldProjectId && newProjectId) {
      const srcKey = workspaceSessionKey({ id, projectId: null });
      // No catch: a failed listing must ABORT the move (surfacing as a friendly
      // SandboxError, same as a copy failure) — never be read as "no files" and
      // silently skip the carry-over while still switching projectId.
      const listing = await listFiles(srcKey, ".", userId);
      const hasFiles = (listing.entries ?? []).some((e) => !e.name.startsWith("."));
      if (hasFiles) {
        // Deliberately NOT localized: the subdir name is the retry key, so a user
        // who switched language between attempts must not get a second copy.
        const title = ((existing.title as string | null) || "chat").replace(/[/\\]/g, "-").slice(0, 80);
        const subdir = `From chat "${title}" (${id.slice(0, 8)})`;
        await copyWorkspace(newProjectId, srcKey, subdir, userId);
        log.info("chat files carried into project on move", { chatId: id, projectId: newProjectId });
      }

      // The chat's attached folders are keyed by the SAME session key as its
      // workspace, so the move has to re-key them or they silently fall off: the
      // menu stops listing them, the bridge syncs nothing and the prompt forgets
      // them. Only this direction moves rows — a project's folders are shared by
      // every chat in it (see the workspace note above), so a chat leaving a
      // project, or hopping to another one, must not drag them away from the
      // chats that stay.
      const dstKey = workspaceSessionKey({ id, projectId: newProjectId });
      const mine = await db
        .select({ id: attachedFolders.id, name: attachedFolders.name })
        .from(attachedFolders)
        .where(eq(attachedFolders.sessionKey, srcKey));
      if (mine.length > 0) {
        // `uq_attached_folders_session_name` would reject a duplicate name, and a
        // rejected move is worse than a folder left behind: check first, carry the
        // rest, and name the ones that stayed.
        const taken = new Set(
          (await db
            .select({ name: attachedFolders.name })
            .from(attachedFolders)
            .where(eq(attachedFolders.sessionKey, dstKey))
          ).map((r) => r.name),
        );
        const carried = mine.filter((f) => !taken.has(f.name));
        foldersNotCarried.push(...mine.filter((f) => taken.has(f.name)).map((f) => f.name));
        if (carried.length > 0) {
          await db
            .update(attachedFolders)
            .set({ sessionKey: dstKey, updatedAt: new Date() })
            .where(inArray(attachedFolders.id, carried.map((f) => f.id)));
        }
        log.info("chat folders re-keyed on move", {
          chatId: id, projectId: newProjectId, carried: carried.length, notCarried: foldersNotCarried.length,
        });
      }
    }
  }

  const updates: Record<string, unknown> = {};
  for (const key of ["title", "pinned", "archived"] as const) {
    if (edits[key] !== undefined) updates[key] = edits[key];
  }
  if (movingProject) updates.projectId = newProjectId;
  // A content/organization edit counts as activity and bumps `updatedAt`, which
  // reorders the sidebar. A visibility-only change must NOT: bumping it would
  // jump the chat into the "today" group, remounting its sidebar row and slamming
  // the still-open share dialog shut. So only touch `updatedAt` for real edits.
  if (Object.keys(updates).length > 0) updates.updatedAt = new Date();

  // Thinking depth. Validated against the canonical scale — never trust a free
  // string here, it ends up shaping a provider request. Like visibility, it does
  // NOT bump `updatedAt`: changing how hard the model thinks isn't chat activity
  // and must not reorder the sidebar under the user.
  if ("thinkAmount" in body) {
    if (!(THINK_AMOUNTS as readonly unknown[]).includes(body.thinkAmount)) {
      return Response.json({ error: "Invalid thinking depth" }, { status: 400 });
    }
    updates.thinkAmount = body.thinkAmount;
  }

  // Publish / unpublish. Validate the visibility, and mint a stable share token
  // the first time the chat is ever shared — unpublishing keeps it so the same
  // URL reactivates if re-shared later.
  let shareToken = (existing.shareToken as string | null) ?? null;
  if ("visibility" in body) {
    const v = body.visibility;
    if (v !== "private" && v !== "link" && v !== "users") {
      return Response.json({ error: "Invalid visibility" }, { status: 400 });
    }
    updates.visibility = v;
    if (isShared(v) && !shareToken) {
      shareToken = generateShareToken();
      updates.shareToken = shareToken;
    }
  }

  // Nothing recognized to change — skip the write (an empty `.set({})` throws in
  // drizzle). Previously `updatedAt` always filled `updates`, so this is new.
  if (Object.keys(updates).length > 0) {
    await db.update(chats).set(updates).where(and(eq(chats.id, id), eq(chats.userId, userId)));
  }
  return Response.json({
    ok: true,
    visibility: updates.visibility ?? existing.visibility,
    shareToken,
    // Present ONLY when a folder was left behind, so the ordinary response shape
    // is unchanged and a caller can treat the key's presence as the warning.
    ...(foldersNotCarried.length > 0 ? { foldersNotCarried } : {}),
  });
});

export const DELETE = apiHandler(async (_req, { params }) => {
  const { userId } = await requireRole("admin", "user");
  const { id } = await params;
  const existing = await requireOwned(chats, id, userId, "Chat");

  // Through the owning module, not a bare row delete: a chat with no project also
  // owns a sandbox session and folder attachments that no FK reaches.
  await deleteChat({ id, userId, projectId: (existing.projectId as string | null) ?? null, kind: existing.kind as string });
  return new Response(null, { status: 204 });
});

/**
 * The one chat row, for a surface that has no list to read it from.
 *
 * The chat panel's ⋯ menu needs the same fields the sidebar's row menu already
 * holds — title, pinned, archived, project, visibility — and the panel is handed
 * only an id. Same gate as PATCH: someone else's chat is a 404, not a 403, so the
 * endpoint never confirms that an id exists.
 */
export const GET = apiHandler(async (_req, { params }) => {
  const { userId } = await requireRole("admin", "user");
  const { id } = await params;
  const chat = await requireOwned(chats, id, userId, "Chat");
  return Response.json({
    id,
    kind: chat.kind as string,
    title: (chat.title as string | null) ?? null,
    pinned: (chat.pinned as boolean | null) ?? false,
    archived: (chat.archived as boolean | null) ?? false,
    projectId: (chat.projectId as string | null) ?? null,
    visibility: (chat.visibility as string | null) ?? null,
    shareToken: (chat.shareToken as string | null) ?? null,
  });
});
