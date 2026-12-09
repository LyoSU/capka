import { and, eq, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db";
import { chats, projects } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";

/**
 * The main conversation: one standing chat per person (`project_id` null) and one per
 * project, `chats.kind = 'main'`. Every other chat is a conversation branch.
 *
 * The database holds what a row can express — one main per scope (two partial unique
 * indexes) and `ck_chats_main_shape` (never archived or shared).
 * This module holds the rest: a main is created lazily on first read, retired when its
 * project goes, and refused by every route that would rename, pin, move or delete it.
 */

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type MainConversation = typeof chats.$inferSelect;

/**
 * The caller's main conversation for this scope, created on first use.
 *
 * Race-safe and idempotent: the insert is ON CONFLICT DO NOTHING against the partial
 * unique index, then the row is read back, so two concurrent first reads end on the
 * same row. Returns null — and creates nothing — when `projectId` is not a live project
 * the caller owns.
 */
export async function ensureMainConversation(
  userId: string,
  projectId: string | null,
  tx: Executor = db,
): Promise<MainConversation | null> {
  const find = async () => {
    if (!projectId) {
      const [row] = await tx.select().from(chats)
        .where(and(eq(chats.userId, userId), isNull(chats.projectId), eq(chats.kind, "main")))
        .limit(1);
      return row ?? null;
    }
    const [row] = await tx.select({ chat: chats }).from(chats)
      .innerJoin(projects, eq(projects.id, chats.projectId))
      .where(and(
        eq(chats.projectId, projectId), eq(chats.kind, "main"),
        eq(projects.userId, userId), isNull(projects.deletedAt),
      ))
      .limit(1);
    return row?.chat ?? null;
  };

  const existing = await find();
  if (existing) return existing;

  const id = `main_${nanoid()}`;
  if (!projectId) {
    await tx.execute(sql`
      INSERT INTO chats (id, user_id, kind, source, created_at, updated_at, last_read_at)
      VALUES (${id}, ${userId}, 'main', 'web', now(), now(), now())
      ON CONFLICT (user_id) WHERE kind = 'main' AND project_id IS NULL DO NOTHING`);
  } else {
    await tx.execute(sql`
      INSERT INTO chats (id, user_id, project_id, kind, source, created_at, updated_at, last_read_at)
      SELECT ${id}, p.user_id, p.id, 'main', 'web', now(), now(), now()
        FROM projects p
       WHERE p.id = ${projectId} AND p.user_id = ${userId} AND p.deleted_at IS NULL
      ON CONFLICT (project_id) WHERE kind = 'main' AND project_id IS NOT NULL DO NOTHING`);
  }
  return find();
}

/**
 * The inverse of a project's main: demote it to an ordinary branch named after the
 * project, archived — it goes with the project (restorable from the archive) instead
 * of lingering among the person's live branches. Must run before the project row is
 * physically deleted — `chats.project_id` is ON DELETE SET NULL, which would otherwise turn the project's main into a SECOND
 * personal main, the unique index would reject it, and the project's tombstone would
 * be stuck forever. Called in the tombstone transaction and again in `teardownProject`
 * (a main can be created between the two only by a request that read the project as
 * live before the tombstone committed). Idempotent.
 */
export async function retireProjectMain(projectId: string, tx: Executor = db): Promise<void> {
  await tx.update(chats)
    .set({ kind: "branch", archived: true, title: sql`(select ${projects.name} from ${projects} where ${projects.id} = ${projectId})` })
    .where(and(eq(chats.projectId, projectId), eq(chats.kind, "main")));
}

/** A main cannot be archived, deleted, renamed, shared, pinned or moved. Refused with a
 *  stable code the UI can localize; the message is a fallback, never shown raw. */
export function assertNotMain(chat: { kind?: unknown }): void {
  if (chat.kind === "main") {
    throw new AppError("The main conversation can't be renamed, shared, archived, moved or deleted.", 409, "main_conversation_locked");
  }
}
