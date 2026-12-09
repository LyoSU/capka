"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { authClient } from "@/lib/auth-client";
import { authErrorKey } from "@/lib/auth/client-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuthError, AuthField } from "@/components/auth/auth-shell";

/**
 * Email sign-in and sign-up: one form, the second with a name field. A refusal is
 * said inline under the fields it is about, and the fields point at it, so a screen
 * reader hears why the button did nothing.
 */
export function EmailAuthForm({ mode, initialError }: { mode: "signin" | "signup"; initialError?: string }) {
  const router = useRouter();
  const t = useTranslations("auth");
  const signup = mode === "signup";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const errorId = `${mode}-error`;
  const invalid = error ? { "aria-invalid": true, "aria-describedby": errorId } : {};

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (signup && !name.trim()) return setError(t("register.nameRequired"));
    setLoading(true);
    setError(null);
    const { error } = signup
      ? await authClient.signUp.email({ name: name.trim(), email, password })
      : await authClient.signIn.email({ email, password });
    if (error) {
      const key = authErrorKey(error);
      setError(key ? t(`errors.${key}`) : signup ? t("register.failed") : t("login.invalidCredentials"));
      setLoading(false);
      return;
    }
    router.push("/");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {signup && (
        <AuthField id="name" label={t("register.nameLabel")}>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("register.namePlaceholder")} autoComplete="name" required disabled={loading} autoFocus />
        </AuthField>
      )}
      <AuthField id="email" label={t("emailLabel")}>
        <Input
          id="email"
          type="email"
          placeholder={t("emailPlaceholder")}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          disabled={loading}
          autoFocus={!signup}
          {...invalid}
        />
      </AuthField>
      <AuthField id="password" label={t("passwordLabel")}>
        <Input
          id="password"
          type="password"
          autoComplete={signup ? "new-password" : "current-password"}
          minLength={signup ? 8 : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          disabled={loading}
          {...invalid}
        />
      </AuthField>
      {error && <AuthError id={errorId}>{error}</AuthError>}
      <Button type="submit" disabled={loading} className="mt-2 w-full">
        {signup ? (loading ? t("register.submitting") : t("register.submit")) : loading ? t("login.submitting") : t("login.submit")}
      </Button>
    </form>
  );
}
