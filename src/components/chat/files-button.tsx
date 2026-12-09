"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { File } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { chatTarget, projectTarget, targetQuery } from "@/lib/workspace-target";
import { onFilesChanged } from "./files/file-status";
import { WorkspaceBrowser } from "./workspace-browser";
import type { useFolderSync } from "./use-folder-sync";

/**
 * The header's "12 files": how many files this conversation (or its project) holds,
 * and the way to them. Files are not a column beside the conversation; they open
 * as a sheet over it — from the right on a desktop, from the bottom on a phone —
 * and a file chosen there opens in the reader. While the count loads (or if it
 * cannot be read) it is a plain icon button; renders nothing once there are none. A phone has
 * no room for it in its bar: the drawer's "Files" row asks for the sheet with an
 * `open-files` event.
 */
export function FilesButton({ chatId, projectId, folderSync }: {
  chatId: string;
  projectId?: string | null;
  /** PC-folder sync, so a connected folder says whether it is synced. */
  folderSync?: ReturnType<typeof useFolderSync>;
}) {
  const t = useTranslations("chat.workspace");
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const target = projectId ? projectTarget(projectId) : chatTarget(chatId);
  const query = targetQuery(target);

  // Counted on mount, after every turn that ran a tool (the page rechecks the
  // files then), and whenever the sheet closes after an upload or a delete.
  useEffect(() => onFilesChanged(() => setTick((n) => n + 1)), []);
  // A fetch that failed leaves the icon alone; coming back to the tab asks again.
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("open-files", show);
    return () => window.removeEventListener("open-files", show);
  }, []);
  useEffect(() => {
    if (open) return;
    const ac = new AbortController();
    fetch(`/api/sandbox/files?${query}&path=.`, { signal: ac.signal })
      .then((r) => r.json())
      .then((d: { entries?: { name: string }[] }) => setCount(d.entries?.filter((e) => !e.name.startsWith(".")).length ?? 0))
      .catch(() => {});
    return () => ac.abort();
  }, [query, open, tick]);

  if (count === 0 && !open) return null;
  return (
    <>
      {count === null ? (
        <IconButton label={t("files")} className="text-muted-foreground" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <File />
        </IconButton>
      ) : (
        // On a phone the bar's name comes first: the count says only its number there.
        <Button variant="ghost" className="px-3.5 text-muted-foreground max-sm:px-2.5" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={t("count", { count })}>
          <File />
          <span aria-hidden className="max-sm:hidden">{t("count", { count })}</span>
          <span aria-hidden className="sm:hidden">{count}</span>
        </Button>
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side={isMobile ? "bottom" : "right"} className={isMobile ? "h-[85dvh] px-2" : "px-2 pt-3"}>
          <WorkspaceBrowser
            className="flex-1"
            target={target}
            folderSync={folderSync}
            heading={SheetTitle}
            // A file opened from the list takes the reader; the sheet steps out of its way.
            onOpenFile={() => setOpen(false)}
            onClose={isMobile ? undefined : () => setOpen(false)}
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
