import { getRequestConfig } from "next-intl/server";
import { resolveLocale, resolveTimeZone } from "./locale";

export default getRequestConfig(async () => {
  const locale = await resolveLocale();
  return {
    locale,
    timeZone: await resolveTimeZone(),
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
