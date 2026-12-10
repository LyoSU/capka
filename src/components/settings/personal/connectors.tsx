"use client";

import { useBilling } from "@/hooks/use-billing";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { PersonalExtensions } from "@/components/settings/extensions/personal";
import { OwnProviderKeys } from "@/components/settings/provider-keys";
import { TelegramLink } from "@/components/settings/telegram-link";
import { AllowedTools } from "./allowed-tools";

/** What the person has connected for themselves: tools, Telegram, and — only while the
 *  instance lets people bring their own — an AI key. An admin's keys live in the
 *  admin window, so they never get this copy. */
export default function ConnectorsSection() {
  const isAdmin = useIsAdmin();
  const { billing } = useBilling();
  return (
    <>
      <PersonalExtensions />
      <AllowedTools />
      <TelegramLink />
      {!isAdmin && billing?.ownKeysAllowed && <OwnProviderKeys />}
    </>
  );
}
