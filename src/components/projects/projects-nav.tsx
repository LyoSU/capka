"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { StateGlyph } from "@/components/ui/status-pill";
import { branchState, useBranchList } from "@/hooks/use-branch-list";
import { ChannelMark } from "./channel";
import { openNewProject } from "./project-settings";
import { useProjects } from "./use-projects";

/** A small mark at the end of a nav row: the dot when something waits for the
 *  person, the turning ring while something works. */
export function NavMark({ need, work, label }: { need?: boolean; work?: boolean; label: string }) {
  if (need) {
    return (
      <span
        role="img"
        aria-label={label}
        className="size-2 shrink-0 rounded-full bg-state-need group-data-active/menu-button:bg-primary-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-2 group-data-[collapsible=icon]:right-2"
      />
    );
  }
  if (!work) return null;
  return (
    <span role="img" aria-label={label} className="group-data-[collapsible=icon]:hidden">
      <StateGlyph state="work" />
    </span>
  );
}

/** Projects as channels: a colour square and a name, most recently active first,
 *  each opening straight into its own conversation. One calm list, no folders. */
export function ProjectsNav() {
  const t = useTranslations("projects");
  const tb = useTranslations("branches.status");
  const pathname = usePathname();
  const projects = useProjects();
  const { chats, mains } = useBranchList();
  const activeId = /^\/projects\/([^/]+)/.exec(pathname)?.[1];

  return (
    <SidebarGroup className="py-0">
      <SidebarGroupLabel className="mt-2">{t("title")}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {projects?.map((p) => {
            const mine = chats.filter((c) => c.projectId === p.id);
            const need = [...mine, ...mains.filter((m) => m.projectId === p.id)].some((c) => branchState(c) === "needs_you");
            const work = mine.some((c) => branchState(c) === "working");
            return (
              <SidebarMenuItem key={p.id}>
                <SidebarMenuButton
                  tooltip={p.name}
                  data-active={activeId === p.id || undefined}
                  render={<Link href={`/projects/${p.id}`} />}
                >
                  <ChannelMark projectId={p.id} />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <NavMark need={need} work={work} label={need ? tb("needsYou") : tb("working")} />
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
          <SidebarMenuItem>
            <SidebarMenuButton tooltip={t("new")} aria-label={t("new")} onClick={openNewProject}>
              <Plus />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
