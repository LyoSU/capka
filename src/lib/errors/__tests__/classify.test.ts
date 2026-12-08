import { describe, it, expect } from "vitest";
import { classifyLLMError, isContextOverflowError, isTransientError } from "../friendly";

/**
 * Real reseller/gateway error strings seen in production beta logs. Non-technical
 * users wire up grey free gateways whose failures used to fall through to the
 * bland "unknown" message. They should classify into a meaningful category so
 * the user gets calm, actionable wording (and the owner/admin sees the raw "why"
 * in the detail). These are GENERAL patterns, not per-string hardcoding.
 *
 * Category choice also drives retry behaviour: only `rate_limited`/`network` are
 * treated as transient (the runner re-streams). A weekly quota or a check-in gate
 * is NOT transient — retrying wastes attempts — so it maps to `out_of_credits`.
 */
describe("classifyLLMError — reseller/gateway patterns", () => {
  it("treats an unsupported request format as a model-availability problem", () => {
    expect(classifyLLMError("Model qwen3-max is not supported for format oa-compat").category).toBe("model_unavailable");
  });

  it("treats a deprecated model as a model-availability problem", () => {
    expect(
      classifyLLMError("Error from provider: This model has been deprecated. It is recommended to migrate to xiaomi/mimo-v2.5").category,
    ).toBe("model_unavailable");
  });

  it("treats a weekly usage limit as an exhausted key (not a transient retry)", () => {
    expect(classifyLLMError("Weekly usage limit reached. Resets in 3 days.").category).toBe("out_of_credits");
    expect(isTransientError("Weekly usage limit reached. Resets in 3 days.")).toBe(false);
  });

  it("treats a daily check-in gate as an exhausted key, not retryable", () => {
    const raw = "daily discord check-in required; run /checkin in the server to unlock your key for today";
    expect(classifyLLMError(raw).category).toBe("out_of_credits");
    expect(isTransientError(raw)).toBe(false);
  });

  it("treats a saturated upstream group as rate limiting (genuinely transient)", () => {
    expect(classifyLLMError("Current group upstream load is saturated, please try again later").category).toBe("rate_limited");
    expect(isTransientError("Current group upstream load is saturated, please try again later")).toBe(true);
  });

  it("an overflow quoting 429/402 as token counts stays an overflow, with or without a status", () => {
    const text = "This model's maximum context length is 128000 tokens. However, your messages resulted in 130,429 tokens (402 in the functions).";
    expect(classifyLLMError(new Error(text)).category).toBe("context_too_long");
    expect(classifyLLMError(Object.assign(new Error(text), { statusCode: 400 })).category).toBe("context_too_long");
    expect(isContextOverflowError(Object.assign(new Error(text), { statusCode: 400 }))).toBe(true);
  });

  it("reads the structured status before a number in the text", () => {
    expect(classifyLLMError(Object.assign(new Error("nothing to go on"), { statusCode: 402 })).category).toBe("out_of_credits");
    expect(classifyLLMError(Object.assign(new Error("nothing to go on"), { statusCode: 403 })).category).toBe("invalid_key");
    expect(classifyLLMError(Object.assign(new Error("nothing to go on"), { status: 429 })).category).toBe("rate_limited");
    // A 400 quoting "429" is not a rate limit; the text digit counts only with no status.
    expect(classifyLLMError(Object.assign(new Error("bad field: 429"), { statusCode: 400 })).category).toBe("unknown");
    expect(classifyLLMError("Error 429").category).toBe("rate_limited");
    expect(classifyLLMError("HTTP 402").category).toBe("out_of_credits");
  });

  it("a provider's own wording outranks a status shared by several buckets", () => {
    // OpenAI's insufficient_quota arrives as a 429.
    const quota = Object.assign(new Error("You exceeded your current quota, please check your plan and billing details."), { statusCode: 429 });
    expect(classifyLLMError(quota).category).toBe("out_of_credits");
  });

  it("still surfaces the raw provider text as the admin/owner detail", () => {
    const raw = "Weekly usage limit reached. Resets in 3 days.";
    expect(classifyLLMError(raw).adminDetail).toContain("Weekly usage limit");
  });
});
