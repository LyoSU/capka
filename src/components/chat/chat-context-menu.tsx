"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Pin,
  PinOff,
  Archive,
  Pencil,
  Trash2,
  Download,
  MoreVertical,
  Share2,
  Lock,
  Globe,
  Users,
  Copy,
  Check,
  FolderInput,
  Sparkles,
} from "lucide-react";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ActionMenu, type ActionItem } from "@/components/ui/action-menu";
import { MoveToProjectDialog } from "@/components/projects/move-to-project-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { copyToClipboard } from "@/lib/clipboard";

/** The row this menu acts on. Exported because the chat panel's own ⋯ menu has
 *  no list row to borrow one from and fetches the same fields itself. */
export type ChatItem = {
  id: string;
  title: string | null;
  pinned: boolean | null;
  archived: boolean | null;
  projectId?: string | null;
  visibility?: string | null;
  shareToken?: string | null;
  kind?: string | null;
};

/** What a main conversation answers to anything that would rename, share, pin, archive,
 *  move or delete it. The menu hides those for a main; this covers a stale one. */
const LOCKED = "main_conversation_locked";
const failureCode = async (res: Response) =>
  ((await res.json().catch(() => null)) as { code?: string } | null)?.code ?? String(res.status);

type Visibility = "private" | "link" | "users";

export function ChatContextMenu({
  chat,
  onUpdate,
  children,
  open,
  onOpenChange,
  showTrigger = true,
  contentProps,
  shareOpen: shareOpenProp,
  onShareOpenChange,
  inlineRename = false,
  onInlineRenameDone,
}: {
  chat: ChatItem;
  onUpdate: () => void;
  children?: React.ReactNode;
  /** The built-in ⋮. A host with a trigger of its own turns it off and drives
   *  `open` itself — two triggers for one menu is one tab stop too many, and the
   *  hover-reveal that hides this one only exists on a sidebar row. */
  showTrigger?: boolean;
  /** Where the popover lands. The sidebar row wants it beside itself; a header
   *  button at the right edge of the window wants it below. */
  contentProps?: React.ComponentProps<typeof ActionMenu>["contentProps"];
  /** The share dialog, drivable from outside — the chat header has a share
   *  button of its own beside the ⋯. Same fallback as `open`. */
  shareOpen?: boolean;
  onShareOpenChange?: (open: boolean) => void;
  /** Rename in place: the component renders a field instead of its children (a
   *  sidebar row turns into the input). Driven by the row — double-click, F2 —
   *  while the menu's own Rename keeps opening the dialog. */
  inlineRename?: boolean;
  onInlineRenameDone?: () => void;
  // The menu's open state can be driven from the row (a long-press on touch,
  // where the visible ⋮ trigger is hidden). Falls back to internal state so the
  // component still works uncontrolled.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations("chat");
  const tc = useTranslations("common");
  const te = useTranslations("errors");
  const tConv = useTranslations("conversation");
  const failed = (e: unknown, fallback: string) =>
    toast.error(e instanceof Error && e.message === LOCKED ? te("mainConversationLocked") : fallback);
  const main = chat.kind === "main";
  const name = main ? tConv("main") : chat.title || t("untitled");
  const [internalOpen, setInternalOpen] = useState(false);
  const menuOpen = open ?? internalOpen;
  const setMenuOpen = onOpenChange ?? setInternalOpen;
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [retitling, setRetitling] = useState(false);
  const [internalShareOpen, setInternalShareOpen] = useState(false);
  const shareOpen = shareOpenProp ?? internalShareOpen;
  const setShareOpen = onShareOpenChange ?? setInternalShareOpen;
  const [visibility, setVisibility] = useState<Visibility>(
    (chat.visibility as Visibility) ?? "private",
  );
  const [shareToken, setShareToken] = useState<string | null>(chat.shareToken ?? null);
  const [copied, setCopied] = useState(false);
  const [savingVisibility, setSavingVisibility] = useState(false);

  const shareUrl =
    shareToken && typeof window !== "undefined"
      ? `${window.location.origin}/share/${shareToken}`
      : "";

  // Rename, pin and archive all land here. The response used to go unchecked, so
  // a rejected rename looked exactly like a successful one: the menu closed, the
  // old title stayed, and nothing said why.
  async function patchChat(data: Record<string, unknown>) {
    try {
      const res = await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error(await failureCode(res));
      onUpdate();
    } catch (e) {
      failed(e, t("menu.updateFailed"));
    }
  }

  // Suggest a title from the conversation, into the rename field — nothing is
  // saved until the person presses Save, so Cancel still means "no change". Three
  // outcomes are NOT failures and must not read as one: the model declining to
  // name the chat, and a chat with no reply yet, both leave the field alone and
  // say so plainly. Only a real error gets the error toast.
  async function suggestTitle() {
    if (retitling) return;
    setRetitling(true);
    try {
      const res = await fetch(`/api/chats/${chat.id}/title?suggest=1`, { method: "POST" });
      if (res.status === 409) {
        toast(t("menu.titleNothingYet"));
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { title?: string | null };
      if (!data.title) {
        toast(t("menu.titleUnchanged"));
        return;
      }
      setRenameValue(data.title);
    } catch {
      toast.error(t("menu.titleFailed"));
    } finally {
      setRetitling(false);
    }
  }

  // Publish/unpublish. The PATCH mints (and returns) a stable share token the
  // first time the chat is shared, so we adopt whatever the server settles on
  // rather than guessing the URL client-side.
  async function changeVisibility(next: Visibility) {
    const previous = visibility;
    setSavingVisibility(true);
    setVisibility(next);
    try {
      const res = await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visibility: next }),
      });
      if (!res.ok) throw new Error(await failureCode(res));
      const data = (await res.json()) as { visibility?: Visibility; shareToken?: string | null };
      if (data.visibility) setVisibility(data.visibility);
      if (data.shareToken) setShareToken(data.shareToken);
      onUpdate();
    } catch (e) {
      setVisibility(previous);
      failed(e, t("share.updateFailed"));
    } finally {
      setSavingVisibility(false);
    }
  }

  async function copyShareUrl() {
    if (!shareUrl) return;
    // A denied clipboard permission (or a plain-http origin, where the API isn't
    // there at all) must not produce a "Copied" toast for something that wasn't.
    if (!(await copyToClipboard(shareUrl))) {
      toast.error(t("share.copyFailed"));
      return;
    }
    setCopied(true);
    toast.success(t("share.copied"));
    setTimeout(() => setCopied(false), 2000);
  }

  async function deleteChat() {
    try {
      const res = await fetch(`/api/chats/${chat.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await failureCode(res));
    } catch (e) {
      failed(e, t("menu.deleteFailed"));
      return;
    }
    setDeleteOpen(false);
    onUpdate();
    // Leave only the page of the chat that is gone, not a main whose side panel it sat in.
    if (pathname === `/chat/${chat.id}`) router.push("/branches");
  }

  function startRename() {
    setRenameValue(chat.title || "");
    setRenaming(true);
  }

  // The one place a new name is written, for the dialog and the in-place field.
  async function commitTitle(next: string) {
    if (next.trim() && next !== chat.title) {
      await patchChat({ title: next.trim() });
    }
  }

  async function submitRename() {
    if (!renaming) return;
    setRenaming(false);
    await commitTitle(renameValue);
  }

  if (inlineRename) {
    const done = (save: boolean, value: string) => {
      onInlineRenameDone?.();
      if (save) void commitTitle(value);
    };
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          done(true, new FormData(e.currentTarget).get("title") as string);
        }}
        className="w-full px-1"
      >
        <Input
          name="title"
          // The field replaces the chat row entirely, so without a name a screen
          // reader announces the old title as a value with no idea what it is.
          aria-label={t("menu.rename")}
          defaultValue={chat.title || ""}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => done(true, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              done(false, "");
            }
          }}
          className="h-6 px-1.5 text-body md:text-meta"
          autoFocus
        />
      </form>
    );
  }

  // Grouped the way a person thinks about a chat, not the way the API is laid out:
  // what it is called and who sees it; where it sits in the list; where else it
  // can go; and, on its own, the one thing that cannot be undone. A main keeps only
  // what it allows: everything else is refused for it (see LOCKED).
  const all: ActionItem[] = [
    { key: "share", group: "name", icon: <Share2 />, label: t("menu.share"), onSelect: () => setShareOpen(true) },
    { key: "rename", group: "name", icon: <Pencil />, label: t("menu.rename"), onSelect: startRename },
    {
      key: "pin",
      group: "list",
      icon: chat.pinned ? <PinOff /> : <Pin />,
      label: chat.pinned ? t("menu.unpin") : t("menu.pin"),
      onSelect: () => patchChat({ pinned: !chat.pinned }),
    },
    {
      key: "archive",
      group: "list",
      icon: <Archive />,
      label: chat.archived ? t("menu.unarchive") : t("menu.archive"),
      onSelect: () => patchChat({ archived: !chat.archived }),
    },
    {
      key: "move",
      group: "elsewhere",
      icon: <FolderInput />,
      label: t("menu.moveToProject"),
      onSelect: () => setMoveOpen(true),
    },
    {
      key: "export",
      group: "elsewhere",
      icon: <Download />,
      label: t("menu.export"),
      onSelect: () => window.open(`/api/chats/${chat.id}/export?format=markdown`, "_blank"),
    },
    {
      key: "delete",
      group: "delete",
      icon: <Trash2 />,
      label: tc("delete"),
      variant: "destructive",
      onSelect: () => setDeleteOpen(true),
    },
  ];
  const items = main ? all.filter((i) => i.key === "export") : all;

  return (
    <>
      {children}
      <ActionMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        title={name}
        ariaLabel={t("menu.options")}
        items={items}
        contentProps={{ side: "right", align: "start", sideOffset: 8, className: "w-auto", ...contentProps }}
      >
        {/* Invisible anchor: keeps the desktop popover positioned even when the
            visible ⋮ trigger is hidden on touch, and lets a long-press open it
            (via the controlled `open`) with no tap target of its own.
            pointer-events-none so a normal tap never opens it. */}
        <DropdownMenuTrigger
          aria-hidden
          tabIndex={-1}
          nativeButton={false}
          render={<span />}
          className="pointer-events-none absolute right-1 top-1/2 z-10 h-0 w-0 -translate-y-1/2"
        />
        {/* Visible ⋮ — desktop hover-reveal; hidden on touch (pointer-coarse),
            where the row's long-press opens the same menu as a bottom sheet. A
            plain button, not the trigger, so it can sit beside the anchor and
            open the controlled menu on click. */}
        {showTrigger && (
        <button
          type="button"
          data-sidebar="menu-action"
          aria-label={t("menu.options")}
          onClick={() => setMenuOpen(true)}
          // sm:-prefixed reveals: Tailwind orders breakpoint variants after
          // pseudo-class ones, so a bare `focus-visible:opacity-100` loses to
          // `sm:opacity-0`. On the active row (solid ink) the muted/accent pair
          // has no contrast, so it takes the row's own foreground instead.
          className={`absolute right-1.5 top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground outline-hidden transition-colors hover:bg-fill hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring group-has-[[data-sidebar=menu-button][data-active]]/menu-item:text-primary-foreground/70 group-has-[[data-sidebar=menu-button][data-active]]/menu-item:hover:bg-primary-foreground/15 group-has-[[data-sidebar=menu-button][data-active]]/menu-item:hover:text-primary-foreground pointer-coarse:hidden sm:opacity-0 sm:group-hover/menu-item:opacity-100 sm:focus-visible:opacity-100 ${menuOpen ? "bg-fill-strong text-foreground sm:opacity-100 group-has-[[data-sidebar=menu-button][data-active]]/menu-item:bg-primary-foreground/15 group-has-[[data-sidebar=menu-button][data-active]]/menu-item:text-primary-foreground" : ""}`}
        >
          <MoreVertical className="size-4" />
        </button>
        )}
      </ActionMenu>

      {/* One Rename, in a dialog everywhere: the sidebar row used to turn into a
          field in place, beside a second "Update title" item that did the same job
          by another road. The suggestion is now a button inside the one dialog. */}
        <Dialog open={renaming} onOpenChange={(o) => !o && setRenaming(false)}>
          {/* Three pills in one footer row: narrower, the last one spills or wraps. */}
          <DialogContent className="sm:max-w-xl">
            <DialogHeader>
              {/* No description: the dialog is a title and one labelled field,
                  and a sentence restating "type a name" would be decoration.
                  Deliberately not a new i18n key for the same reason. */}
              <DialogTitle>{t("menu.rename")}</DialogTitle>
            </DialogHeader>
            {/* A form, so Enter saves. */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitRename();
              }}
            >
              <Input
                aria-label={t("menu.rename")}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
              />
            </form>
            <DialogFooter>
              <Button variant="ghost" size="default" className="sm:mr-auto" onClick={suggestTitle} disabled={retitling}>
                <Sparkles />
                {t("menu.regenerateTitle")}
              </Button>
              <Button variant="fill" size="default" onClick={() => setRenaming(false)}>
                {tc("cancel")}
              </Button>
              <Button size="default" onClick={submitRename}>{tc("save")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

      <MoveToProjectDialog
        open={moveOpen}
        onOpenChange={setMoveOpen}
        chat={{ id: chat.id, title: chat.title, projectId: chat.projectId ?? null }}
        onMoved={onUpdate}
      />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("menu.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("menu.deleteDescription", { title: name })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="fill" size="default" onClick={() => setDeleteOpen(false)}>
              {tc("cancel")}
            </Button>
            <Button variant="danger" size="default" onClick={deleteChat}>
              {tc("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("share.title")}</DialogTitle>
            <DialogDescription>{t("share.description")}</DialogDescription>
          </DialogHeader>

          {/* A radiogroup, not three loose buttons: this is the control that
              decides whether an internal conversation becomes publicly linkable,
              and selection was conveyed only by a tint and a check glyph. */}
          <div className="space-y-2" role="radiogroup" aria-label={t("share.title")}>
            {([
              { value: "private", icon: Lock, label: t("share.private"), hint: t("share.privateHint") },
              { value: "link", icon: Globe, label: t("share.link"), hint: t("share.linkHint") },
              { value: "users", icon: Users, label: t("share.users"), hint: t("share.usersHint") },
            ] as const).map((opt) => {
              const Icon = opt.icon;
              const active = visibility === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={savingVisibility}
                  onClick={() => changeVisibility(opt.value)}
                  className={`flex w-full items-start gap-3 rounded-row bg-card p-3 text-left shadow-paper transition-colors disabled:opacity-60 ${
                    active ? "ring-2 ring-ring" : "hover:bg-fill"
                  }`}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-meta font-medium">{opt.label}</span>
                    <span className="block text-caption text-muted-foreground">{opt.hint}</span>
                  </span>
                  {active && <Check className="mt-0.5 size-4 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>

          {visibility !== "private" && shareUrl && (
            <div className="flex items-center gap-2">
              <Input aria-label={t("share.title")} readOnly value={shareUrl} onFocus={(e) => e.target.select()} className="text-caption" />
              <Button type="button" variant="fill" size="icon-dense" onClick={copyShareUrl} aria-label={t("share.copy")}>
                {copied ? <Check /> : <Copy />}
              </Button>
            </div>
          )}

          {visibility !== "private" && (
            <DialogFooter>
              <Button variant="fill" size="default" onClick={() => changeVisibility("private")} disabled={savingVisibility}>
                {t("share.unpublish")}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
