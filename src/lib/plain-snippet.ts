/** A message excerpt as a person reads it: the Markdown marks gone, a link as its
 *  words, a sandbox path as its file name. The `<<…>>` match marks survive. */
export function plainSnippet(s: string): string {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\/workspace\/(?:[^\s)]*\/)?([^\s/)]+)/g, "$1")
    .replace(/(^|\n)\s*(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+[.)]\s+)/g, "$1")
    // A list the server flattened onto one line: its markers become a quiet dot,
    // and the first one after a colon simply goes.
    .replace(/:\s+[-*+•]\s+/g, ": ")
    .replace(/(?<!\d)\s+[-*+•]\s+(?=\S)/g, " · ")
    .replace(/\*\*|__|~~|`+/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,;:!?)]|$)/g, "$1$2")
    .replace(/\s*\|\s*/g, " · ")
    .replace(/(?:\s*·\s*)*-{3,}(?:\s*·\s*-{3,})*/g, "")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
