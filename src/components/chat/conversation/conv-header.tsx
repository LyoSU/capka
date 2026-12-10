"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronLeft, Download } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { StatusPill, type State } from "@/components/ui/status-pill";
import { useSidebar } from "@/components/ui/sidebar";
import { ChannelMark } from "@/components/projects/channel";
import { NavMark } from "@/components/projects/projects-nav";
import { openProjectSettings } from "@/components/projects/project-settings";
import { branchState, useBranchListIfAny } from "@/hooks/use-branch-list";
import { ChatMenuButton } from "@/components/chat/chat-menu-button";
import { BranchesToggle } from "@/components/branches/branch-list";
import { FilesButton } from "@/components/chat/files-button";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import type { ConvNeed, ConvState } from "@/lib/chat/conv-state";
import { cn } from "@/lib/utils";

/**
 * The phone's bar over a channel (Phone mockup): the channel pill ("● Conversation" or the
 * project), which opens the channel list, and "Conversation / Branches". The
 * conversation and the /branches page wear the same bar, each with its own tab
 * selected. Nothing else fits beside a readable name, so the conversation's files
 * are a row in the channel list (the drawer), not a button here. The personal main's
 * pill carries the state when there is one ("Працює…", "Чекає на вас"), else its name:
 * a bare mark and chevron read as a control with its label missing.
 */
export function PhoneBar({ projectId, projectName, view, convState, need }: {
  projectId?: string;
  projectName?: string;
  view: "conv" | "branches";
  convState?: ConvState;
  /** What a waiting card asks for, in its own words (convNeed). */
  need?: ConvNeed | null;
}) {
  const t = useTranslations("conversation.header");
  const stateText = useStateText();
  const tNav = useTranslations("nav");
  const tStatus = useTranslations("branches.status");
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  // The marks on "Branches", as the nav's: the dot for this channel's branches waiting
  // on the person, else the working glyph while one runs.
  const states = (useBranchListIfAny()?.chats ?? []).filter((c) => !projectId || c.projectId === projectId).map(branchState);
  const waiting = states.filter((s) => s === "needs_you").length;
  return (
    <div className="pointer-events-auto flex w-full items-center gap-2 md:hidden max-[340px]:gap-1.5">
      {/* The pill takes what the tabs leave; only its name truncates, never below its
          dot and chevron (`min-w-16` holds them), so nothing spills out down to 320px.
          The tabs tighten below 380px so a nine-letter name stays whole at 360px, "Home" at 320px. */}
      <Button variant="glass" className="min-w-16 shrink gap-1.5 pr-3 pl-2.5 max-[340px]:gap-1 max-[340px]:pr-2.5" aria-label={t("switchChannel")} onClick={() => setOpenMobile(true)}>
        {projectId ? <ChannelMark projectId={projectId} className="size-3.5 shrink-0 rounded-mark" /> : <span aria-hidden className="size-3.5 shrink-0 rounded-full bg-foreground" />}
        {/* On /branches across every channel, the pill says so: a bare dot and chevron
            read as a control with its label missing. */}
        {projectId ? <span className="truncate">{projectName}</span> : view === "branches" ? <span className="truncate">{t("allChannels")}</span> : convState ? (
          <span className="truncate text-muted-foreground" title={need ? stateText(convState, need) : undefined}>
            {need ? stateText(convState, need) : t(`state.${convState === "work" ? "work" : "waiting"}`)}
          </span>
        ) : <span className="truncate">{t("home")}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-muted-glass" />
      </Button>
      <Segmented
        variant="glass"
        label={t("views")}
        className="ml-auto shrink-0 [&>button]:px-4 max-[380px]:[&>button]:px-3 max-[340px]:[&>button]:px-2"
        value={view}
        onChange={(k) => {
          if (k === view) return;
          if (k === "branches") router.push(projectId ? `/branches?project=${projectId}` : "/branches");
          else router.push(projectId ? `/projects/${projectId}` : "/");
        }}
        options={[
          { key: "conv", label: t("conversation") },
          { key: "branches", label: t("branches"), mark: <NavMark need={waiting > 0} work={states.includes("working")} label={waiting > 0 ? tNav("branchesNeedYou", { count: waiting }) : tStatus("working")} /> },
        ]}
      />
    </div>
  );
}

/** The state said in words: "Working…", or what a waiting card asks for when it
 *  names it ("Question: Which format?", the approval card's "wants to send this
 *  through «Mail»", "Permission to change «Instructions for everyone»"), else that it
 *  waits. */
function useStateText() {
  const t = useTranslations("conversation.header");
  const ta = useTranslations("chat.approval");
  // The manage catalog's setting and collection names (DASHBOARD_SCOPE carries only
  // those two branches of it); read by path, as a locale may lack them.
  const tm = useTranslations() as unknown as { (key: string): string; has(key: string): boolean };
  return (state: NonNullable<ConvState>, need?: ConvNeed | null) => {
    if (!need || state === "work") return t(`state.${state}`);
    if ("ask" in need) return t("state.askFor", { what: need.ask });
    if ("verb" in need) return ta(`act.${need.verb}`, { app: need.app });
    if ("skill" in need) return t("state.approvalFor", { what: need.skill });
    // A setting by its title, a collection by its name. English has no catalog of
    // them (the controls' own literals are server code): a setting's key reads well
    // enough said plainly; anything else is said without a name.
    const { action, target } = need.manage;
    const control = `manage.control.${target.replace(/\./g, "_")}.title`;
    const collection = `manage.collection.${target}`;
    const what = tm.has(control) ? tm(control)
      : tm.has(collection) ? tm(collection)
      : action === "set" && /^(org|user)\.\w+$/.test(target) ? target.slice(target.indexOf(".") + 1).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())
      : null;
    return what ? t("state.manageFor", { action, what }) : t("state.manage", { action });
  };
}

/**
 * The glass bar over a conversation (Chat, Project, Phone mockups). A branch reads
 * "‹ Name ▾ ● state": back to its conversation, the name (its menu), the state. A
 * project's conversation wears its channel: colour, name (its settings), files. The
 * personal main has no name to show on a wide screen, only its files. On a phone a
 * main swaps the bar for `PhoneBar`.
 */
export function ConvHeader({ chatId, title, projectId, projectName, main, branch, state, convState, need, onStop, folderSync }: {
  chatId: string;
  title?: string | null;
  projectId?: string;
  projectName?: string;
  main?: boolean;
  /** A branch: where "back" leads. */
  branch?: string;
  /** A branch's state, said in its header. */
  state?: State | null;
  /** A main's state, said quietly after its name; nothing when idle. */
  convState?: ConvState;
  /** What a waiting card asks for, in its own words (convNeed). */
  need?: ConvNeed | null;
  /** Stops a working branch's turn (Chat mockup: "Зупинити" beside its state). */
  onStop?: () => void;
  folderSync: ReturnType<typeof useFolderSync>;
}) {
  const t = useTranslations("conversation.header");
  const tStatus = useTranslations("branches.status");
  const tInput = useTranslations("chat.input");
  const tMsg = useTranslations("chat.message");
  const stateText = useStateText();
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  const files = <FilesButton chatId={chatId} projectId={projectId} folderSync={folderSync} />;
  const bar = "glass pointer-events-auto flex min-h-bar min-w-0 items-center gap-1 rounded-full px-1.5";
  const exportButton = (
    <IconButton variant="ghost" label={t("export")} onClick={() => window.open(`/api/chats/${chatId}/export?format=markdown`, "_blank")}>
      <Download />
    </IconButton>
  );

  // Quiet, after the name: what the person would otherwise have to scroll to find.
  // A card's question can be long: one line, cut, whole in the tooltip — and capped,
  // so the bar never grows past its row.
  const said = convState && stateText(convState, need);
  const stateLine = said && (
    <span title={need ? said : undefined} className="ml-1 min-w-0 max-w-80 shrink-[4] truncate whitespace-nowrap text-meta font-normal text-muted-foreground">· {said}</span>
  );

  if (main) {
    return (
      <>
        <PhoneBar projectId={projectId} projectName={projectName} view="conv" convState={convState} need={need} />
        {projectId ? (
          <div className={`${bar} w-full pl-3.5 max-md:hidden group-data-[nav=collapsed]/sidebar-wrapper:ml-10`}>
            <ChannelMark projectId={projectId} size="md" />
            {/* The channel's name is the way into its settings (name, instructions, delete). */}
            <h1 className="flex min-w-0 flex-1 items-center">
              <Button
                variant="ghost"
                aria-haspopup="dialog"
                aria-label={t("projectSettings", { name: projectName ?? "" })}
                // `shrink` + `max-w-full`: the button primitive is shrink-0, so a long name would run under the files pill.
                className="min-w-0 max-w-full shrink justify-start gap-1 px-2 text-read font-semibold"
                onClick={() => openProjectSettings(projectId)}
              >
                <span className="truncate">{projectName}</span>
                <ChevronDown aria-hidden className="size-4 text-muted-glass" />
              </Button>
              {stateLine}
            </h1>
            {files}
            {exportButton}
            <BranchesToggle projectId={projectId} />
          </div>
        ) : (
          <>
            {/* Its name at the left, with the state when there is one; one line at
                every state, so the bar (and the pinned bar under it) keeps its height. */}
            <h1 className={cn(bar, "px-4 text-read font-semibold max-md:hidden group-data-[nav=collapsed]/sidebar-wrapper:ml-10")}>
              <span className="shrink-0">{t("home")}</span>
              {stateLine}
            </h1>
            {/* Files and the export, at the right. Hidden on a phone but still mounted:
                the drawer's "Files" row opens this one's sheet. */}
            <div className={`${bar} ml-auto max-md:hidden`}>
              {files}
              {exportButton}
              <BranchesToggle />
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <div className={`${bar} mx-auto w-full max-w-3xl lg:max-w-4xl`}>
      {branch ? (
        <IconButton variant="ghost" label={t("back")} onClick={() => router.push(branch)}>
          <ChevronLeft />
        </IconButton>
      ) : (
        <IconButton variant="ghost" label={t("switchChannel")} className="md:hidden" onClick={() => setOpenMobile(true)}>
          <ChevronLeft />
        </IconButton>
      )}
      {/* Stopped is a state the person caused, said in words as the Chat mockup says it
          ("Stopped by you"): no pill, no square, nothing that reads as the Stop button
          it replaced. On one line with the name at every width, as the pill and Stop it
          replaces are, so the header keeps its height from working to stopped. */}
      <div className="flex min-w-0 flex-1 items-center">
        <ChatMenuButton chatId={chatId} initialTitle={title} />
        {state === "stop" && (
          <span className="ml-auto shrink-0 whitespace-nowrap px-2 text-meta font-medium text-muted-foreground">{tMsg("cancelled")}</span>
        )}
      </div>
      {state && state !== "stop" && (
        <StatusPill state={state} className="max-sm:px-2.5">
          <span className="max-sm:sr-only">{tStatus(state === "need" ? "needsYou" : state === "err" ? "failed" : state === "work" ? "working" : "done")}</span>
        </StatusPill>
      )}
      {state === "work" && onStop && (
        <Button variant="fill" size="dense" aria-label={tInput("stop")} className="max-sm:w-dense max-sm:px-0 max-sm:pointer-coarse:w-control" onClick={onStop}>
          <span aria-hidden className="size-2.5 rounded-[3px] bg-current" />
          <span className="max-sm:sr-only">{tInput("stop")}</span>
        </Button>
      )}
      {files}
    </div>
  );
}
