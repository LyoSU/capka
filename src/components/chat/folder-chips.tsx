"use client";

import { useTranslations, useLocale } from "next-intl";
import { toast } from "sonner";
import { Folder, X, Loader2, AlertCircle } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import { cn } from "@/lib/utils";

type FolderSync = ReturnType<typeof useFolderSync>;

/**
 * The folders connected to this chat, as fill pills above the composer: name,
 * one honest status line, the repair when one lapsed, and the way to disconnect.
 * Nothing at all when no folder is connected; "+" is where one is added.
 */
export function FolderChips({ folders }: { folders: FolderSync }) {
  const t = useTranslations("chat.folders");
  const locale = useLocale();
  if (folders.folders.length === 0) return null;

  // What is happening now, then what stops a sync, and only then "up to date":
  // a folder waiting to be reconnected did not sync, whatever the last time says.
  const status =
    folders.phase === "syncing"
      ? folders.progress ? t(`progress.${folders.progress.phase}`, { done: folders.progress.done, total: folders.progress.total }) : t("syncing")
      : folders.phase === "error" ? t("syncFailed")
      : folders.phase === "busy-elsewhere" ? t("busyElsewhere")
      : folders.needReconnect.length > 0 ? t("reconnectNeeded", { n: folders.needReconnect.length })
      : folders.lastSyncedAt ? t("syncedAgo", { ago: rel(folders.lastSyncedAt, locale, t) }) : "";

  // Says something when it cannot fix it — a silent "Reconnect" is how this looked broken.
  const reconnect = async (id: string, name: string) => {
    const r = await folders.reconnect(id);
    if (r === "wrong-folder") toast(t("wrongFolder", { name }));
    else if (r === "failed") toast(t("reconnectFailed"));
  };

  return (
    <ul className="flex flex-wrap items-center gap-2 pb-2">
      {folders.folders.map((f) => {
        const lapsed = folders.needReconnect.includes(f.id);
        const Icon = lapsed ? AlertCircle : folders.phase === "syncing" ? Loader2 : Folder;
        return (
          <li
            key={f.id}
            className={cn("glass flex h-dense max-w-full min-w-0 items-center gap-2 rounded-full pr-0.5 pl-3 text-meta pointer-coarse:h-control", lapsed && "text-state-need")}
          >
            <Icon className={cn("size-4 shrink-0", folders.phase === "syncing" && !lapsed && "animate-spin motion-reduce:animate-none")} aria-hidden />
            <span className="truncate font-medium text-foreground" title={f.name}>{f.name}</span>
            {lapsed ? (
              <Button variant="ghost" size="dense" onClick={() => reconnect(f.id, f.name)} className="text-state-need">
                {folders.reconnectKind[f.id] === "gone" ? t("chooseAgain") : t("reconnect")}
              </Button>
            ) : (
              status && <span className="hidden shrink-0 text-muted-foreground sm:inline">{status}</span>
            )}
            <IconButton size="icon-dense" label={t("disconnect")} onClick={() => folders.remove(f.id)}>
              <X />
            </IconButton>
          </li>
        );
      })}
      {folders.conflicts > 0 && <li className="text-meta text-state-need">{t("conflicts", { n: folders.conflicts })}</li>}
    </ul>
  );
}

/** "3 min ago"-style relative time, localized. */
export function rel(ts: number, locale: string, t: ReturnType<typeof useTranslations>): string {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 45) return t("justNow");
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const mins = Math.round(secs / 60);
  return mins < 60 ? rtf.format(-mins, "minute") : rtf.format(-Math.round(mins / 60), "hour");
}
