import { describe, expect, it } from "vitest";
import { accountProblem, providerPayload, providerProblem } from "../setup-form";
import { PROVIDER_META, type ProviderName } from "@/lib/providers/registry";

const account = { signedIn: false, name: "Ada", email: "a@b.c", password: "12345678", tokenRequired: false, token: "" };
const keyed = (Object.keys(PROVIDER_META) as ProviderName[]).find((p) => PROVIDER_META[p].requiresKey && !PROVIDER_META[p].requiresBaseUrl)!;
const keyless = (Object.keys(PROVIDER_META) as ProviderName[]).find((p) => !PROVIDER_META[p].requiresKey && PROVIDER_META[p].requiresBaseUrl);

describe("accountProblem", () => {
  it("lets a complete sign-up through", () => expect(accountProblem(account)).toBeNull());
  it("wants every field before the password length", () => {
    expect(accountProblem({ ...account, name: " " })).toBe("account.allFieldsRequired");
    expect(accountProblem({ ...account, password: "short" })).toBe("account.passwordTooShort");
  });
  it("asks a resuming (signed-in) operator only for the token", () => {
    const resume = { ...account, signedIn: true, name: "", email: "", password: "" };
    expect(accountProblem(resume)).toBeNull();
    expect(accountProblem({ ...resume, tokenRequired: true })).toBe("account.setupTokenRequired");
    expect(accountProblem({ ...resume, tokenRequired: true, token: "t" })).toBeNull();
  });
});

describe("providerProblem", () => {
  it("wants the key, then the model", () => {
    expect(providerProblem({ provider: keyed, apiKey: "", baseUrl: "", model: "m" })).toBe("provider.keyRequired");
    expect(providerProblem({ provider: keyed, apiKey: "k", baseUrl: "", model: "" })).toBe("provider.pickModelError");
  });
  it.runIf(!!keyless)("wants a base URL where the provider takes one", () => {
    expect(providerProblem({ provider: keyless!, apiKey: "", baseUrl: "", model: "m" })).toBe("provider.baseUrlRequired");
  });
  it("sends only the credentials the provider uses", () => {
    expect(providerPayload({ provider: keyed, apiKey: "k", baseUrl: "x" }).apiKey).toBe("k");
    expect(providerPayload({ provider: keyed, apiKey: "k", baseUrl: "x" }).baseUrl).toBeUndefined();
  });
});
