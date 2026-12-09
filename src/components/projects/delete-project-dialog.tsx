"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { projectTarget, targetQuery } from "@/lib/workspace-target";
import { projectsChanged } from "./use-projects";

type Counts = { chatCount: number; connectorCount: number; skillCount: number; automationCount: number; hasMain: boolean };

/** Confirm-delete with the honest inventory of what goes: memory, connectors and
 *  skills are deleted, its conversation (if it has one) is archived, branches stay without the project, enabled automations
 *  pause, workspace files are wiped — with a full download offered first. */
export function DeleteProjectDialog({
  open,
  onOpenChange,
  project,
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: { id: string; name: string };
  onDeleted: () => void;
}) {
  const t = useTranslations("projects.delete");
  const tc = useTranslations("common");
  const [counts, setCounts] = useState<Counts | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCounts(null);
    fetch(`/api/projects/${project.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Counts | null) => d && setCounts(d))
      .catch(() => {});
  }, [open, project.id]);

  async function remove() {
    setDeleting(true);
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
      if (res.status === 409) {
        const d = (await res.json().catch(() => ({}))) as { code?: string };
        return void toast.error(d.code === "SYNC_ACTIVE" ? t("blockedSync") : t("blockedTask"));
      }
      if (!res.ok) return void toast.error(t("error"));
      toast.success(t("deleted"));
      projectsChanged();
      onOpenChange(false);
      onDeleted();
    } catch {
      toast.error(t("error"));
    } finally {
      setDeleting(false);
    }
  }

  // Only what THIS project loses: a line per non-zero count.
  const lines = counts && [
    t("memory"),
    counts.hasMain && t("conversation"),
    counts.connectorCount > 0 && t("connectors", { n: counts.connectorCount }),
    counts.skillCount > 0 && t("skills", { n: counts.skillCount }),
    counts.chatCount > 0 && t("chats", { n: counts.chatCount }),
    counts.automationCount > 0 && t("automations", { n: counts.automationCount }),
    t("files"),
  ].filter((l): l is string => !!l);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A destructive confirm, announced as one. */}
      <DialogContent inMain role="alertdialog">
        <DialogHeader>
          <DialogTitle>{t("title", { name: project.name })}</DialogTitle>
          <DialogDescription>{t("intro")}</DialogDescription>
        </DialogHeader>
        {lines ? (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-body text-muted-foreground marker:text-faint">
            {lines.map((l) => <li key={l}>{l}</li>)}
          </ul>
        ) : (
          <Skeleton aria-hidden className="h-24 rounded-row" />
        )}
        <a
          href={`/api/sandbox/files/archive?${targetQuery(projectTarget(project.id))}`}
          className={buttonVariants({ variant: "fill", className: "self-start" })}
        >
          <Download />
          {t("downloadFirst")}
        </a>
        <DialogFooter>
          <Button variant="fill" onClick={() => onOpenChange(false)} disabled={deleting}>{tc("cancel")}</Button>
          <Button variant="danger" onClick={remove} disabled={deleting}>{t("confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
