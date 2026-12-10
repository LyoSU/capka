import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getSetting } from "@/lib/settings";

/**
 * Whether a person sees the model's thinking in chat. Hidden by default, as in any
 * messenger: the reply is what they asked for, and a typing line says work is going
 * on. The person's own switch wins; without one, the admin's default; without that,
 * hidden. The thinking is stored either way, so turning it on shows past replies too.
 */
export function resolveShowReasoning(own: boolean | null | undefined, orgDefault: string | null): boolean {
  return own ?? orgDefault === "true";
}

/** Never throws: a failed read is "hidden", the default — a chat must not fail to load,
 *  nor a turn to run, over whether to show the thinking. */
export async function showsReasoning(userId: string): Promise<boolean> {
  try {
    const [row] = await db.select({ own: users.showReasoning }).from(users).where(eq(users.id, userId)).limit(1);
    return resolveShowReasoning(row?.own, row?.own == null ? await getSetting("reasoning_visible_default") : null);
  } catch {
    return false;
  }
}
