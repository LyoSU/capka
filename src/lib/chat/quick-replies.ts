/**
 * Quick replies: when a reply ends with a question that has a few natural answers,
 * the model may put them on its last line as `<replies>Так, зроби|Ні</replies>`
 * (one sentence in SYSTEM_PROMPT teaches it). The line is never drawn — the reply
 * shows without it, and its last answer offers them as buttons that send the text
 * as the person's own message. It lives in the stored text itself, so a reload
 * reads exactly what the live turn read, and costs only the few tokens written.
 */
const CLOSED = /<replies>([\s\S]*?)<\/replies>/gi;
// Still being written: an opening tag with no close yet, or the tag itself half-typed.
const OPEN = /<replies>[\s\S]*$/i;
const PARTIAL = /<(?:r(?:e(?:p(?:l(?:i(?:e(?:s)?)?)?)?)?)?)?$/i;

const MAX = 3;
const MAX_CHARS = 40;

/** The text without any replies line, and the answers its last one offers. */
export function splitReplies(text: string): { text: string; replies: string[] } {
  if (!text.includes("<")) return { text, replies: [] };
  let last: string | null = null;
  const stripped = text
    .replace(CLOSED, (_, inner: string) => { last = inner; return ""; })
    .replace(OPEN, "")
    .replace(PARTIAL, "");
  if (stripped === text) return { text, replies: [] };
  const replies = (last ?? "")
    .split("|")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s, i, all) => s && s.length <= MAX_CHARS && all.indexOf(s) === i)
    .slice(0, MAX);
  return { text: stripped.replace(/\s+$/, ""), replies: replies.length >= 2 ? replies : [] };
}

/** The text as drawn: without any replies line. */
export const withoutReplies = (text: string) => splitReplies(text).text;
