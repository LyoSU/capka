import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { AuthShell, inlineLink } from "@/components/auth/auth-shell";
import { EmailAuthForm } from "@/components/auth/email-auth-form";
import { AuthDivider, TelegramSignIn } from "@/components/auth/telegram-sign-in";
import { getSignInOptions } from "@/components/auth/sign-in-options";

export async function generateMetadata() {
  const t = await getTranslations("auth.register");
  return { title: t("title") };
}

/** Email sign-up when it is open; Telegram alone when only that is; otherwise who to
 *  ask, rather than a dead end. */
export default async function RegisterPage() {
  const [{ emailSignup, telegram }, t] = await Promise.all([getSignInOptions(), getTranslations("auth")]);
  const closed = !emailSignup && !telegram;
  return (
    <AuthShell
      title={closed ? t("register.disabledTitle") : t("register.title")}
      description={closed ? t("register.disabledAskAdmin") : emailSignup ? t("register.description") : t("telegram.registerHint")}
      footer={
        <>
          {!closed && <>{t("register.haveAccount")} </>}
          <Link href="/login" className={inlineLink}>
            {closed ? t("register.backToSignIn") : t("register.signIn")}
          </Link>
        </>
      }
    >
      {telegram && <TelegramSignIn />}
      {telegram && emailSignup && <AuthDivider label={t("orContinueWithEmail")} />}
      {emailSignup && <EmailAuthForm mode="signup" />}
    </AuthShell>
  );
}
