/**
 * When a reply stops being a bubble and becomes a document.
 *
 * The rule (Dense mockup: "the conclusion goes in the bubble, everything longer becomes
 * a document"): a FINISHED reply is a document when it is long (over ~1500 characters),
 * or when it is a structured piece — three or more headings, or a table of more than
 * six rows. Its first paragraph stays in the bubble as the lead when that paragraph is
 * plain prose and short; the whole text opens in the reader from one card.
 *
 * A reply still streaming is never folded: the reader would watch text vanish into a
 * card mid-sentence.
 */
export type ReplyDoc = { lead: string | null; title: string | null; words: number };

const LONG_CHARS = 1500;
const LEAD_CHARS = 280;

export function replyDoc(text: string): ReplyDoc | null {
  const lines = text.split("\n");
  const headings = lines.filter((l) => /^#{1,4}\s+\S/.test(l));
  const tableRows = lines.filter((l) => /^\s*\|.*\|\s*$/.test(l)).length;
  const structured = headings.length >= 3 || tableRows > 8; // header + rule + more than six rows
  if (text.length < LONG_CHARS && !structured) return null;
  if (text.length < 400) return null;
  const first = text.trim().split(/\n\s*\n/)[0]?.trim() ?? "";
  const plain = first && !/^(#|\||[-*+]\s|\d+[.)]\s|```|>)/.test(first) && first.length <= LEAD_CHARS;
  const title = headings[0]?.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim() || null;
  return { lead: plain ? first : null, title, words: text.split(/\s+/).filter(Boolean).length };
}
