"use client";

import { useTranslations } from "next-intl";
import { ProviderList } from "@/components/settings/provider-list";

/** A member's own AI keys, for the personal sheet — shown only while the instance lets
 *  people bring their own key. Their connections only; the organisation's never appear. */
export function OwnProviderKeys() {
  const t = useTranslations("settings.connections.own");
  return <ProviderList isAdmin={false} title={t("title")} description={t("desc")} />;
}
