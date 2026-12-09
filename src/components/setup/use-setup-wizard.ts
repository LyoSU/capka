"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { authClient } from "@/lib/auth-client";
import { authErrorKey } from "@/lib/auth/client-error";
import { PROVIDER_META, type ProviderName } from "@/lib/providers/registry";
import { SETUP_STEPS, type SetupStep } from "@/lib/setup-steps";
import { accountProblem, providerPayload, providerProblem } from "./setup-form";

const TOKEN_KEY = "capka_setup_token";

const post = (body: object) =>
  fetch("/api/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/**
 * The first-run state machine: account (or, resuming with a session, only the token
 * claim), then the provider, whose save also completes setup. The server decides
 * where to resume (`lib/setup`); once a session exists the account step never asks
 * for a sign-up again, which would dead-end on a duplicate account.
 *
 * A refusal is held as `error` (a sentence) plus `detail` (the provider's own words,
 * shown under it — only an admin is ever on this screen, and for a rejected key the
 * detail is the point).
 */
export function useSetupWizard({ initialStep, signedIn, setupTokenRequired }: { initialStep: SetupStep; signedIn: boolean; setupTokenRequired: boolean }) {
  const router = useRouter();
  const t = useTranslations("setup");
  const tAuth = useTranslations("auth");
  const [step, setStep] = useState(() => Math.max(0, SETUP_STEPS.indexOf(initialStep)));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Possession of the boot-generated SETUP_TOKEN — not registration order — is what
  // authorizes the admin account. It normally arrives in the setup link's FRAGMENT
  // (#token=…), which the browser never sends to a server, so it stays out of proxy
  // logs and Referer headers: consume it silently, keep it for a refresh, scrub the
  // address bar. The field is only the fallback for when there was no link.
  const [token, setToken] = useState("");
  const [tokenFromLink, setTokenFromLink] = useState(false);
  useEffect(() => {
    if (!setupTokenRequired) return;
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get("token");
    const saved = fromHash || sessionStorage.getItem(TOKEN_KEY);
    if (!saved) return;
    setToken(saved);
    setTokenFromLink(true);
    sessionStorage.setItem(TOKEN_KEY, saved);
    if (fromHash) window.history.replaceState({}, "", window.location.pathname + window.location.search);
  }, [setupTokenRequired]);

  const [provider, setProviderRaw] = useState<ProviderName>("litellm");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const setProvider = (next: ProviderName) => {
    setProviderRaw(next);
    setApiKey("");
    setModel("");
    setBaseUrl(PROVIDER_META[next].defaultBaseUrl ?? "");
  };

  const fail = (message: string, detail?: string) => setError({ message, detail });

  async function submitAccount() {
    const problem = accountProblem({ signedIn, name, email, password, tokenRequired: setupTokenRequired, token });
    if (problem) return fail(t(problem));
    setLoading(true);
    setError(null);
    try {
      if (!signedIn) {
        const { error } = await authClient.signUp.email({ name: name.trim(), email, password });
        if (error) {
          // A half-finished setup may have created this account already and lost the
          // session (a cookie that never round-tripped): signing IN with the same
          // credentials resumes it instead of dead-ending on "user already exists".
          const key = authErrorKey(error);
          const recovered = key === "userExists" && !(await authClient.signIn.email({ email, password })).error;
          if (!recovered) return fail(key ? tAuth(`errors.${key}`) : t("account.error"));
        }
      }
      const res = await post({ step: "account", setupToken: token.trim() || undefined });
      if (!res.ok) return fail(t("account.error"));
      setStep(1);
    } catch {
      fail(t("account.error"));
    } finally {
      setLoading(false);
    }
  }

  async function submitProvider() {
    const problem = providerProblem({ provider, apiKey, baseUrl, model });
    if (problem) return fail(t(problem));
    setLoading(true);
    setError(null);
    try {
      const creds = providerPayload({ provider, apiKey, baseUrl });
      const test = await fetch("/api/settings/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...creds, modelId: model }),
      }).then((r) => r.json());
      if (!test.success) return fail(t("provider.testError"), test.error);
      // The provider is the last gate, so saving it finishes setup outright.
      if (!(await post({ step: "provider", ...creds, defaultModel: model })).ok) return fail(t("provider.saveError"));
      if (!(await post({ step: "complete" })).ok) return fail(t("provider.saveError"));
      sessionStorage.removeItem(TOKEN_KEY);
      router.push("/");
    } catch {
      fail(t("provider.verifyError"));
    } finally {
      setLoading(false);
    }
  }

  return {
    step,
    back: () => {
      setError(null);
      setStep(0);
    },
    loading,
    error,
    account: { name, setName, email, setEmail, password, setPassword, token, setToken, askToken: setupTokenRequired && !tokenFromLink, submit: submitAccount },
    provider: { provider, setProvider, apiKey, setApiKey, baseUrl, setBaseUrl, model, setModel, meta: PROVIDER_META[provider], submit: submitProvider },
  };
}
