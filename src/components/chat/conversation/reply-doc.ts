/**
 * How a reply is laid out in the conversation (Dense mockup): prose in bubbles, each
 * table lifted into its own small card ("У розмові три рядки"), and — "Усе довше стає
 * документом" — everything from the line where the reply becomes long or structured on
 * folded into ONE document card.
 *
 * The same function decides while the reply streams and once it is done, and it only
 * ever ADDS: the cut into the document is made at a line, from what precedes that line
 * and the line's own start, so the part above the cut is never re-laid out — a table
 * card stays where it grew, the bubbles above the card stay as they were, and a reply
 * that is a document mid-stream ends as the same document. `live` only withholds the
 * unfinished last line when it may yet become a table row, a heading or a file path.
 */
export type ReplyDoc = { title: string | null; words: number; text: string };
export type ReplySegment = { kind: "prose" | "table"; text: string };
export type ReplyLayout = { segments: ReplySegment[]; doc: ReplyDoc | null };

const LONG_CHARS = 1200;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^#{1,4}\s+\S/;
// A row starts with a pipe and has at least one more; the trailing pipe is optional in GFM.
const TABLE_ROW = /^\s*\|.*\|/;
const PIPE = /^\s*\|/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
// A list item that is only a workspace path: the files card lists it, the bubble need not.
// Under four columns of indent, so a line of indented code is never one.
const PATH_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])\s+(?:`\/workspace\/[^`]+`|\/workspace\/\S+)\s*$/;
// An unfinished last line that may still turn into a row, a heading or a path item —
// a bare list marker (`-`, `1`, `1. `) included, so it never shows and then vanishes.
const HOLD = /^\s*(?:\||#|(?:[-*+]|\d+[.)]?)(?:\s+`?)?$|(?:[-*+]|\d+[.)])\s+`?\/)/;

const closes = (fence: string, f: string | undefined) => !!f && f[0] === fence[0] && f.length >= fence.length;

/** The reply cut into prose runs and GFM tables, fences respected (a `|` line inside a
 *  code block is code). A table is its header row, its rule row and the rows after. */
export function replySegments(text: string, live = false): ReplySegment[] {
  let src = text;
  if (live) {
    const nl = src.lastIndexOf("\n");
    if (HOLD.test(src.slice(nl + 1))) src = src.slice(0, nl + 1);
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
      if (closes(fence, f)) fence = null;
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

/** The line the document starts at, or -1: the second heading, or the first block that
 *  starts past LONG_CHARS. Only a block's first line can be it (after a blank line, or
 *  a heading), never a line inside a code block, so a table or a list is not split. */
function docStart(lines: string[]): { cut: number; title: string | null } {
  let fence: string | null = null, title: string | null = null, at = 0;
  for (let i = 0; i < lines.length; at += lines[i].length + 1, i++) {
    const l = lines[i];
    const f = FENCE.exec(l)?.[1];
    if (fence) { if (closes(fence, f)) fence = null; continue; }
    const heading = HEADING.test(l);
    if ((heading && title !== null) || (l.trim() && at >= LONG_CHARS && !(lines[i - 1] ?? "").trim())) return { cut: i, title };
    if (heading) title = l.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim();
    if (f) fence = f;
  }
  return { cut: -1, title };
}

/** The whole layout of one reply's text. `files`: the reply's files are shown as their
 *  own card, so list items that only name a workspace path leave the prose — a reply
 *  that is just "here are the files" stays a bubble and a card, never a document. */
export function replyLayout(text: string, { live = false, files = false } = {}): ReplyLayout {
  let fence: string | null = null;
  // The unfinished last line is held BEFORE path items leave: a path line dropped
  // from the end would make the finished line above it "last", and held — taken back.
  const nl = text.lastIndexOf("\n");
  const src = live && HOLD.test(text.slice(nl + 1)) ? text.slice(0, nl + 1) : text;
  // Prose only: a fence's content (closed or still streaming) is never touched.
  const body = !files ? src : src.split("\n").filter((l) => {
    const f = FENCE.exec(l)?.[1];
    if (fence) { if (closes(fence, f)) fence = null; return true; }
    if (f) fence = f;
    return !!f || !PATH_ITEM.test(l);
  }).join("\n");
  const lines = body.split("\n");
  const { cut, title } = docStart(lines);
  if (cut < 0) return { doc: null, segments: replySegments(body, live) };
  return { doc: { title: title || null, text: src, words: text.split(/\s+/).filter(Boolean).length }, segments: replySegments(lines.slice(0, cut).join("\n")) };
}
