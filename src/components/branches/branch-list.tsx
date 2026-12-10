"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Archive, CheckCheck, ChevronLeft, ChevronRight, MoreVertical, Pin, Rows2, X } from "lucide-react";
import { toast } from "sonner";
import { branchState, useBranchList, type BranchItem } from "@/hooks/use-branch-list";
import { useSidebar } from "@/components/ui/sidebar";
import { useLongPress } from "@/hooks/use-long-press";
import { haptic } from "@/lib/haptics";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { LLM_ERROR_CATEGORIES, type LLMErrorCategory } from "@/lib/errors/friendly";
import { cn } from "@/lib/utils";
import { ChatContextMenu } from "@/components/chat/chat-context-menu";
import { Row, RowText } from "@/components/ui/row";
import { Card, Glass } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StateGlyph } from "@/components/ui/status-pill";
import { PhoneBar } from "@/components/chat/conversation/conv-header";
import { ChannelMark } from "@/components/projects/channel";
import { useProjects } from "@/components/projects/use-projects";
import { GROUP_TONE, LIST_GROUPS, LIST_TONE, branchGroup, branchOutcome, branchTone, listGroup } from "./state";
import { useArchivedBranches, useBranches } from "./use-branches";

type Variant = "panel" | "page";

/** The one line under a branch's title: why it stopped, that it is working, or how it
 *  ended and when ("Done · 12:48"). Under a group's label, which already says how it
 *  ended, only when ("12:48"). Every line carries a time, so branches of one title
 *  still tell apart. */
function useStatusLine() {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const locale = useLocale();
  const when = (iso: string) => {
    const at = new Date(iso);
    const today = at.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat(locale, today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" }).format(at);
  };
  return (c: BranchItem, grouped?: boolean) =>
    c.attention ? (grouped && c.attention.kind === "failed" ? when(c.attention.since) : tn(`attention.${c.attention.kind}`, { when: when(c.attention.since) }))
    : c.running ? [t("status.working"), c.updatedAt && when(c.updatedAt)].filter(Boolean).join(" · ")
    : [!grouped && t(`status.${GROUP_TONE[branchGroup(c)].key}`), c.updatedAt && when(c.updatedAt)].filter(Boolean).join(" · ");
}

/**
 * One branch: a flat row with its state badge, one-line title and one-line status.
 * Its actions sit behind a ⋮ on hover (long-press on touch); double-click or F2
 * renames it in place.
 */
function BranchRow({ chat, variant, showProject, grouped, onUpdate }: { chat: BranchItem; variant: Variant; showProject?: boolean; grouped?: boolean; onUpdate: () => void }) {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const tc = useTranslations("chat");
  const status = useStatusLine();
  const tErr = useTranslations("errors.llm");
  const tErrAdmin = useTranslations("errors.llmAdmin");
  const isAdmin = useIsAdmin();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // The click the finger-lift fires after a long-press is swallowed, so the row
  // does not navigate while its menu opens.
  const fired = useRef(false);
  const longPress = useLongPress(() => {
    fired.current = true;
    setMenuOpen(true);
    haptic("tap");
  });
  const group = listGroup(chat);
  const tone = LIST_TONE[group];
  // A failure in the transcript's own words (message.tsx's ErrorNotice), by role.
  const outcome = branchOutcome(chat, (c) => {
    const key = (LLM_ERROR_CATEGORIES as readonly string[]).includes(c) ? (c as LLMErrorCategory) : "unknown";
    return isAdmin && tErrAdmin.has(key) ? tErrAdmin(key) : tErr(key);
  });
  const failed = group === "failed";
  const page = variant === "page";

  return (
    <li
      className="group/branch relative pointer-coarse:select-none [-webkit-touch-callout:none]"
      {...longPress}
      onTouchStart={(e) => { fired.current = false; longPress.onTouchStart(e); }}
      onClickCapture={(e) => {
        if (!fired.current) return;
        e.preventDefault();
        e.stopPropagation();
        fired.current = false;
      }}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button, input")) return;
        e.preventDefault();
        setEditing(true);
      }}
      onKeyDown={(e) => {
        if (e.key === "F2" && (e.target as HTMLElement).closest("a")) {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      <ChatContextMenu
        chat={chat}
        onUpdate={onUpdate}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        inlineRename={editing}
        onInlineRenameDone={() => setEditing(false)}
        // Beside the window's right edge the panel's menu would flip over its own ⋮: drop it below.
        contentProps={page ? undefined : { side: "bottom", align: "end", sideOffset: 4 }}
      >
        <Row
          size="tall"
          render={<Link href={`/chat/${chat.id}`} />}
          className={cn(page ? "min-h-16" : "items-start py-2.5 pr-12")}
        >
          <span
            role="img"
            aria-label={t(`status.${branchTone(chat).key}`)}
            className={cn("grid shrink-0 place-items-center rounded-full", tone.surface, tone.text, page ? "size-11" : "size-8")}
          >
            <StateGlyph state={tone.state} className={tone.state === "need" ? "size-2.5" : undefined} />
          </span>
          <RowText
            title={
              <span>
                {chat.title || tn("newBranch")}
                {chat.pinned && <Pin role="img" aria-label={t("pinned")} className="ml-1.5 inline size-3.5! text-faint" />}
                {/* Under "ready to review" the heading already says it. */}
                {chat.unread && !chat.attention && !(grouped && group === "ready") && (
                  <span role="img" aria-label={tn("unreadReply")} className="ml-2 inline-block size-2 rounded-full bg-state-work align-middle" />
                )}
              </span>
            }
            // The status wraps rather than truncate: a clipped "…since 5:1…" loses the time itself.
            // On a phone the project chip has no room: the project goes on this line, so
            // two branches of one title still tell apart.
            // A finished branch's outcome follows on the same line, truncated after the
            // time, so two of one title tell apart and the row keeps its height.
            // A failure's reason is a whole sentence the person needs to read: it goes
            // on its own line under the status and wraps, the row growing past 64px.
            sub={
              outcome && failed ? (
                <>
                  <span className="block whitespace-normal">
                    {status(chat, grouped)}
                    {page && showProject && chat.projectName && <span className="sm:hidden"> · {chat.projectName}</span>}
                  </span>
                  <span className="block whitespace-normal">{outcome}</span>
                </>
              ) : outcome ? (
                <span className="flex min-w-0">
                  <span className="shrink-0">
                    {status(chat, grouped)}
                    {page && showProject && chat.projectName && <span className="sm:hidden"> · {chat.projectName}</span>}
                  </span>
                  <span className="min-w-0 truncate">&nbsp;· {outcome}</span>
                </span>
              ) : (
                <span className="block whitespace-normal">
                  {status(chat, grouped)}
                  {page && showProject && chat.projectName && <span className="sm:hidden"> · {chat.projectName}</span>}
                </span>
              )
            }
          />
          {page && showProject && chat.projectName && chat.projectId && (
            <Badge className="max-w-40 gap-1.5 max-sm:hidden">
              <ChannelMark projectId={chat.projectId} className="size-2.5 rounded-full" />
              <span className="truncate">{chat.projectName}</span>
            </Badge>
          )}
          {page && <ChevronRight className="text-faint transition-opacity sm:group-hover/branch:opacity-0" />}
        </Row>
      </ChatContextMenu>
      {/* The menu's visible door on a mouse; touch opens it by long-press. */}
      <IconButton
        label={tc("menu.options")}
        size="icon-dense"
        hint={false}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen(true)}
        className={cn(
          "absolute right-2 pointer-coarse:hidden",
          page ? "top-1/2 -translate-y-1/2" : "top-2",
          !menuOpen && "sm:opacity-0 sm:group-hover/branch:opacity-100 sm:focus-visible:opacity-100",
        )}
      >
        <MoreVertical />
      </IconButton>
    </li>
  );
}

/** Branches grouped by what each asks of the person, with a count, an empty group
 *  not shown. `doneLimit` keeps the latest few seen, and of stopped (the panel beside
 *  a conversation shows three); the count stays the whole group's. */
function BranchGroups({ chats, variant, showProject, doneLimit }: { chats: BranchItem[]; variant: Variant; showProject?: boolean; doneLimit?: number }) {
  const t = useTranslations("branches.groups");
  const tb = useTranslations("branches");
  const { reload, markAllRead } = useBranchList();
  // Ready-to-review, all at once: done at once, with the way back in the toast rather
  // than a question first (the mark is only lastReadAt, which the undo puts back).
  const markAll = async (ids: string[]) => {
    const undo = await markAllRead(ids);
    if (!undo) return void toast.error(tb("markFailed"));
    toast.success(tb("markedAllRead", { count: ids.length }), { action: { label: tb("markUndo"), onClick: () => void undo() } });
  };
  return LIST_GROUPS.map((g) => {
    const all = chats.filter((c) => listGroup(c) === g);
    if (all.length === 0) return null;
    const rows = (g === "seen" || g === "stopped") && doneLimit !== undefined
      ? all.sort((a, b) => Date.parse(b.updatedAt ?? "0") - Date.parse(a.updatedAt ?? "0")).slice(0, doneLimit)
      : all;
    const list = (
      <ul>
        {rows.map((c) => <BranchRow key={c.id} chat={c} variant={variant} showProject={showProject} grouped onUpdate={reload} />)}
      </ul>
    );
    return (
      <section key={g} aria-labelledby={`branches-${variant}-${g}`} className={variant === "page" ? "flex flex-col gap-2" : undefined}>
        {/* A narrow screen puts the action on its own line under the heading, in words. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <h2
            id={`branches-${variant}-${g}`}
            className={cn("px-3 font-medium", LIST_TONE[g].text, variant === "page" ? "text-meta" : "pt-3 pb-0.5 text-caption")}
          >
            {t(LIST_TONE[g].key)}
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">{all.length}</span>
          </h2>
          {g === "ready" && variant === "page" && (
            <Button variant="ghost" size="dense" className="-my-2 ml-auto text-muted-foreground" onClick={() => void markAll(all.map((c) => c.id))}>
              <CheckCheck />
              {tb("markAllRead")}
            </Button>
          )}
        </div>
        {variant === "page" ? <Card className="p-1.5">{list}</Card> : list}
      </section>
    );
  });
}

function RowsSkeleton({ page }: { page?: boolean }) {
  const rows = [72, 56, 64].map((w) => (
    <div key={w} className={cn("flex items-center gap-3 px-3", page ? "min-h-16" : "py-2.5")}>
      <Skeleton className={cn("shrink-0 rounded-full", page ? "size-11" : "size-8")} />
      <Skeleton className="h-4 rounded-row" style={{ width: `${w}%` }} />
    </div>
  ));
  return <div aria-hidden>{page ? <Card className="p-1.5">{rows}</Card> : rows}</div>;
}

/** The /branches page (Cases): every branch grouped by state; `project` narrows it
 *  to one channel, `archive` shows the archived ones with restore and delete. */
export function BranchList({ project, archive }: { project?: string; archive?: boolean }) {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const tch = useTranslations("chat.archived");
  const tc = useTranslations("common");
  const { nextCursor, loadingMore, loadMore } = useBranchList();
  const live = useBranches(project);
  const archived = useArchivedBranches(!!archive);
  const projectName = useProjects()?.find((p) => p.id === project)?.name;
  const rows = archive ? archived.rows : live;

  return (
    <div className="h-full overflow-y-auto">
      {/* The phone wears the conversation's bar, "Branches" selected (Phone mockup); the
          archive, the glass back pill every window wears. */}
      <div className="sticky top-0 z-10 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:hidden">
        {archive ? (
          <Link href="/branches" className={buttonVariants({ variant: "glass", className: "gap-1 pr-4.5 pl-3" })}>
            <ChevronLeft />
            {t("back")}
          </Link>
        ) : (
          <PhoneBar projectId={project} projectName={projectName} view="branches" />
        )}
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-16 md:px-6 md:pt-10">
        <header className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            {archive && (
              <IconButton label={t("back")} render={<Link href="/branches" />} nativeButton={false} className="-ml-3 max-md:hidden">
                <ChevronLeft />
              </IconButton>
            )}
            <h1 className="text-page font-semibold">{archive ? tch("title") : t("title")}</h1>
          </div>
          {project && (
            <p className="flex items-center gap-2 text-ui text-muted-foreground">
              <ChannelMark projectId={project} />
              <span className="truncate">{projectName}</span>
              <Link href="/branches" className="ml-1 inline-flex min-h-control items-center underline underline-offset-3 hover:text-foreground">
                {t("all")}
              </Link>
            </p>
          )}
        </header>

        {archive && archived.error ? (
          <EmptyState card icon={Archive} title={tch("loadError")} hint={tch("loadErrorHint")}>
            <Button variant="fill" onClick={archived.reload}>{tc("retry")}</Button>
          </EmptyState>
        ) : rows === null ? (
          <RowsSkeleton page />
        ) : rows.length === 0 ? (
          archive ? (
            <EmptyState card icon={Archive} title={tch("empty")} hint={tch("emptyHint")} />
          ) : (
            <EmptyState card icon={Rows2} title={t("empty.title")} hint={project ? t("projectEmpty") : t("empty.body")}>
              <Link href={project ? `/projects/${project}` : "/"} className={buttonVariants()}>{t("empty.toConversation")}</Link>
            </EmptyState>
          )
        ) : archive ? (
          <Card className="p-1.5">
            <ul>{rows.map((c) => <BranchRow key={c.id} chat={c} variant="page" showProject onUpdate={archived.reload} />)}</ul>
          </Card>
        ) : (
          <BranchGroups chats={rows} variant="page" showProject={!project} />
        )}

        {/* Under the rows, so not before them: drawn over the skeleton they would jump. */}
        {rows !== null && !archive && !project && nextCursor && (
          <Button variant="ghost" className="self-center" onClick={loadMore} disabled={loadingMore}>
            {t("showMore")}
          </Button>
        )}
        {rows !== null && !archive && (
          <Link href="/branches?view=archive" className={buttonVariants({ variant: "ghost", className: "self-center text-muted-foreground" })}>
            <Archive />
            {tn("archived")}
          </Link>
        )}
      </div>
    </div>
  );
}

/** The branches page of a channel, where the panel's door leads when it cannot dock. */
const branchesHref = (projectId?: string) => (projectId ? `/branches?project=${projectId}` : "/branches");

/** The door to the branches panel in a main's bar, with the dot when a branch of
 *  this channel waits on the person. Where the panel has no room to dock beside a
 *  readable conversation, or a file is open in the reader (one right panel at a
 *  time, the reader wins), it opens the branches page instead. */
export function BranchesToggle({ projectId }: { projectId?: string }) {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const router = useRouter();
  const { branchesOpen, setBranchesOpen } = useSidebar();
  const waiting = useBranchList().chats.filter((c) => (!projectId || c.projectId === projectId) && branchState(c) === "needs_you").length;
  return (
    <IconButton
      id="branches-toggle"
      variant="ghost"
      label={branchesOpen ? t("hidePanel") : t("showPanel")}
      aria-expanded={branchesOpen}
      aria-controls="branches-panel"
      onClick={() => {
        const inset = document.querySelector("[data-slot=sidebar-inset]");
        // 61rem: the panel's 332px beside a 640px conversation (BranchesPanel's container query).
        const docks = (inset?.clientWidth ?? 0) >= 976 && !document.querySelector("[data-reading]");
        if (docks) setBranchesOpen(!branchesOpen);
        else router.push(branchesHref(projectId));
      }}
      className="relative"
    >
      <Rows2 />
      {waiting > 0 && <span role="img" aria-label={tn("branchesNeedYou", { count: waiting })} className="absolute top-2 right-2 size-2 rounded-full bg-state-need" />}
    </IconButton>
  );
}

/** Beside a main conversation (Main, Project), once the person opens it: what needs
 *  you, what failed, what is in flight, and the three latest done — of this
 *  project's branches, or of all of them. Flat rows on the glass, no cards inside
 *  it. Closed by default and remembered per device; it never opens by itself. It
 *  docks only while the conversation keeps 640px beside it, and steps aside while
 *  the reader is open (globals.css, `[data-reading] ~ aside`). */
export function BranchesPanel({ projectId }: { projectId?: string }) {
  const t = useTranslations("branches");
  const rows = useBranches(projectId);
  const { branchesOpen: open, setBranchesOpen } = useSidebar();
  const close = () => {
    setBranchesOpen(false);
    document.getElementById("branches-toggle")?.focus();
  };
  return (
    // Grows from 0 like the reader, so the conversation slides rather than jumps; the
    // glass keeps its width inside and is revealed from the right, never re-wrapped.
    <aside
      id="branches-panel"
      aria-labelledby="branches-panel-title"
      inert={!open}
      // Captured: a hint on the focused control would otherwise take the Escape. Not
      // from a row's menu (portalled, outside this box) nor a rename field: those
      // close themselves first.
      onKeyDownCapture={(e) => {
        const el = e.target as HTMLElement;
        if (e.key !== "Escape" || !e.currentTarget.contains(el) || el.closest("input, textarea")) return;
        e.stopPropagation();
        close();
      }}
      className={cn(
        "hidden shrink-0 justify-end overflow-hidden transition-[width] duration-300 ease-out motion-reduce:transition-none @min-[61rem]/inset:flex",
        open ? "w-83" : "w-0",
      )}
    >
      <Glass shape="panel" className="my-3 mr-3 w-80 shrink-0 overflow-y-auto px-2">
        <div className="flex items-center gap-1 pl-3">
          <h2 id="branches-panel-title" className="flex-1 text-read font-semibold">{t("title")}</h2>
          <IconButton label={t("all")} render={<Link href={branchesHref(projectId)} />} nativeButton={false}>
            <ChevronRight className="text-faint" />
          </IconButton>
          <IconButton label={t("hidePanel")} onClick={close}>
            <X className="text-muted-foreground" />
          </IconButton>
        </div>
        {rows === null ? (
          <RowsSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState icon={Rows2} title={t("empty.title")} hint={projectId ? t("projectEmpty") : t("empty.body")} className="flex-1" />
        ) : (
          <BranchGroups chats={rows} variant="panel" doneLimit={3} />
        )}
      </Glass>
    </aside>
  );
}
