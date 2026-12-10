import { nanoid } from "nanoid";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { inIds } from "@/lib/db/in-ids";
import { chats, messages } from "@/lib/db/schema";
import type { MessageMeta, StoredPart } from "./contracts";
import { isShared } from "./sharing";
import { withoutReplies } from "./quick-replies";

/**
 * The conversation tree.
 *
 * Messages form a tree via `parentId`; each chat pins one `activeLeafId`. The
 * visible conversation is the chain from that leaf up to the root. Editing a
 * message or regenerating a reply inserts a *sibling* (same parent) and moves
 * the leaf — nothing is ever deleted, so every version stays reachable and you
 * can switch between them.
 *
 * The graph logic lives in pure functions (no DB) so it is exhaustively unit
 * testable; the exported async wrappers are thin adapters over Drizzle.
 */

/** Minimal shape the graph math needs. */
export interface TreeNode {
  id: string;
  parentId: string | null;
  createdAt: Date | null;
}

export interface PathEntry<T extends TreeNode> {
  node: T;
  /** 0-based position of this node among its siblings (by createdAt, then id). */
  siblingIndex: number;
  /** How many siblings share this node's parent (1 = no alternatives). */
  siblingCount: number;
}

/** Stable sibling ordering: oldest first, id as a deterministic tiebreak. */
function bySiblingOrder(a: TreeNode, b: TreeNode): number {
  const at = a.createdAt?.getTime() ?? 0;
  const bt = b.createdAt?.getTime() ?? 0;
  return at !== bt ? at - bt : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Group nodes by parentId, each group sorted in sibling order. */
function childrenByParent<T extends TreeNode>(rows: T[]): Map<string | null, T[]> {
  const map = new Map<string | null, T[]>();
  for (const r of [...rows].sort(bySiblingOrder)) {
    const list = map.get(r.parentId);
    if (list) list.push(r);
    else map.set(r.parentId, [r]);
  }
  return map;
}

/**
 * Follow the newest child at each step until a leaf is reached. Used both to
 * resolve a stale/empty active pointer and to land on a concrete leaf after a
 * branch switch. Returns `fromId` itself if it has no children.
 */
export function descendToLeaf<T extends TreeNode>(rows: T[], fromId: string): string {
  const kids = childrenByParent(rows);
  let currentId = fromId;
  const guard = new Set<string>(); // cycles can't happen in a tree, but never loop forever
  while (!guard.has(currentId)) {
    guard.add(currentId);
    const cs = kids.get(currentId);
    if (!cs || cs.length === 0) return currentId;
    currentId = cs[cs.length - 1].id; // newest child
  }
  return currentId;
}

/**
 * The visible conversation: root → active leaf, each node annotated with its
 * position among siblings. If `activeLeafId` is missing or stale, falls back to
 * the newest branch (descend from the newest root) so the chat is never blank
 * just because the pointer drifted.
 */
export function activePath<T extends TreeNode>(rows: T[], activeLeafId: string | null): PathEntry<T>[] {
  if (rows.length === 0) return [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const kids = childrenByParent(rows);

  let leaf = activeLeafId ? byId.get(activeLeafId) : undefined;
  if (!leaf) {
    const roots = kids.get(null);
    if (!roots || roots.length === 0) return []; // forest with no reachable root
    leaf = byId.get(descendToLeaf(rows, roots[roots.length - 1].id));
  }
  if (!leaf) return [];

  // Walk leaf → root (guarded against malformed parent chains), then reverse.
  const chain: T[] = [];
  const seen = new Set<string>();
  let cur: T | undefined = leaf;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  chain.reverse();

  return chain.map((node) => {
    const sibs = kids.get(node.parentId) ?? [node];
    return { node, siblingIndex: sibs.findIndex((s) => s.id === node.id), siblingCount: sibs.length };
  });
}

// ── DB adapters ──────────────────────────────────────────────

type MessageRow = typeof messages.$inferSelect;
export type PathRow = PathEntry<MessageRow>;

/**
 * A reply's text as its parts spell it. Distinct segments are joined with a blank
 * line, not "": the model emits text in runs broken up by tool/reasoning steps, so
 * each `text` part is its own paragraph — the web renders them apart, but a channel
 * that flattens parts to one string (Telegram) would otherwise glue "…the limit.Admin
 * rights…" into a run-on wall.
 */
export function replyText(parts: readonly StoredPart[]): string {
  return parts.filter((p): p is Extract<StoredPart, { type: "text" }> => p.type === "text")
    .map((p) => p.text.trim()).filter(Boolean).join("\n\n");
}

/**
 * A row's text, including a reply still streaming. Mid-stream snapshots keep only
 * `metadata.parts` current and leave `content` to the finishing write (runner.ts
 * saveSnapshot), so a `running` row's column holds whatever preceded this run.
 */
export function messageText(row: { content: string; metadata: unknown }): string {
  const meta = row.metadata as MessageMeta | null;
  // Without a quick-replies line (quick-replies.ts): what is read is what was drawn.
  return withoutReplies(meta?.status === "running" && meta.parts ? replyText(meta.parts) : row.content);
}

/** Strip live-task fields when copying a message into a fork. */
function sanitizeForkedMeta(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== "object") return metadata;
  const rest: Record<string, unknown> = { ...(metadata as Record<string, unknown>) };
  delete rest.taskId;
  if (rest.status === "running") rest.status = "completed";
  return rest;
}

/**
 * One copied message row, for `forkChat` and `cloneSharedChat` alike.
 *
 * `untrustedIngress` is CARRIED, not re-derived and not defaulted: a copy of a
 * conversation is neither cleaner nor dirtier than the conversation it copies. Left to the
 * column's `DEFAULT false`, forking a turn that had read a fetched page produced a chat
 * whose history says the model authored every word of it — and the whole point of the
 * per-row mark is that a prompt assembled from those rows folds to the truth. A compacted
 * prompt is never cleaner than what it replaced (`runner.ts` writes the checkpoint's mark
 * in the same insert); a forked one must not be either.
 *
 * Exported and pure so the carry has a test that does not need a database: the copy paths
 * below are DB functions with no integration coverage, and a rule nothing asserts is the
 * rule that silently stops holding.
 */
export function forkedMessageRow(node: MessageRow, ids: { id: string; chatId: string; parentId: string | null }) {
  return {
    id: ids.id,
    chatId: ids.chatId,
    parentId: ids.parentId,
    role: node.role,
    content: messageText(node),
    platform: node.platform,
    untrustedIngress: node.untrustedIngress,
    // A copy is never the live task — strip the source taskId and never
    // inherit a "running" spinner (e.g. forking the tail mid-stream).
    metadata: sanitizeForkedMeta(node.metadata),
  };
}

/**
 * The linear chain an import materializes: each row the sole child of the previous, with
 * `createdAt` strictly increasing so sibling ordering (and any later fork) is deterministic
 * even though the rows are inserted in one batch.
 *
 * Every row is born `untrustedIngress: true`, which is this function's whole security
 * content. The text came off another service's public share link — the module's own
 * docstring has said so since it shipped — so the first turn of an imported chat assembles
 * a prompt that folds to untrusted, and a fact the model reads out of that history cannot
 * overwrite one the user stated in their own words.
 */
export function importedMessageRows(a: {
  chatId: string;
  messages: { role: "user" | "assistant"; content: string }[];
  importSource: string;
  base?: number;
}) {
  const base = a.base ?? Date.now();
  let prevId: string | null = null;
  return a.messages.map((m, i) => {
    const id = nanoid();
    const row = {
      id,
      chatId: a.chatId,
      parentId: prevId,
      role: m.role,
      content: m.content,
      platform: `import:${a.importSource}`,
      untrustedIngress: true,
      createdAt: new Date(base + i),
    };
    prevId = id;
    return row;
  });
}

/** Just the columns the graph math needs, for every message of a chat. A full row
 *  carries every tool output the turn produced, and most of a branched chat's rows
 *  are not on the path being rendered. `cp` marks a compaction checkpoint; only an
 *  empty assistant row can be one, so no other row's metadata is read for it. */
export async function loadSkeleton(chatId: string) {
  return db
    .select({
      id: messages.id, parentId: messages.parentId, createdAt: messages.createdAt, role: messages.role,
      cp: sql<boolean>`CASE WHEN ${messages.role} = 'assistant' AND ${messages.content} = '' THEN coalesce(${messages.metadata} ? 'compaction', false) ELSE false END`,
      // The first row a checkpoint keeps verbatim (applyCompaction); null on every other row.
      keepFrom: sql<string | null>`CASE WHEN ${messages.role} = 'assistant' AND ${messages.content} = '' THEN ${messages.metadata} -> 'compaction' ->> 'keepFrom' END`,
    })
    .from(messages)
    .where(eq(messages.chatId, chatId));
}

/**
 * The path from the start of `messageId`'s turn (the run of user messages it
 * answers) down to the active leaf, or [] when `messageId` is not on the path.
 * What a client that already holds the conversation up to that turn needs to catch
 * up after it finished — including a follow-up queued behind it.
 */
export function turnSuffix<T extends TreeNode & { role: string }>(path: PathEntry<T>[], messageId: string): PathEntry<T>[] {
  const i = path.findIndex((p) => p.node.id === messageId);
  if (i === -1) return [];
  let start = i;
  while (start > 0 && path[start - 1].node.role === "user") start--;
  return path.slice(start);
}

/** Which stretch of a long path to read: the last `limit` rows, widened back to `around`
 *  when it is on the path, or the `limit` rows just above `before` ([] when `before` is
 *  not on it). */
export interface PathWindow { limit: number; before?: string; around?: string }

/**
 * The window's slice of `path`. It always opens where a turn does (the first of a run of
 * user messages), never on a reply or a compaction checkpoint, so the rows it is shown
 * with are a whole conversation from there on; that can make it longer than `limit`.
 * Without `before` it runs to the end, so what a client holds is always a contiguous
 * suffix of the path, and "is there more above" is just "does the first row have a parent".
 */
export function windowPath<T extends TreeNode & { role: string }>(path: PathEntry<T>[], w: PathWindow): PathEntry<T>[] {
  const at = (id?: string) => (id === undefined ? -1 : path.findIndex((p) => p.node.id === id));
  let end = path.length;
  if (w.before !== undefined) {
    end = at(w.before);
    if (end === -1) return [];
  }
  let start = end - w.limit;
  const around = at(w.around);
  if (w.before === undefined && around !== -1) start = Math.min(start, around);
  while (start > 0 && !(path[start].node.role === "user" && path[start - 1].node.role !== "user")) start--;
  return path.slice(Math.max(0, start), end);
}

/** The ids bound as ONE array parameter: `inArray` spends a bind parameter per id, and
 *  Postgres caps a statement at 65535 — a path that long could never be opened. */
export const pathRowsWhere = (chatId: string, ids: string[]) =>
  and(eq(messages.chatId, chatId), inIds(messages.id, ids));

/** Insert rows in order, a chunk per statement: one multi-row insert spends a bind parameter
 *  per column per row and Postgres caps a statement at 65535, so a long copied chain would
 *  fail whole. Sized on the table's full column count, so it stays safe as columns are added. */
export async function insertMessageChunks(
  tx: Pick<typeof db, "insert">,
  rows: (typeof messages.$inferInsert)[],
) {
  const size = Math.floor(65535 / Object.keys(getTableColumns(messages)).length);
  for (let i = 0; i < rows.length; i += size) {
    await tx.insert(messages).values(rows.slice(i, i + size));
  }
}

/** The visible conversation for a chat, root → active leaf, with sibling info.
 *  With `fromLastCheckpoint`, only the newest compaction checkpoint onward — from the
 *  row it keeps verbatim, when it keeps one: the model's view (`applyCompaction`)
 *  starts there, so the rows above it would be read in full only to be dropped. With `turnOf`, only that turn onward (see
 *  `turnSuffix`); with `window`, only that stretch (see `windowPath`). Sibling info
 *  comes from the whole skeleton either way; full rows are read for the returned
 *  entries alone. */
export async function loadActivePath(chatId: string, activeLeafId: string | null, turnOf?: string, window?: PathWindow, opts?: { fromLastCheckpoint?: boolean }): Promise<PathRow[]> {
  let path = activePath(await loadSkeleton(chatId), activeLeafId);
  if (opts?.fromLastCheckpoint) {
    const cp = path.findLastIndex((p) => p.node.cp);
    const keep = cp === -1 ? -1 : path.findIndex((p, i) => i < cp && p.node.id === path[cp].node.keepFrom);
    path = path.slice(keep === -1 ? Math.max(0, cp) : keep);
  }
  if (turnOf !== undefined) path = turnSuffix(path, turnOf);
  if (window) path = windowPath(path, window);
  if (path.length === 0) return [];
  const full = new Map(
    (await db.select().from(messages).where(pathRowsWhere(chatId, path.map((p) => p.node.id))))
      .map((r) => [r.id, r]),
  );
  return path.flatMap((p) => {
    const node = full.get(p.node.id);
    return node ? [{ ...p, node }] : [];
  });
}

/**
 * The id of the sibling one step `prev`/`next` from `messageId` in sibling
 * order, or null if there is none (already at an edge, or unknown id). Pure so
 * the version switcher's logic is fully unit-tested.
 */
export function siblingId<T extends TreeNode>(
  rows: T[],
  messageId: string,
  direction: "prev" | "next",
): string | null {
  const node = rows.find((r) => r.id === messageId);
  if (!node) return null;
  const sibs = childrenByParent(rows).get(node.parentId) ?? [];
  const idx = sibs.findIndex((s) => s.id === messageId);
  if (idx === -1) return null;
  const target = direction === "next" ? idx + 1 : idx - 1;
  return sibs[target]?.id ?? null;
}

/**
 * Flip the visible branch to `messageId`'s neighbouring sibling and descend to
 * its leaf, pinning the chat there. Returns the new leaf id, or null if there
 * is no sibling in that direction.
 */
export async function switchSibling(
  chatId: string,
  messageId: string,
  direction: "prev" | "next",
): Promise<string | null> {
  const rows = await loadSkeleton(chatId);
  const target = siblingId(rows, messageId, direction);
  if (!target) return null;
  const leafId = descendToLeaf(rows, target);
  await db.update(chats).set({ activeLeafId: leafId, updatedAt: new Date() }).where(eq(chats.id, chatId));
  return leafId;
}

/**
 * Copy the path root → `fromMessageId` of `sourceChatId` into a brand-new chat
 * owned by `userId` (same project), so the user can explore from that point
 * without touching the original. Returns the new chat id.
 */
export async function forkChat(opts: {
  sourceChatId: string;
  fromMessageId: string;
  userId: string;
}): Promise<string | null> {
  const { sourceChatId, fromMessageId, userId } = opts;
  // Scope to the owner here too, not just at the route — this function takes a
  // userId and must be safe by construction (no forking someone else's chat).
  const [source] = await db
    .select()
    .from(chats)
    .where(and(eq(chats.id, sourceChatId), eq(chats.userId, userId)))
    .limit(1);
  if (!source) return null;

  // Root → chosen node over the light skeleton; full rows only for that chain.
  const skeleton = await loadSkeleton(sourceChatId);
  if (!skeleton.some((r) => r.id === fromMessageId)) return null;
  const chainIds = activePath(skeleton, fromMessageId).map((p) => p.node.id);
  const full = new Map(
    (await db.select().from(messages).where(pathRowsWhere(sourceChatId, chainIds))).map((r) => [r.id, r]),
  );
  const chain = chainIds.flatMap((id) => full.get(id) ?? []);

  const newChatId = nanoid();
  const idMap = new Map<string, string>();
  const copies = chain.map((node) => {
    const newId = nanoid();
    idMap.set(node.id, newId);
    return forkedMessageRow(node, {
      id: newId,
      chatId: newChatId,
      parentId: node.parentId ? idMap.get(node.parentId) ?? null : null,
    });
  });

  const t = await getTranslations("chat");
  // Forking a main conversation (which has no title) gives an ordinary branch named after it.
  const sourceTitle = source.kind === "main" ? (await getTranslations("conversation"))("main") : source.title ?? "Chat";
  await db.transaction(async (tx) => {
    await tx.insert(chats).values({
      id: newChatId,
      userId,
      projectId: source.projectId,
      title: `${sourceTitle} ${t("copySuffix")}`,
      model: source.model,
    });
    if (copies.length > 0) {
      await insertMessageChunks(tx, copies);
      await tx.update(chats)
        .set({ activeLeafId: copies[copies.length - 1].id })
        .where(eq(chats.id, newChatId));
    }
  });

  return newChatId;
}

/**
 * Copy a shared chat's visible conversation (root → active leaf) into a brand-new
 * chat owned by `userId`, so a reader can take a published conversation into their
 * own account and continue it. Unlike forkChat this crosses ownership, so it is
 * gated on the chat actually being shared (the token alone is not enough — an
 * unpublished chat keeps its token). The clone is always a standalone web chat:
 * the owner's projectId is intentionally dropped, since the cloner has no access
 * to that project's workspace. Returns the new chat id, or null if the token
 * resolves to nothing shareable.
 */
export async function cloneSharedChat(opts: {
  token: string;
  userId: string;
}): Promise<string | null> {
  const { token, userId } = opts;
  const [source] = await db
    .select()
    .from(chats)
    .where(eq(chats.shareToken, token))
    .limit(1);
  if (!source || !isShared(source.visibility)) return null;

  const path = await loadActivePath(source.id, source.activeLeafId ?? null);
  const newChatId = nanoid();
  const t = await getTranslations("chat");
  const title = `${source.title ?? "Chat"} ${t("copySuffix")}`;

  const idMap = new Map<string, string>();
  const copies = path.map(({ node }) => {
    const newId = nanoid();
    idMap.set(node.id, newId);
    return forkedMessageRow(node, {
      id: newId,
      chatId: newChatId,
      parentId: node.parentId ? idMap.get(node.parentId) ?? null : null,
    });
  });

  await db.transaction(async (tx) => {
    await tx.insert(chats).values({ id: newChatId, userId, title, model: source.model });
    if (copies.length > 0) {
      await insertMessageChunks(tx, copies);
      await tx.update(chats)
        .set({ activeLeafId: copies[copies.length - 1].id })
        .where(eq(chats.id, newChatId));
    }
  });

  return newChatId;
}

/**
 * Materialize an imported conversation (from another AI service's public share
 * link) as a brand-new chat owned by `userId`. The messages arrive already parsed
 * and capped (see `src/lib/import`) — this function only writes the tree: a linear
 * user→assistant→… chain (each message the sole child of the previous), with
 * `activeLeafId` pinned to the tail so the user lands ready to continue.
 *
 * The model is NOT run here: import ends at a persisted history, and the model
 * only sees it on the user's next turn (where normal context trimming applies, so
 * a large import can't blow the budget just by existing). Imported text is
 * untrusted content stored as ordinary messages with zero elevated status.
 * Returns the new chat id (always — an empty import is rejected upstream).
 */
export async function createImportedChat(opts: {
  userId: string;
  model?: string | null;
  title: string | null;
  messages: { role: "user" | "assistant"; content: string }[];
  /** Marks provenance on every row (e.g. "claude"/"chatgpt") for a subtle
   *  "Imported from …" affordance and so these turns are distinguishable later. */
  importSource: string;
}): Promise<string> {
  const { userId, model, title, messages: imported, importSource } = opts;
  const newChatId = nanoid();

  const rows = importedMessageRows({ chatId: newChatId, messages: imported, importSource });

  await db.transaction(async (tx) => {
    await tx.insert(chats).values({
      id: newChatId,
      userId,
      // The caller passes an already-localized fallback title (the commit route),
      // so no English literal is baked in here.
      title: title || undefined,
      model: model ?? undefined,
    });
    if (rows.length > 0) {
      await tx.insert(messages).values(rows);
      await tx.update(chats).set({ activeLeafId: rows[rows.length - 1].id }).where(eq(chats.id, newChatId));
    }
  });

  return newChatId;
}
