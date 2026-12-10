import { describe, it, expect, vi, beforeAll, afterEach, afterAll } from "vitest";
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { StreamListener } from "@/lib/event-stream";

/**
 * Stop freezes the reply on the frame of the click. The cancel reaches the worker a
 * beat later, and whatever it streamed in that beat still arrives — applying it read
 * as "Stop did not stop", and a reload that found the row still running adopted the
 * turn again, Stop button and all. The rule: after Stop nothing more of that turn is
 * drawn or adopted. Its task:finish settles the row's status and figures; the reply
 * itself changes only when the server says the turn COMPLETED (it finished before the
 * Stop reached it). The runner persists exactly what it had published when the abort
 * fired (runner.cancel.e2e asserts it).
 */
let listener: StreamListener;
vi.mock("@/lib/event-stream", () => ({ subscribeEvents: (l: StreamListener) => { listener = l; return () => {}; } }));
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const messages = (await import("../../../messages/en.json")).default;
  const t = actual.createTranslator({ locale: "en", messages, namespace: "chat.hook" });
  return { ...actual, useTranslations: () => t };
});

import { useBackgroundChat, type TranscriptMessage } from "@/hooks/use-background-chat";

const msg = (id: string, role: string, text = id, metadata?: Record<string, unknown>): TranscriptMessage =>
  ({ id, role, parts: [{ type: "text", text }], metadata });
const running = (text: string, seq: number) => msg("a1", "assistant", text, { taskStatus: "running", taskId: "t1", streamSeq: seq });

let branch: TranscriptMessage[] = [];
let turn: TranscriptMessage[] = [];
const cancels: string[] = [];
const bodies: { shown: { messageId: string; text: number; reasoning: number }[] }[] = [];
// Holds the send's POST open, so a Stop can land before it says which task it made.
let sendGate: Promise<void> | null = null;
// Holds the cancel request open, so the moment between the click and its answer is observable.
let cancelGate: Promise<void> | null = null;

const fakeDocument = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
const container = {
  nodeType: 1, tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", textContent: "",
  ownerDocument: fakeDocument, addEventListener() {}, removeEventListener() {},
};

let api: ReturnType<typeof useBackgroundChat>;
let root: Root | undefined;

function Probe() {
  const chat = useBackgroundChat({ chatId: "c1" });
  useEffect(() => { api = chat; });
  return null;
}

const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const emit = async (event: Record<string, unknown>) => {
  await act(async () => { listener.onMessage!({ chatId: "c1", taskId: "t1", ...event } as never); });
};
const text = () => (api.messages.find((m) => m.id === "a1")!.parts[0] as { text: string }).text;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("window", { HTMLIFrameElement: class {}, dispatchEvent() {} });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.endsWith("/cancel")) {
      cancels.push(url);
      bodies.push(JSON.parse(String(init.body)));
      if (cancelGate) await cancelGate;
      return Response.json({ ok: true });
    }
    if (init?.method === "POST" && url === "/api/chat") {
      if (sendGate) await sendGate;
      return Response.json({ taskId: "t9" });
    }
    if (url === "/api/chat?chatId=c1") return Response.json(branch);
    if (url.startsWith("/api/chat?chatId=c1&messageId=")) return Response.json(turn);
    if (url.startsWith("/api/tasks?chatId=c1")) return Response.json(null);
    return Response.json(null);
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  cancels.length = 0;
  bodies.length = 0;
  cancelGate = null;
  sendGate = null;
});

afterAll(() => vi.unstubAllGlobals());

async function mountRunning() {
  branch = [msg("u1", "user"), running("Hello ", 1)];
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => { root!.render(createElement(Probe)); });
  await wait(10);
  expect(api.status).toBe("running");
  await emit({ type: "task:text-delta", messageId: "a1", delta: "there ", seq: 2 });
  await wait(500);
  expect(text()).toBe("Hello there ");
}

describe("Stop", () => {
  it("goes idle on the click, before the cancel request answers", async () => {
    await mountRunning();
    let open!: () => void;
    cancelGate = new Promise((r) => { open = r; });
    let stopped!: Promise<void>;
    await act(async () => { stopped = api.stop(); });
    expect(api.status).toBe("idle");
    await act(async () => { open(); await stopped; });
    cancelGate = null;
    expect(cancels).toEqual(["/api/tasks/t1/cancel"]);
  });

  it("ignores the stopped turn's late deltas, already-queued ones included", async () => {
    await mountRunning();
    // Arrived just before the click and still held by the pacer.
    await emit({ type: "task:text-delta", messageId: "a1", delta: "late words still in the pacer ", seq: 3 });
    await act(async () => { await api.stop(); });
    await emit({ type: "task:text-delta", messageId: "a1", delta: "and after the click ", seq: 4 });
    await wait(500);
    expect(text()).toBe("Hello there ");
    expect(api.status).toBe("idle");
  });

  it("never adopts the stopped turn again — not from a late event, not from a reload", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    // A redelivered start, then a reload that still finds the row running (the
    // worker has not finalized yet).
    await emit({ type: "task:start", messageId: "a1", seq: 0 });
    branch = [msg("u1", "user"), running("Hello there and more the server wrote ", 5)];
    await act(async () => { await api.reload(); });
    await wait(10);
    expect(api.status).toBe("idle");
    // The reload does not draw past the frozen frame either.
    expect(text()).toBe("Hello there ");
  });

  // The worker honours the Stop a beat after the click and keeps what it had sent by
  // then, which this client may not have drawn yet: the reply grew under the person's
  // eyes 2 s after "Stopped". The settled row brings its status and figures, not text.
  it("keeps the frozen reply at task:finish when the cancelled row holds more", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    turn = [msg("u1", "user"), msg("a1", "assistant", "Hello there and a second table", { taskStatus: "cancelled", usage: { input: 1, output: 2 } })];
    await emit({ type: "task:finish", messageId: "a1", status: "cancelled" });
    await wait(10);
    expect(text()).toBe("Hello there ");
    const meta = api.messages.find((m) => m.id === "a1")!.metadata;
    expect(meta).toMatchObject({ taskStatus: "cancelled", usage: { input: 1, output: 2 } });
    expect(api.status).toBe("idle");
    // A full reload of the same settled row holds it too.
    branch = [msg("u1", "user"), msg("a1", "assistant", "Hello there and a second table", { taskStatus: "cancelled" })];
    await act(async () => { await api.reload(); });
    await wait(10);
    expect(text()).toBe("Hello there ");
  });

  // A real model sends a few large deltas; the pacer shows them over seconds, so at the
  // click much of what the server emitted is not on screen. The cancel says how much
  // was, the server keeps the reply at that count, and a reload draws the same frame.
  it("reports the drawn frame with the cancel, and a reload of the row cut to it draws the same text", async () => {
    await mountRunning();
    const big = Array.from({ length: 40 }, (_, i) => `${i + 1}. item number ${i + 1} of a long list`).join("\n");
    await emit({ type: "task:text-delta", messageId: "a1", delta: big, seq: 3 });
    await wait(120);
    const drawn = text();
    expect(drawn.length).toBeGreaterThan("Hello there ".length);
    expect(drawn.length).toBeLessThan(("Hello there " + big).length);
    await act(async () => { await api.stop(); });
    await wait(300);
    expect(text()).toBe(drawn);
    expect(bodies[0].shown).toEqual([{ messageId: "a1", text: drawn.length, reasoning: 0 }]);
    // The page reloaded: a fresh mount reads the row as the server stored it.
    await act(async () => root!.unmount());
    const stored = ("Hello there " + big).slice(0, bodies[0].shown[0].text);
    branch = [msg("u1", "user"), msg("a1", "assistant", stored, { taskStatus: "cancelled" })];
    root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root!.render(createElement(Probe)); });
    await wait(10);
    expect(text()).toBe(drawn);
  });

  it("marks the frozen reply stopped at the click, and a reload of the still-running row keeps it", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    const status = () => api.messages.find((m) => m.id === "a1")!.metadata?.taskStatus;
    expect(status()).toBe("cancelled");
    branch = [msg("u1", "user"), running("Hello there and more ", 5)];
    await act(async () => { await api.reload(); });
    await wait(10);
    expect(status()).toBe("cancelled");
  });

  it("lets the server's snapshot win at settle, even when the turn completed before the cancel landed", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    turn = [msg("u1", "user"), msg("a1", "assistant", "Hello there, all of it", { taskStatus: "completed" })];
    await emit({ type: "task:finish", messageId: "a1", status: "completed" });
    await wait(10);
    expect(api.messages.find((m) => m.id === "a1")!.metadata?.taskStatus).toBe("completed");
    expect(text()).toBe("Hello there, all of it");
  });

  it("leaves the next turn streaming normally", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    turn = [msg("u1", "user"), msg("a1", "assistant", "Hello there", { taskStatus: "cancelled" })];
    await emit({ type: "task:finish", messageId: "a1", status: "cancelled" });
    await wait(10);
    // What the server holds once task:start is out (this tab reads it: it never drew the message).
    branch = [...turn, msg("u2", "user"), msg("a2", "assistant", "", { taskStatus: "running", taskId: "t2", streamSeq: 0 })];
    await emit({ type: "task:start", taskId: "t2", messageId: "a2", seq: 0 });
    await emit({ type: "task:text-delta", taskId: "t2", messageId: "a2", delta: "Fresh reply ", seq: 1 });
    await wait(500);
    expect(api.status).toBe("running");
    expect((api.messages.find((m) => m.id === "a2")!.parts[0] as { text: string }).text).toBe("Fresh reply ");
  });

  it("does not idle the next turn when the stopped one's finish lands after it started", async () => {
    await mountRunning();
    await act(async () => { await api.stop(); });
    await emit({ type: "task:start", taskId: "t2", messageId: "a2", seq: 0 });
    turn = [msg("u1", "user"), msg("a1", "assistant", "Hello there", { taskStatus: "cancelled" })];
    await emit({ type: "task:finish", messageId: "a1", status: "cancelled" });
    await wait(10);
    expect(api.status).toBe("running");
    expect(text()).toBe("Hello there ");
  });

  // On a slow phone the click often beats the send's POST: no task id exists yet
  // anywhere, and the probe finds nothing, so the turn used to run on, re-adopted.
  it("cancels a turn stopped before its send said which task it made", async () => {
    branch = [msg("u1", "user"), msg("a0", "assistant", "done")];
    root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root!.render(createElement(Probe)); });
    await wait(10);
    let open!: () => void;
    sendGate = new Promise((r) => { open = r; });
    let sent!: Promise<unknown>;
    await act(async () => { sent = api.sendMessage("go", "m"); });
    await act(async () => { await api.stop(); });
    expect(api.status).toBe("idle");
    // Its start can even beat the POST's answer.
    await emit({ type: "task:start", taskId: "t9", messageId: "a9", seq: 0 });
    await act(async () => { open(); await sent; });
    await wait(10);
    expect(cancels).toEqual(["/api/tasks/t9/cancel"]);
    expect(api.status).toBe("idle");
    await emit({ type: "task:text-delta", taskId: "t9", messageId: "a9", delta: "late ", seq: 1 });
    await wait(500);
    expect(api.status).toBe("idle");
    expect(api.messages.find((m) => m.id === "a9")?.parts ?? []).toEqual([]);
  });
});
