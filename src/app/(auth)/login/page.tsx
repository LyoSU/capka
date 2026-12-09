import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { AuthError, AuthShell, inlineLink } from "@/components/auth/auth-shell";
import { EmailAuthForm } from "@/components/auth/email-auth-form";
import { AuthDivider, TelegramSignIn } from "@/components/auth/telegram-sign-in";
import { getSignInOptions } from "@/components/auth/sign-in-options";

export async function generateMetadata() {
  const t = await getTranslations("auth.login");
  return { title: t("title") };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [options, { error }, t] = await Promise.all([getSignInOptions(), searchParams, getTranslations("auth")]);
  return (
    <AuthShell
      title={t("login.title")}
      description={t("login.description")}
      footer={
        options.emailSignup && (
          <>
            {t("login.noAccount")}{" "}
            <Link href="/register" className={inlineLink}>
              {t("login.createOne")}
            </Link>
          </>
        )
      }
    >
      {/* A failed Telegram round-trip comes back here as ?error=telegram. */}
      {error === "telegram" && <AuthError id="telegram-error">{t("telegram.failed")}</AuthError>}
      {options.telegram && (
        <>
          <TelegramSignIn />
          <AuthDivider label={t("orContinueWithEmail")} />
        </>
      )}
      <EmailAuthForm mode="signin" />
    </AuthShell>
  );
}
