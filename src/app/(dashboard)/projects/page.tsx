"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { Plus, Pencil, Trash2, FolderKanban, FolderOpen, RotateCw } from "lucide-react";
import { MenuRow } from "@/components/layout/menu-row";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/shared/empty-state";
import { ProjectDialog, type Project } from "@/components/projects/project-dialog";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { SidebarTrigger } from "@/components/ui/sidebar";

export default function ProjectsPage() {
  const t = useTranslations("projects");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  // Three outcomes, not two. The list used to start as `[]`, so everyone saw
  // "you have no projects yet" for one round-trip — and a failed request left
  // that same sentence on screen permanently, telling people with eight
  // projects that they had none.
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);

  const fetchProjects = useCallback(() => {
    fetch("/api/projects")
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((rows) => {
        setProjects(rows);
        setState("ready");
      })
      .catch(() => setState("error"));
  }, []);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  function handleCreate() {
    setDialogOpen(true);
  }

  function formatDate(d: string) {
    return new Date(d).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
  }

  return (
    /* This page owns its scrolling: `SidebarInset` is overflow-hidden and the
       document never scrolls, so a page without its own scroller is cut off at the
       fold with no way to reach the rest. */
    <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      {/* py-6 matches the project hub: these two pages are one back-and-forth, and
          an 8px difference made the heading hop on every navigation. */}
      <div className="animate-fade-in mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:py-10">
        <div className="flex flex-wrap items-center gap-3">
          <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
          <div className="mr-auto min-w-0">
            <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">{t("title")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("subtitle")}
            </p>
          </div>
          <Button size="pill" onClick={handleCreate}>
            <Plus />
            {t("new")}
          </Button>
        </div>

        {state === "loading" ? (
          // Rows in the shape of the real ones, inside the real container: the list
          // lands in place instead of replacing a centred spinner from a different
          // height.
          <div className="space-y-1 rounded-3xl bg-card p-1.5 shadow-hairline" aria-hidden>
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                <Skeleton className="size-11 rounded-[14px]" />
                <Skeleton className="h-4 w-40" />
              </div>
            ))}
          </div>
        ) : state === "error" ? (
          <EmptyState icon={FolderKanban} title={t("loadError")} hint={t("loadErrorHint")} className="rounded-3xl bg-card py-16 shadow-hairline">
            <Button variant="outline" size="pill" onClick={() => { setState("loading"); fetchProjects(); }}>
              <RotateCw />
              {tc("retry")}
            </Button>
          </EmptyState>
        ) : projects.length === 0 ? (
          <EmptyState
            icon={FolderKanban}
            title={t("empty")}
            hint={t("emptyHint")}
            className="animate-blur-rise rounded-3xl bg-card py-16 shadow-hairline"
          >
            <Button size="pill" onClick={handleCreate}>
              <Plus />
              {t("create")}
            </Button>
          </EmptyState>
        ) : (
          /* A list, not a two-column card grid. Projects differ by one line of text,
             so cards spent a lot of border and whitespace making eight of them look
             like eight unrelated things — and the row actions sat in a footer that
             was visible whether you wanted them or not.
             shadow-hairline, not `border`: the ring draws the same 1px edge without
             adding to the box, and it's the treatment the hub this navigates to uses
             — the same object rendered in two materials made the two pages read as
             two different apps. Not shadow-panel: that adds two soft drop-shadow
             layers, and a list of rows sits IN the page rather than floating over it. */
          <ul className="rounded-3xl bg-card p-1.5 shadow-hairline">
            {projects.map((project) => (
              <MenuRow
                key={project.id}
                href={`/projects/${project.id}`}
                title={project.name}
                leading={
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-[14px] bg-muted text-muted-foreground">
                    <FolderOpen className="size-5" />
                  </span>
                }
                meta={
                  <>
                    {project.description && <span className="block text-pretty">{project.description}</span>}
                    {/* A bare em dash is developer shorthand; "no chats yet" is the
                        sentence the reader is actually owed. */}
                    <span className="flex flex-wrap gap-x-3">
                      <span>{t("chatCount", { n: project.chatCount ?? 0 })}</span>
                      <span>{project.lastChatAt ? t("lastChat", { date: formatDate(project.lastChatAt) }) : t("noChatsYet")}</span>
                    </span>
                  </>
                }
                menuLabel={t("hub.menuOptions")}
                items={[
                  { key: "edit", icon: <Pencil />, label: tc("edit"), onSelect: () => router.push(`/projects/${project.id}?tab=settings`) },
                  { key: "delete", icon: <Trash2 />, label: tc("delete"), variant: "destructive", onSelect: () => setDeleteTarget(project) },
                ]}
              />
            ))}
          </ul>
        )}

        {/* Straight into the new project's settings, the same as creating one from
            the sidebar — the list behind it is refreshed on the way out. */}
        <ProjectDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onSaved={(project) => {
            fetchProjects();
            router.push(`/projects/${project.id}?tab=settings`);
          }}
        />

        {deleteTarget && (
          <DeleteProjectDialog
            open={!!deleteTarget}
            onOpenChange={(open) => !open && setDeleteTarget(null)}
            project={{ id: deleteTarget.id, name: deleteTarget.name }}
            onDeleted={() => { setDeleteTarget(null); fetchProjects(); }}
          />
        )}
      </div>
    </div>
  );
}
