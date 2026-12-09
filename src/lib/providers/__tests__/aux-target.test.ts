import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `resolveAuxTarget` decides where the background passes run. Its whole job is a
 * fallback, and the fallback is the part that must never fail loudly: a setting
 * pointing at a disconnected provider has to cost a chat title nothing.
 *
 * The happy path (a ref that resolves) belongs to `resolveUserModelInfo` and is
 * exercised where that is; what is checked here is every way the answer degrades
 * back to the conversation's own model.
 */
const { getAuxModelRef, warn } = vi.hoisted(() => ({
  getAuxModelRef: vi.fn(async (): Promise<string | null> => null),
  warn: vi.fn(),
}));

vi.mock("@/lib/settings", () => ({
  getAuxModelRef,
  getMasterKey: vi.fn(async () => "k"),
  sharedKeyEnabled: vi.fn(async () => true),
  getModelMaxPrice: vi.fn(async () => 0),
  getBlockPrivateProviderUrls: vi.fn(async () => false),
}));
vi.mock("@/lib/log", () => ({ log: { warn, error: vi.fn(), info: vi.fn() } }));
// Any ref that gets as far as a lookup fails here — which is the disconnected /
// deleted-connection case the fallback exists for.
vi.mock("@/lib/db", () => ({
  db: { select: () => { throw new Error("connection is gone"); } },
}));

import { resolveAuxTarget, pickAuxTarget, lightSibling, type AuxTarget } from "../resolve";

const turn = {
  model: { modelId: "claude-opus-5" } as never,
  provider: "anthropic",
  modelId: "claude-opus-5",
  configId: "cfg-turn",
  isShared: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  getAuxModelRef.mockResolvedValue(null);
});

describe("resolveAuxTarget", () => {
  it("runs background work on the conversation's own model when nothing is set and no light model can be found", async () => {
    // Nothing set: the light-model lookup runs, finds the connection gone, and stays quiet.
    await expect(resolveAuxTarget("user-1", turn)).resolves.toBe(turn);
    expect(warn).not.toHaveBeenCalled();
  });

  it("falls back to the turn's model when the configured one no longer resolves", async () => {
    getAuxModelRef.mockResolvedValue("cfg-gone:some-model");

    await expect(resolveAuxTarget("user-1", turn)).resolves.toEqual(turn);
    // Warned, not thrown: the admin needs to know the setting is stale, the user
    // must not lose their chat title over it.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("falls back when the setting itself cannot be read", async () => {
    getAuxModelRef.mockRejectedValue(new Error("settings table is locked"));

    await expect(resolveAuxTarget("user-1", turn)).resolves.toBe(turn);
  });
});

/**
 * The key-pool rule, on its own because it is a SECURITY property rather than a
 * robustness one, and tested through the pure half (`pickAuxTarget`) for the same
 * reason the compaction/title modules split their assembly from their I/O.
 */
describe("pickAuxTarget", () => {
  const aux = (isShared: boolean): AuxTarget => ({
    model: { modelId: "cheap-model" } as never,
    provider: "openai",
    modelId: "cheap-model",
    configId: "cfg-aux",
    isShared,
  });

  it("uses the background model when it sits on the same key pool", () => {
    expect(pickAuxTarget({ ...turn, isShared: true }, aux(true))).toEqual({ target: aux(true) });
    expect(pickAuxTarget({ ...turn, isShared: false }, aux(false))).toEqual({ target: aux(false) });
  });

  it("declines a shared-key background model for an own-key turn", () => {
    // The dangerous direction: own-key turns are never budget-gated, so honouring
    // this would spend the admin's key with no hold and past every cap.
    const { target, declined } = pickAuxTarget({ ...turn, isShared: false }, aux(true));
    expect(target.modelId).toBe("claude-opus-5");
    expect(declined).toBe("other_key_pool");
  });

  it("declines an own-key background model for a shared-key turn", () => {
    const { target, declined } = pickAuxTarget({ ...turn, isShared: true }, aux(false));
    expect(target.modelId).toBe("claude-opus-5");
    expect(declined).toBe("other_key_pool");
  });

  it("declines a model that did not resolve at all", () => {
    expect(pickAuxTarget(turn, null)).toEqual({ target: turn, declined: "unresolved" });
  });
});

/** The default when no `aux_model` is set: a light model from the turn's own connection. */
describe("lightSibling", () => {
  const m = (id: string, prompt = 0, name = id) => ({ id, name, provider: "x", context: 200_000, pricing: { prompt, completion: prompt * 5 } });

  it("picks the vendor's light model on a direct connection, newest first", () => {
    const listed = [m("claude-opus-5", 5, "Claude Opus 5"), m("claude-sonnet-5-5", 2, "Claude Sonnet 5.5"),
      m("claude-3-5-haiku-20241022", 0.8, "Claude Haiku 3.5"), m("claude-haiku-5-5", 0.1, "Claude Haiku 5.5")];
    expect(lightSibling("claude-sonnet-5-5", listed)).toBe("claude-haiku-5-5");
  });

  it("stays with the same vendor on a relay, whatever is cheapest elsewhere", () => {
    const listed = [m("anthropic/claude-sonnet-5.5", 2), m("anthropic/claude-haiku-5.5", 0.1),
      m("somelab/tiny-mini", 0.01), m("google/gemini-3-flash-lite", 0.02)];
    expect(lightSibling("anthropic/claude-sonnet-5.5", listed)).toBe("anthropic/claude-haiku-5.5");
  });

  it("prefers the turn's own generation, and skips models that are not for chat", () => {
    const listed = [m("gpt-5.6", 2), m("gpt-4o-mini", 0.15), m("gpt-5.6-mini", 0.3), m("gpt-5.6-nano", 0.05),
      m("gpt-5.6-mini-tts", 0.1), m("gpt-5.6-mini-transcribe", 0.1)];
    expect(lightSibling("gpt-5.6", listed)).toBe("gpt-5.6-mini");
  });

  it("does not read a light word inside another word", () => {
    // "gemini" holds "mini"; "minimax" starts with it.
    expect(lightSibling("gemini-3-pro", [m("gemini-3-pro", 2), m("gemini-3-flash", 0.3), m("minimax-m2", 0.2)])).toBeNull();
  });

  it("returns nothing when the turn is light already, or the light model is not cheaper", () => {
    expect(lightSibling("claude-haiku-5-5", [m("claude-haiku-5-5", 0.1), m("claude-3-haiku", 0.25)])).toBeNull();
    expect(lightSibling("acme-large", [m("acme-large", 0.1), m("acme-mini", 0.5)])).toBeNull();
    // Unknown prices do not block the pick: a direct listing often carries none.
    expect(lightSibling("acme-large", [m("acme-large"), m("acme-mini")])).toBe("acme-mini");
  });
});
