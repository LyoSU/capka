"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Skeleton } from "@/components/ui/skeleton";
import { channelColor } from "./channel";
import { useProjects } from "./use-projects";

/** Which sentence the move earned. A move succeeds even when a folder cannot come
 *  along — the destination already has one under that name — and the server names
 *  the ones that stayed in `foldersNotCarried`; a plain "moved" would leave the
 *  person hunting for a folder that quietly stopped being attached. Pure, so it can
 *  be tested. */
export function moveOutcome(body: unknown): { key: "moved" | "foldersLeftBehind"; folders: string[] } {
  const listed = (body as { foldersNotCarried?: unknown } | null)?.foldersNotCarried;
  const folders = Array.isArray(listed) ? listed.filter((n): n is string => typeof n === "string" && n !== "") : [];
  return folders.length > 0 ? { key: "foldersLeftBehind", folders } : { key: "moved", folders: [] };
}

/** The key of "no project" among the choices; project ids are nanoids, never this. */
const NONE = "-";

/** Move a branch between projects, or out of one. The honest consequence for the
 *  chosen destination is shown before anything moves: files are copied in from a
 *  bare branch, a project's shared files stay where they are, and leaving a project
 *  starts an empty workspace. A branch still working is refused by the server. */
export function MoveToProjectDialog({
  open,
  onOpenChange,
  chat,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chat: { id: string; title: string | null; projectId: string | null };
  onMoved: () => void;
}) {
  const t = useTranslations("projects.move");
  const tc = useTranslations("common");
  const projects = useProjects();
  const [choice, setChoice] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  const name = (id: string | null) => projects?.find((p) => p.id === id)?.name ?? "";
  const message =
    choice === null ? null
    : choice === NONE ? t("toNone")
    : !chat.projectId ? t("fromNone", { name: name(choice) })
    : t("betweenProjects", { to: name(choice), from: name(chat.projectId) });

  async function move() {
    if (choice === null) return;
    setMoving(true);
    try {
      const res = await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: choice === NONE ? null : choice }),
      });
      if (res.status === 409) {
        const d = (await res.json().catch(() => ({}))) as { code?: string };
        return void toast.error(d.code === "TASK_RUNNING" ? t("blockedTask") : t("error"));
      }
      if (!res.ok) return void toast.error(t("error"));
      const outcome = moveOutcome(await res.json().catch(() => null));
      if (outcome.key === "foldersLeftBehind") {
        toast.warning(t("foldersLeftBehind", { folders: outcome.folders.join(", "), count: outcome.folders.length }));
      } else {
        toast.success(t("moved"));
      }
      onOpenChange(false);
      onMoved();
    } catch {
      toast.error(t("error"));
    } finally {
      setMoving(false);
    }
  }

  const options = [
    ...(chat.projectId ? [{ key: NONE, label: t("removeFromProject") }] : []),
    ...(projects ?? []).filter((p) => p.id !== chat.projectId).map((p) => ({ key: p.id, label: p.name, dot: channelColor(p.id) })),
  ];

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setChoice(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("subtitle")}</DialogDescription>
        </DialogHeader>
        <div className="-mx-7 min-h-0 overflow-y-auto px-7">
          {projects === null ? (
            <Skeleton aria-hidden className="h-control rounded-tile" />
          ) : options.length === 0 ? (
            <p className="text-body text-muted-foreground">{t("noProjects")}</p>
          ) : (
            <Choice label={t("title")} value={choice} onChange={setChoice} options={options} />
          )}
        </div>
        {message && <p className="text-meta text-pretty text-muted-foreground">{message}</p>}
        <DialogFooter>
          <Button variant="fill" onClick={() => onOpenChange(false)} disabled={moving}>{tc("cancel")}</Button>
          <Button onClick={move} disabled={moving || choice === null}>{t("moveButton")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
