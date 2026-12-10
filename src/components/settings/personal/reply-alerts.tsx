"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { SettingRow } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import { enableAlerts, permission, readPrefs, serverPrefs, subscribePrefs, writePrefs } from "@/lib/reply-alerts";

/** Background-tab notifications, per device (see lib/reply-alerts). Off until the
 *  person turns it on — that click is the only place the browser is asked. */
export function ReplyAlertRows() {
  const t = useTranslations("settings.notifications");
  const prefs = useSyncExternalStore(subscribePrefs, readPrefs, serverPrefs);
  const perm = useSyncExternalStore(subscribePrefs, permission, () => "default" as const);
  const on = prefs.on && perm === "granted";
  const flip = (next: boolean) => (next ? void enableAlerts() : writePrefs({ on: false }));
  const sub = (key: "chime" | "text") => (
    <SettingRow
      title={t(key === "chime" ? "alertsChime" : "alertsText")}
      hint={t(key === "chime" ? "alertsChimeHint" : "alertsTextHint")}
      onLabelClick={() => writePrefs({ [key]: !prefs[key] })}
      control={<Switch aria-label={t(key === "chime" ? "alertsChime" : "alertsText")} checked={prefs[key]} onCheckedChange={(v) => writePrefs({ [key]: v })} />}
    />
  );
  return (
    <>
      <SettingRow
        title={t("alerts")}
        hint={t("alertsHint")}
        warning={perm === "denied" ? t("alertsDenied") : perm === "unsupported" ? t("alertsUnsupported") : undefined}
        disabled={perm === "unsupported"}
        onLabelClick={() => flip(!on)}
        control={<Switch aria-label={t("alerts")} checked={on} disabled={perm === "unsupported"} onCheckedChange={flip} />}
      />
      {on && sub("chime")}
      {on && sub("text")}
    </>
  );
}
