/**
 * How a finished reply is laid out in the conversation (Dense mockup).
 *
 * "У хмарці — висновок. Усе довше стає документом": a reply that is long or is a
 * structured piece becomes ONE document card that opens the reader, with its first
 * paragraph left in a bubble as the lead when that paragraph is short plain prose.
 * Structured means two or more headings, or two or more kinds of structure at once
 * (a table, a code block, a list) — a reply carrying a table AND code AND a list is a
 * document, not a wide card. A reply still streaming is never folded: the reader would
 * watch text vanish into a card mid-sentence.
 *
 * Everything else stays in bubbles, with each table lifted out of the bubble into its
 * own small card ("У розмові три рядки"): see `replySegments`.
 */
export type ReplyDoc = { lead: string | null; title: string | null; words: number };
export type ReplySegment = { kind: "prose" | "table"; text: string };

const LONG_CHARS = 1200;
const LEAD_CHARS = 280;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The reply cut into prose runs and GFM tables, fences respected (a `|` line inside a
 *  code block is code). A table is its header row, its rule row and the rows after. */
export function replySegments(text: string): ReplySegment[] {
  const lines = text.split("\n");
  const out: ReplySegment[] = [];
  const push = (kind: ReplySegment["kind"], body: string[]) => {
    const t = body.join("\n");
    if (!t.trim()) return;
    const last = out[out.length - 1];
    if (last?.kind === kind && kind === "prose") last.text += `\n${t}`;
    else out.push({ kind, text: t });
  };
  let prose: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE.exec(l)?.[1];
    if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length) fence = null;
      prose.push(l);
      continue;
    }
    if (f) { fence = f; prose.push(l); continue; }
    if (TABLE_ROW.test(l) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      let j = i + 2;
      while (j < lines.length && TABLE_ROW.test(lines[j])) j++;
      push("prose", prose);
      prose = [];
      push("table", lines.slice(i, j));
      i = j - 1;
      continue;
    }
    prose.push(l);
  }
  push("prose", prose);
  return out;
}

export function replyDoc(text: string): ReplyDoc | null {
  if (text.length < 300) return null;
  const segments = replySegments(text);
  const prose = segments.filter((s) => s.kind === "prose").map((s) => s.text).join("\n");
  const lines = prose.split("\n");
  let inFence = false;
  let headings = 0, lists = 0, code = 0;
  for (const l of lines) {
    if (FENCE.test(l)) { if (!inFence) code++; inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^#{1,4}\s+\S/.test(l)) headings++;
    if (/^\s*([-*+]|\d+[.)])\s+\S/.test(l)) lists++;
  }
  const kinds = Number(segments.some((s) => s.kind === "table")) + Number(code > 0) + Number(lists > 1);
  if (text.length < LONG_CHARS && headings < 2 && kinds < 2) return null;
  const first = text.trim().split(/\n\s*\n/)[0]?.trim() ?? "";
  const plain = first && !/^(#|\||[-*+]\s|\d+[.)]\s|```|~~~|>)/.test(first) && !first.includes("\n|") && first.length <= LEAD_CHARS;
  const heading = lines.find((l) => /^#{1,4}\s+\S/.test(l));
  const title = heading?.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim() || null;
  return { lead: plain ? first : null, title, words: text.split(/\s+/).filter(Boolean).length };
}
