import { PROVIDER_META, type ProviderName } from "@/lib/providers/registry";

/**
 * What stops each first-run step from being sent, as a `setup.*` message key, or
 * null when it can go. Pure, so the order of the checks (the first problem is the
 * one shown) is pinned by a test rather than by reading the wizard.
 */
export function accountProblem(f: {
  signedIn: boolean;
  name: string;
  email: string;
  password: string;
  tokenRequired: boolean;
  token: string;
}): string | null {
  // Resuming (signed in): the account row exists, only the token is still owed.
  if (!f.signedIn) {
    if (!f.name.trim() || !f.email.trim() || !f.password) return "account.allFieldsRequired";
    if (f.password.length < 8) return "account.passwordTooShort";
  }
  if (f.tokenRequired && !f.token.trim()) return "account.setupTokenRequired";
  return null;
}

export function providerProblem(f: { provider: ProviderName; apiKey: string; baseUrl: string; model: string }): string | null {
  const meta = PROVIDER_META[f.provider];
  if (meta.requiresKey && !f.apiKey.trim()) return "provider.keyRequired";
  if (meta.requiresBaseUrl && !f.baseUrl.trim()) return "provider.baseUrlRequired";
  if (!f.model) return "provider.pickModelError";
  return null;
}

/** The provider fields the server takes, with the ones this provider does not use left out. */
export function providerPayload(f: { provider: ProviderName; apiKey: string; baseUrl: string }) {
  const meta = PROVIDER_META[f.provider];
  return {
    provider: f.provider,
    apiKey: meta.requiresKey ? f.apiKey : undefined,
    baseUrl: meta.requiresBaseUrl ? f.baseUrl : undefined,
  };
}
