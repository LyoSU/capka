import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { StreamListener } from "@/lib/event-stream";
import { toUIMessages } from "@/lib/chat/presenter";

/**
 * The stub's #files turn, replayed through the real hook: a sentence, three tool calls
 * whose arguments are too big for NOTIFY (a truncated marker → a reload), then the
 * answer. The reload returned the runner's 1-5 s old snapshot and the hook adopted it,
 * so "Створюю файли зі звітом." went back to "Створюю файли зі" on screen. Asserted
 * here on every render: the reply's text only ever grows, and it ends as the
 * presenter's shape of the stored row — the reply a reload draws.
 */
let listener: StreamListener;
vi.mock("@/lib/event-stream", () => ({ subscribeEvents: (l: StreamListener) => { listener = l; return () => {}; } }));
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const messages = (await import("../../../messages/en.json")).default;
  const t = actual.createTranslator({ locale: "en", messages, namespace: "chat.hook" });
  return { ...actual, useTranslations: () => t };
});

import { useBackgroundChat } from "@/hooks/use-background-chat";

const SAID = "Створюю файли зі звітом.";
const ANSWER = "Готово, я підготував чотири файли.";
const call = { type: "tool-call", id: "w1", name: "write_file", input: { path: "Звіт.md" } };
const result = { type: "tool-result", id: "w1", name: "write_file", output: { ok: true } };
const row = (parts: unknown[], meta: Record<string, unknown>) => toUIMessages([
  { id: "u1", role: "user", content: "#files", metadata: {}, createdAt: new Date(0), platform: "web" },
  { id: "a1", role: "assistant", content: "", metadata: { parts, ...meta }, createdAt: new Date(0), platform: "web" },
]);

let branch: unknown[] = [];
let turn: unknown[] = [];
const texts: string[] = [];
const textOf = (m?: { parts: { type: string; text?: string }[] }) => (m?.parts ?? []).filter((p) => p.type === "text").map((p) => p.text).join("¶");

let api: ReturnType<typeof useBackgroundChat>;
let root: Root;
function Probe() {
  const chat = useBackgroundChat({ chatId: "c1" });
  useEffect(() => { api = chat; texts.push(textOf(chat.messages.find((m) => m.id === "a1"))); });
  return null;
}
const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const emit = async (event: Record<string, unknown>, wait = 0) => {
  await act(async () => { listener.onMessage!({ chatId: "c1", taskId: "t1", messageId: "a1", ...event } as never); });
  await settle(wait);
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("window", { HTMLIFrameElement: class {}, dispatchEvent() {} });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/chat?chatId=c1") return Response.json(branch);
    if (url.startsWith("/api/chat?chatId=c1&messageId=")) return Response.json(turn);
    return Response.json(null);
  });
});
afterAll(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("a streaming reply never takes back a word", () => {
  it("#files: a reload with an older snapshot leaves the drawn sentence, and the end is the reload's shape", async () => {
    branch = row([], {}).slice(0, 1);
    root = createRoot({ nodeType: 1, tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", textContent: "", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement);
    await act(async () => { root.render(createElement(Probe)); });
    await settle();

    await emit({ type: "task:start", seq: 0 });
    await emit({ type: "task:text-delta", seq: 1, delta: "Створюю файли зі " });
    await emit({ type: "task:text-delta", seq: 2, delta: "звітом." }, 300);
    await emit({ type: "task:tool-input-start", seq: 3, toolCallId: "w1", toolName: "write_file" });
    expect(textOf(api.messages.at(-1))).toBe(SAID);

    // The runner's last save holds half the sentence; the call's arguments overflow NOTIFY.
    branch = row([{ type: "text", text: "Створюю файли зі " }], { status: "running", streamSeq: 1 });
    await emit({ type: "task:tool-call", seq: 4, _truncated: true }, 300);
    expect(textOf(api.messages.at(-1))).toBe(SAID);

    // The next save covers the call: adopted, and the result past the gap replays onto it.
    branch = row([{ type: "text", text: SAID }, call], { status: "running", streamSeq: 4 });
    await emit({ type: "task:tool-result", seq: 5, toolCallId: "w1", toolName: "write_file", result: { ok: true } }, 600);
    await emit({ type: "task:text-delta", seq: 6, delta: ANSWER }, 800);

    turn = row([{ type: "text", text: SAID }, call, result, { type: "text", text: ANSWER }], { status: "completed" });
    await emit({ type: "task:finish", status: "completed" }, 50);

    const seen = texts.filter((t, i) => t !== texts[i - 1]);
    for (let i = 1; i < seen.length; i++) expect(seen[i].startsWith(seen[i - 1]), `${seen[i - 1]} → ${seen[i]}`).toBe(true);
    expect(textOf(api.messages.at(-1))).toBe(textOf(turn.at(-1) as never));
    expect(seen.at(-1)).toBe(`${SAID}¶${ANSWER}`);
  });
});
