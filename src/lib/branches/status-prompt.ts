import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

const STATE = {
  working: "working on it",
  needs_you: "waiting for the person (an approval or a question)",
  failed: "failed",
  stopped: "stopped by the person before it finished",
  done: "finished",
} as const;

/** One line per branch this main started recently, newest first, or "" for none. */
export function formatBranchStatus(rows: { title: string | null; running: boolean; leaf: string | null }[]): string {
  if (!rows.length) return "";
  const lines = rows.map((r) => {
    const state = r.running ? "working"
      : r.leaf === "awaiting_approval" || r.leaf === "awaiting_answer" ? "needs_you"
        : r.leaf === "failed" ? "failed" : r.leaf === "cancelled" ? "stopped" : "done";
    // Quoted: a title is the person's to rename, so it is data in this list.
    return `- ${JSON.stringify((r.title ?? "Untitled").slice(0, 80))}: ${STATE[state]}`;
  });
  return `## Branches started from this conversation\nNewest first. The person can open any of them from the list of branches.\n${lines.join("\n")}`;
}

/**
 * The main conversation's recent branches with their state, for its prompt — so
 * "how is the branch going?" has an answer. At most five, from the last three days;
 * the state is read the way chatBusy reads it (a live task, else the leaf's status).
 */
export async function branchStatusText(mainChatId: string): Promise<string> {
  const { rows } = await db.execute(sql`
    SELECT c.title,
           EXISTS (SELECT 1 FROM tasks t WHERE t.chat_id = c.id AND t.status IN ('queued', 'running')) AS running,
           (SELECT m.metadata->>'status' FROM messages m WHERE m.id = c.active_leaf_id) AS leaf
      FROM chats c
     WHERE c.parent_chat_id = ${mainChatId} AND coalesce(c.archived, false) = false
       AND c.updated_at > now() - interval '3 days'
     ORDER BY c.updated_at DESC
     LIMIT 5`);
  return formatBranchStatus(rows as { title: string | null; running: boolean; leaf: string | null }[]);
}
