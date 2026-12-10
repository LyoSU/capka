/** Pure, for the bar and the server alike (lib/chat/pins.ts). */

/** Pins one chat may hold, counted on the branch shown (the bar's own list). */
export const PIN_LIMIT = 20;
const SNIPPET_MAX = 140;

export type Pin = { id: string; text: string; kind?: "code" | "table" };

const FENCE = /^\s*(```|~~~)/;
const TABLE = /^\s*\|.*\|\s*$/;

/**
 * One line of plain text for the bar: markdown stripped, cut with an ellipsis. A
 * message with no words left (only code or a table) says what it holds instead; one
 * with only files is named by its first file, as is one whose text is only the words
 * the composer puts in for files sent alone (`auto`, chat.hook.processFiles).
 */
export function pinSnippet(content: string, files?: { name: string }[], auto: string[] = []): Omit<Pin, "id"> {
  if (files?.length && auto.includes(content.trim())) return { text: files[0].name };
  let fenced = false, code = false, table = false;
  const words: string[] = [];
  for (const raw of content.split("\n")) {
    if (FENCE.test(raw)) { fenced = !fenced; code = true; continue; }
    if (fenced) { code = true; continue; }
    if (TABLE.test(raw)) { table = true; continue; }
    if (/^\s*([-*_]\s*){3,}$/.test(raw)) continue;
    words.push(raw
      .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)*/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      // A sandbox path as its file name, as every other excerpt shows it (plain-snippet).
      .replace(/\/workspace\/(?:[^\s)]*\/)?([^\s/)]+)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/(\*\*|__|~~|[*`])/g, ""));
  }
  const text = words.join(" ").replace(/\s+/g, " ").trim();
  if (text) return { text: text.length > SNIPPET_MAX ? `${text.slice(0, SNIPPET_MAX - 1).trimEnd()}…` : text };
  if (files?.length) return { text: files[0].name };
  return code ? { text: "", kind: "code" } : table ? { text: "", kind: "table" } : { text: "" };
}
