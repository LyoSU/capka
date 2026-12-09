import { describe, it, expect } from "vitest";
import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, streamText, tool, type ModelMessage } from "ai";
import { z } from "zod";
import { compactConversation } from "@/lib/chat/context/compactor";
import { contextManagementOptions, mergeProviderOptions, mergeUserRuns } from "@/lib/chat/context/provider-edits";
import { reasoningParams } from "@/lib/models/thinking";
import { wrapTurnContext } from "@/lib/chat/prompt";

/**
 * The compaction request must read the prefix the turn just cached. On Anthropic the
 * cached prefix is tools → system → messages, and a changed tool list, `tool_choice` or
 * thinking setting misses it. So this runs the REAL Anthropic provider on both requests,
 * shaped the way the runner shapes them, and compares the bytes that go on the wire up
 * to the conversation's cache breakpoint. Nothing is sent: the fetch records the body
 * and refuses the call.
 */
type Body = { tools?: unknown; tool_choice?: unknown; system?: unknown; thinking?: unknown; context_management?: unknown;
  messages: { role: string; content: { cache_control?: unknown }[] | string }[] };

function recorder() {
  const bodies: Body[] = [];
  const model = createAnthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "recorded" } }), { status: 400 });
    },
  })("claude-sonnet-5-5");
  return { bodies, model };
}

const hour = { anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } } } as const;
const system: ModelMessage[] = [
  { role: "system", content: "You are Capka.", providerOptions: hour },
  { role: "system", content: "The person is Oksana." },
];
const history = (): ModelMessage[] => [
  { role: "user", content: "Draft the Q3 letter." },
  { role: "assistant", content: [{ type: "text", text: "Drafted /workspace/q3.docx." }] },
  { role: "user", content: [{ type: "text", text: "Make it formal." }], providerOptions: hour },
];
const tools = {
  read_file: tool({ description: "Read a file", inputSchema: z.object({ path: z.string() }), execute: async () => "body" }),
  write_file: tool({ description: "Write a file", inputSchema: z.object({ path: z.string(), text: z.string() }), execute: async () => "ok" }),
};
const providerOptions = mergeProviderOptions(
  reasoningParams("anthropic", "balanced", null, "claude-sonnet-5-5"),
  contextManagementOptions("anthropic", 1_000_000, true) as Record<string, Record<string, unknown>>,
)!;

/** Every message up to and including the block that carries the last cache breakpoint. */
function cachedPrefix(b: Body) {
  const at = b.messages.findLastIndex((m) => Array.isArray(m.content) && m.content.some((p) => p.cache_control));
  const last = b.messages[at];
  const blocks = last.content as { cache_control?: unknown }[];
  return [...b.messages.slice(0, at), { ...last, content: blocks.slice(0, blocks.findLastIndex((p) => p.cache_control) + 1) }];
}

async function turnAndCompaction() {
  const { bodies, model } = recorder();
  const turnHistory = history();
  // The turn: the volatile turn context folded after the person's words (mergeUserRuns).
  const turn = streamText({
    model, tools, providerOptions: providerOptions as never, maxRetries: 0,
    messages: mergeUserRuns([...system, ...turnHistory, { role: "user", content: wrapTurnContext(["Today is 10 December."]) }], "anthropic"),
  });
  await Promise.resolve(turn.consumeStream()).catch(() => {});
  // The compaction: the same history objects, the reply, the instruction.
  const reply: ModelMessage = { role: "assistant", content: [{ type: "text", text: "Here is the formal version." }] };
  await compactConversation(model, system, mergeUserRuns([...turnHistory, reply], "anthropic"), false, undefined, { providerOptions, tools });
  return bodies;
}

describe("the compaction request shares the turn's cached prefix", () => {
  it("sends the same tools, tool choice, system, thinking and context edits, and the same messages up to the breakpoint", async () => {
    const [turn, compaction, ...more] = await turnAndCompaction();
    expect(more).toHaveLength(0);
    // Control: the turn really carried each part of the prefix being compared.
    expect(turn.tools).toHaveLength(2);
    expect(turn.thinking).toBeDefined();
    expect(turn.context_management).toBeDefined();
    expect(JSON.stringify(turn.messages.at(-1))).toContain("Today is 10 December.");

    for (const key of ["tools", "tool_choice", "system", "thinking", "context_management"] as const) {
      expect(JSON.stringify(compaction[key]), key).toBe(JSON.stringify(turn[key]));
    }
    expect(JSON.stringify(cachedPrefix(compaction))).toBe(JSON.stringify(cachedPrefix(turn)));
    // And the breakpoint closes the whole history, not just the system prompt.
    expect(cachedPrefix(turn)).toHaveLength(3);
    // What follows is the compaction's own: the reply and the instruction.
    expect(JSON.stringify(compaction.messages.slice(-2))).toContain("Here is the formal version.");
  });

  it("is why tool choice stays at the turn's default: \"none\" drops the tools from the request", async () => {
    const { bodies, model } = recorder();
    await generateText({ model, tools, toolChoice: "none", messages: history(), maxRetries: 0 }).catch(() => {});
    expect(bodies[0].tools).toBeUndefined();
  });
});
