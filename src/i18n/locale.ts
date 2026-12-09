import { cache } from "react";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getAuth } from "@/lib/auth";
import { isValidTimezone } from "@/lib/timezone";
import { isAccent, type Accent } from "@/lib/accent";
import { defaultLocale, isLocale, matchAcceptLanguage, type Locale } from "./config";

/** The signed-in user's saved preferences, read once per request for both
 *  resolvers below. `null` for an anonymous visitor or a not-yet-configured app
 *  (no master key, empty DB during setup) — never throws. */
const readUserPrefs = cache(async () => {
  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: await headers() });
    const userId = session?.user?.id;
    if (!userId) return null;
    const [row] = await db
      .select({ locale: users.locale, timezone: users.timezone, accent: users.accent })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ?? null;
  } catch {
    return null;
  }
});

/**
 * Resolve the active locale for the current request — never throws.
 *
 * Priority:
 *   1. Authenticated user's saved preference (`user.locale`).
 *   2. Anonymous visitor's browser `Accept-Language`.
 *   3. Default locale.
 */
export async function resolveLocale(): Promise<Locale> {
  const row = await readUserPrefs();
  if (isLocale(row?.locale)) return row.locale;
  return matchAcceptLanguage((await headers()).get("accept-language")) ?? defaultLocale;
}

/** The user's saved IANA zone (kept in sync by `TimezoneSync`), so a
 *  server-rendered date reads the same as the browser's first render. Undefined
 *  falls back to next-intl's default, the server's zone — still identical on
 *  both sides, since the client provider inherits it. */
export async function resolveTimeZone(): Promise<string | undefined> {
  const tz = (await readUserPrefs())?.timezone;
  return tz && isValidTimezone(tz) ? tz : undefined;
}

/** The user's accent preset, emitted as `data-accent` on <html> by the root
 *  layout so the colour is there before first paint. Undefined → graphite. */
export async function resolveAccent(): Promise<Accent | undefined> {
  const accent = (await readUserPrefs())?.accent;
  return isAccent(accent) ? accent : undefined;
}
