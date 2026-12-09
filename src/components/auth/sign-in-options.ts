import { getRegistrationMode, getEmailSignupEnabled, isSetupComplete, getTelegramOidcConfig } from "@/lib/settings";
import { emailSignupAllowed } from "@/lib/auth/telegram-oidc";

/**
 * Which ways in this instance offers, read on the server so the sign-in sheet
 * arrives complete. Fetching them from the client meant a spinner first, and a
 * Telegram button that appeared above the email field after the person had started
 * typing. `emailSignup` mirrors the gate in /api/auth/[...all] exactly, so the
 * sign-up form is never shown when the server would refuse it.
 */
export async function getSignInOptions(): Promise<{ emailSignup: boolean; telegram: boolean }> {
  const [setupDone, mode, emailEnabled, telegram] = await Promise.all([
    isSetupComplete(),
    getRegistrationMode(),
    getEmailSignupEnabled(),
    getTelegramOidcConfig(),
  ]);
  return { emailSignup: emailSignupAllowed({ mode, emailEnabled, setupDone }), telegram: telegram.enabled };
}
