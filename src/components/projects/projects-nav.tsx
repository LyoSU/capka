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
import { channelStatus, type ChannelStatus } from "./channel-status";
import { openNewProject } from "./project-settings";
import { useProjects } from "./use-projects";
import { Hint } from "@/components/ui/tooltip";

/** A small mark at the end of a nav row: the dot when something waits for the
 *  person, the turning ring while something works. */
export function NavMark({ need, work, label }: { need?: boolean; work?: boolean; label: string }) {
  if (need) {
    return (
      <span
        role="img"
        aria-label={label}
        className="size-2 shrink-0 rounded-full bg-state-need group-data-active/menu-button:bg-primary-foreground"
      />
    );
  }
  if (!work) return null;
  return (
    <span role="img" aria-label={label}>
      <StateGlyph state="work" />
    </span>
  );
}

/** A channel row's name over where it stands. Always two lines, the second left
 *  empty when there is nothing to say: the row is the same height with a status or
 *  without one, so the list never shifts as a status comes and goes. With no status
 *  the name sits half the second line lower, centred, and glides up when one arrives
 *  (a transform: the row and its neighbours never move). The full line is the row's
 *  title on hover; a screen reader reads both lines as the link's name. */
export function ChannelText({ name, status }: { name: string; status: ChannelStatus | null }) {
  const t = useTranslations("nav.channel");
  const line =
    status === null ? ""
    : status.kind === "reply" ? status.text
    : status.kind === "working" ? (status.title ? t("workingOn", { title: status.title }) : t("working"))
    : t(status.kind);
  return (
    <span className="min-w-0 flex-1" title={line || undefined}>
      <span className={`block truncate transition-transform duration-200 ease-out motion-reduce:transition-none ${line ? "" : "translate-y-[9px]"}`}>{name}</span>
      <span className="block h-[18px] truncate text-caption font-normal text-muted-foreground group-data-active/menu-button:text-primary-foreground">
        {line}
      </span>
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
  const { chats, mains, channels } = useBranchList();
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
            const status = channelStatus(channels.find((m) => m.projectId === p.id), mine);
            return (
              <SidebarMenuItem key={p.id}>
                <SidebarMenuButton
                  data-active={activeId === p.id || undefined}
                  render={<Link href={`/projects/${p.id}`} />}
                  className="h-bar"
                >
                  <ChannelMark projectId={p.id} />
                  <ChannelText name={p.name} status={status} />
                  <NavMark need={need} work={work} label={need ? tb("needsYou") : tb("working")} />
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
          <SidebarMenuItem>
            <Hint label={t("new")} side="right">
              <SidebarMenuButton onClick={openNewProject}>
                <Plus />
              </SidebarMenuButton>
            </Hint>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
