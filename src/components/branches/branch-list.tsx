"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, ChevronRight, Pin, Plus, Rows2, Search } from "lucide-react";
import { BRANCH_STATES, type BranchState } from "@/lib/branches/types";
import { branchState, useBranchList, type BranchItem } from "@/hooks/use-branch-list";
import { useLongPress } from "@/hooks/use-long-press";
import { haptic } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import { ChatContextMenu } from "@/components/chat/chat-context-menu";
import { EmptyState } from "@/components/shared/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarTrigger } from "@/components/ui/sidebar";

/** Per state: the i18n leaf, the tint of the round badge and its glyph — a ring that
 *  turns while working, a dot that waits for you, a check once done. `failed` is not
 *  a group of its own: a failed reply waits in "needs you", only its badge differs. */
const STATE = {
  needs_you: {
    key: "needsYou",
    surface: "bg-state-need-surface",
    text: "text-state-need",
    glyph: <span className="size-2.5 rounded-full bg-current" />,
  },
  failed: {
    key: "failed",
    surface: "bg-state-err-surface",
    text: "text-state-err",
    glyph: <span className="flex size-[18px] items-center justify-center rounded-full border-2 border-current text-xs font-bold leading-none">!</span>,
  },
  working: {
    key: "working",
    surface: "bg-state-work-surface",
    text: "text-state-work",
    glyph: <span className="size-4 animate-spin rounded-full border-[2.5px] border-current border-t-transparent motion-reduce:animate-none" />,
  },
  done: {
    key: "done",
    surface: "bg-state-done-surface",
    text: "text-state-done",
    glyph: <Check className="size-4" strokeWidth={2.6} />,
  },
} as const satisfies Record<BranchState | "failed", unknown>;

/** The round state badge; `className` sizes it (44px in a row, 20px in the palette). */
export function BranchStateBadge({ chat, className }: { chat: BranchItem; className?: string }) {
  const t = useTranslations("branches");
  const s = branchState(chat);
  const state = STATE[s === "needs_you" && chat.attention?.kind === "failed" ? "failed" : s];
  return (
    <span role="img" aria-label={t(`status.${state.key}`)} className={cn("flex shrink-0 items-center justify-center rounded-full", state.surface, state.text, className)}>
      {state.glyph}
    </span>
  );
}

/** One branch. The row a chat had in the sidebar, moved here: long-press opens the
 *  menu on touch, double-click or F2 renames in place, ⋮ on hover. */
function BranchRow({ chat, showProject, onUpdate }: { chat: BranchItem; showProject: boolean; onUpdate: () => void }) {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const locale = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // The click the finger-lift fires after a long-press is swallowed, so the row
  // does not navigate while its menu opens.
  const firedRef = useRef(false);
  const longPress = useLongPress(() => {
    firedRef.current = true;
    setMenuOpen(true);
    haptic("tap");
  });

  const when = (iso: string) => {
    const at = new Date(iso);
    const sameDay = at.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat(
      locale,
      sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    ).format(at);
  };
  const status = chat.attention
    ? tn(`attention.${chat.attention.kind}`, { when: when(chat.attention.since) })
    : chat.running
      ? t("status.working")
      : chat.updatedAt && when(chat.updatedAt);

  return (
    <li
      className="group/menu-item relative pointer-coarse:select-none [-webkit-touch-callout:none]"
      {...longPress}
      onTouchStart={(e) => { firedRef.current = false; longPress.onTouchStart(e); }}
      onClickCapture={(e) => {
        if (firedRef.current) {
          e.preventDefault();
          e.stopPropagation();
          firedRef.current = false;
        }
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
      >
        {/* pr-14 keeps the 44px ⋮ (absolute, right) off the text at all times. */}
        <Link
          href={`/chat/${chat.id}`}
          className="flex min-h-16 items-center gap-3 rounded-2xl py-2.5 pl-3 pr-14 outline-hidden transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-hover-strong motion-reduce:transition-none"
        >
          <BranchStateBadge chat={chat} className="size-11" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="line-clamp-2 text-base font-semibold text-foreground [overflow-wrap:anywhere]">{chat.title || tn("newBranch")}</span>
              {/* Pinned rows lead their group; this says why. */}
              {chat.pinned && <Pin role="img" aria-label={t("pinned")} className="size-3.5 shrink-0 text-muted-foreground" />}
              {chat.unread && !chat.attention && (
                <span role="img" aria-label={tn("unreadReply")} className="size-2 shrink-0 rounded-full bg-state-work" />
              )}
            </span>
            {/* Wraps rather than truncating: on a phone the project and the status
                share the line below the title instead of squeezing it. */}
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              {showProject && chat.projectName && (
                <span className="rounded-full bg-muted px-2.5 py-0.5 text-[13px]">{chat.projectName}</span>
              )}
              {status && <span>{status}</span>}
            </span>
          </span>
        </Link>
      </ChatContextMenu>
    </li>
  );
}

/** Branches grouped by state, in BRANCH_STATES order; an empty group is not shown.
 *  `doneLimit` caps the done group (the panel beside a main shows three). */
export function BranchGroups({ chats, showProject, doneLimit }: { chats: BranchItem[]; showProject: boolean; doneLimit?: number }) {
  const t = useTranslations("branches.groups");
  const { reload } = useBranchList();
  return BRANCH_STATES.map((s) => {
    const rows = chats.filter((c) => branchState(c) === s);
    // The panel's "latest done" are the latest, not old pinned ones.
    const shown = s === "done" && doneLimit !== undefined
      ? [...rows].sort((a, b) => Date.parse(b.updatedAt ?? "0") - Date.parse(a.updatedAt ?? "0")).slice(0, doneLimit)
      : rows;
    if (shown.length === 0) return null;
    return (
      <section key={s} aria-labelledby={`branches-${s}`} className="space-y-2">
        <h2 id={`branches-${s}`} className={cn("px-3 text-sm font-medium", STATE[s].text)}>
          {t(STATE[s].key)}
        </h2>
        <ul className="rounded-3xl bg-card p-1.5 shadow-hairline">
          {shown.map((c) => (
            <BranchRow key={c.id} chat={c} showProject={showProject} onUpdate={reload} />
          ))}
        </ul>
      </section>
    );
  });
}

function RowsSkeleton() {
  return (
    <div aria-hidden className="space-y-1 rounded-3xl bg-card p-1.5 shadow-hairline">
      {[72, 56, 64].map((w) => (
        <div key={w} className="flex items-center gap-3 px-3 py-2.5">
          <Skeleton className="size-11 rounded-full" />
          <Skeleton className="h-4" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  );
}

/** The /branches page: every branch, grouped by state, with a title search. */
export function BranchList() {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const tp = useTranslations("commandPalette");
  const { chats, loaded, nextCursor, loadingMore, loadMore } = useBranchList();
  const [query, setQuery] = useState("");
  // Title matches for the typed query, and the query they answer — so a stale
  // answer never shows under a newer query. Re-read whenever the global list moves
  // too, or a rename/pin/archive/delete made on a search hit never shows on it.
  const [found, setFound] = useState<{ q: string; rows: BranchItem[] } | null>(null);
  const q = query.trim();

  useEffect(() => {
    if (!q) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/chats?search=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: BranchItem[]) => setFound({ q, rows }))
        .catch(() => {});
    }, 200);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, chats]);

  const results = q ? (found?.q === q ? found.rows : null) : chats;

  return (
    <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:py-10">
        <div className="flex flex-wrap items-center gap-3">
          <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
          <h1 className="mr-auto text-3xl font-semibold tracking-tight md:text-4xl">{t("title")}</h1>
          <Link href="/chat" className={buttonVariants({ size: "pill" })}>
            <Plus />
            {tn("newBranch")}
          </Link>
        </div>

        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t("search")}
            placeholder={t("search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-11 rounded-full bg-card pl-11 text-base md:text-base"
          />
        </div>

        {!loaded || results === null ? (
          <RowsSkeleton />
        ) : results.length === 0 ? (
          q ? (
            <p role="status" className="px-3 text-muted-foreground">{tp("noResults")}</p>
          ) : (
            <EmptyState icon={Rows2} title={t("empty.title")} hint={t("empty.body")} size="page" className="min-h-0 rounded-3xl bg-card py-12 shadow-hairline">
              <Link href="/chat" className={buttonVariants({ size: "pill" })}>
                {t("empty.cta")}
              </Link>
            </EmptyState>
          )
        ) : (
          <BranchGroups chats={results} showProject />
        )}

        {!q && nextCursor && (
          <div className="flex justify-center">
            <Button variant="ghost" size="pill" onClick={loadMore} disabled={loadingMore}>
              {t("showMore")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Beside a main conversation on wide screens: what needs you, what is in flight,
 *  and the three latest done — of this project's branches, or of all of them. */
export function BranchesPanel({ projectId }: { projectId?: string }) {
  const t = useTranslations("branches");
  const tn = useTranslations("nav");
  const { chats, loaded } = useBranchList();
  // A project's branches can sit pages down the global list, so they are asked for by
  // project (as the hub does), re-read whenever the global list moves — its event
  // stream is what keeps both live. Rows the global list already holds (the "needs
  // you" bucket) are kept, so one stopped far back still shows.
  const [own, setOwn] = useState<BranchItem[] | null>(null);
  useEffect(() => {
    if (!projectId) return;
    const ctrl = new AbortController();
    fetch(`/api/chats?projectId=${encodeURIComponent(projectId)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : []))
      .then(setOwn)
      .catch(() => {});
    return () => ctrl.abort();
  }, [projectId, chats]);
  const mine = projectId
    ? [...new Map([...(own ?? []), ...chats.filter((c) => c.projectId === projectId)].map((c) => [c.id, c])).values()]
    : chats;
  return (
    <aside aria-labelledby="branches-panel" className="glass my-3 mr-3 hidden w-80 shrink-0 flex-col overflow-y-auto rounded-[28px] p-2 xl:flex">
      <div className="flex items-center gap-1 pl-3">
        <h2 id="branches-panel" className="mr-auto text-[17px] font-semibold">{t("title")}</h2>
        <Link
          href={projectId ? `/chat?projectId=${projectId}` : "/chat"}
          aria-label={tn("newBranch")}
          className={buttonVariants({ variant: "ghost", size: "icon-pill" })}
        >
          <Plus className="size-5" />
        </Link>
        <Link href="/branches" aria-label={t("all")} className={buttonVariants({ variant: "ghost", size: "icon-pill" })}>
          <ChevronRight className="size-5" />
        </Link>
      </div>
      <div className="mt-2 space-y-4">
        {!loaded || (projectId && own === null) ? (
          <RowsSkeleton />
        ) : mine.length === 0 ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">{projectId ? t("projectEmpty") : t("empty.body")}</p>
        ) : (
          <BranchGroups chats={mine} showProject={!projectId} doneLimit={3} />
        )}
      </div>
    </aside>
  );
}
