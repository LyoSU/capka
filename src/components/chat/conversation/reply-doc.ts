/**
 * How a reply is laid out in the conversation (Dense mockup), decided the same way
 * while it streams and once it is done, so a reply takes its final shape as it grows
 * instead of jumping into it at the end.
 *
 * "У хмарці — висновок. Усе довше стає документом": a reply that is long or is a
 * structured piece becomes ONE document card, with its first paragraph left in a
 * bubble as the lead when that paragraph is short plain prose. Structured means two
 * or more headings, or two or more kinds of structure at once (a table, a code block,
 * a list). Everything else stays in bubbles, with each table lifted out into its own
 * small card ("У розмові три рядки").
 *
 * While streaming, what is not yet a settled shape is held back rather than shown raw:
 * a table row still being written, and a header row whose rule has not arrived. The
 * decisions are monotonic in the text (length, headings and kinds only grow), so a
 * reply that is a document mid-stream is a document at the end.
 */
export type ReplyDoc = { lead: string | null; title: string | null; words: number };
export type ReplySegment = { kind: "prose" | "table"; text: string };
export type ReplyLayout = { segments: ReplySegment[]; doc: ReplyDoc | null };

const LONG_CHARS = 1200;
const LEAD_CHARS = 280;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
// A row starts with a pipe and has at least one more; the trailing pipe is optional in GFM.
const TABLE_ROW = /^\s*\|.*\|/;
const PIPE = /^\s*\|/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
// A list item that is only a workspace path: the files card lists it, the bubble need not.
// Under four columns of indent, so a line of indented code is never one.
const PATH_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])\s+(?:`\/workspace\/[^`]+`|\/workspace\/\S+)\s*$/;

/** The reply cut into prose runs and GFM tables, fences respected (a `|` line inside a
 *  code block is code). A table is its header row, its rule row and the rows after.
 *  `live`: the text is still arriving — a trailing row without its newline, or a run of
 *  pipe lines not yet a table, is held back instead of rendered as raw pipes. */
export function replySegments(text: string, live = false): ReplySegment[] {
  let src = text;
  if (live) {
    const nl = src.lastIndexOf("\n");
    if (PIPE.test(src.slice(nl + 1))) src = src.slice(0, nl + 1);
  }
  const lines = src.split("\n");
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
    // A header (and maybe a half rule) waiting for the rest: everything left is pipes.
    if (live && PIPE.test(l) && lines.slice(i).every((x) => !x.trim() || PIPE.test(x))) break;
    prose.push(l);
  }
  push("prose", prose);
  return out;
}

/** Is this reply a document, and what leads it? `live`: the first paragraph counts as
 *  a lead only once a blank line has closed it. */
export function replyDoc(text: string, live = false): ReplyDoc | null {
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
  const trimmed = text.trim();
  const cut = trimmed.search(/\n\s*\n/);
  const first = (cut < 0 ? (live ? "" : trimmed) : trimmed.slice(0, cut)).trim();
  const plain = first && !/^(#|\||[-*+]\s|\d+[.)]\s|```|~~~|>)/.test(first) && !first.includes("\n|") && first.length <= LEAD_CHARS;
  const heading = lines.find((l) => /^#{1,4}\s+\S/.test(l));
  const title = heading?.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim() || null;
  return { lead: plain ? first : null, title, words: text.split(/\s+/).filter(Boolean).length };
}

/** The whole layout of one reply's text. `files`: the reply's files are shown as their
 *  own card, so list items that only name a workspace path leave the prose — a reply
 *  that is just "here are the files" stays a bubble and a card, never a document. */
export function replyLayout(text: string, { live = false, files = false } = {}): ReplyLayout {
  let fence: string | null = null;
  // Prose only: a fence's content (closed or still streaming) is never touched.
  const body = !files ? text : text.split("\n").filter((l) => {
    const f = FENCE.exec(l)?.[1];
    if (fence) { if (f && f[0] === fence[0] && f.length >= fence.length) fence = null; return true; }
    if (f) fence = f;
    return !!f || !PATH_ITEM.test(l);
  }).join("\n");
  const doc = replyDoc(body, live);
  if (doc) return { doc, segments: doc.lead ? [{ kind: "prose", text: doc.lead }] : [] };
  return { doc: null, segments: replySegments(body, live) };
}
