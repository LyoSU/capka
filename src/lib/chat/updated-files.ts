import { replyFiles } from "./artifacts";
import { withoutReplies } from "./quick-replies";
import { isKnownToolName, stripPseudoToolCalls } from "./pseudo-tool-call";

type Row = { id: string; role: string; parts: readonly { type: string; text?: string }[]; metadata?: unknown };

/**
 * The files each reply shows that an earlier reply on the page already showed: one
 * file changed again, not a new one — its tile says "Updated" instead of introducing
 * it twice. Read from the transcript alone, with the same list the tiles draw
 * (`replyFiles` over every word of the turn and its `touchedFiles`); a reply names a
 * file only when it made or changed it (the prompt's hand-back rule), so a later
 * tile for the same path is that file updated. By row id, the paths joined by "\n",
 * so each row's prop is a string a memoized row can compare.
 */
export function filesShownBefore(rows: readonly Row[]): Map<string, string> {
  const seen = new Set<string>();
  const out = new Map<string, string>();
  for (const m of rows) {
    if (m.role !== "assistant") continue;
    const text = m.parts.map((p) => (p.type === "text" && p.text ? withoutReplies(stripPseudoToolCalls(p.text, isKnownToolName)) : "")).join("\n\n");
    const files = replyFiles(text, (m.metadata as { touchedFiles?: string[] } | undefined)?.touchedFiles);
    const again = files.filter((f) => seen.has(f));
    if (again.length) out.set(m.id, again.join("\n"));
    for (const f of files) seen.add(f);
  }
  return out;
}
