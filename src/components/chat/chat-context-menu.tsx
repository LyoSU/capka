"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Pin,
  PinOff,
  Archive,
  Pencil,
  Trash2,
  Download,
  Share2,
  Copy,
  Check,
  Sparkles,
} from "lucide-react";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ActionMenu, type ActionItem } from "@/components/ui/action-menu";
import { Choice } from "@/components/ui/choice";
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
  contentProps,
  shareOpen: shareOpenProp,
  onShareOpenChange,
  inlineRename = false,
  onInlineRenameDone,
}: {
  chat: ChatItem;
  onUpdate: () => void;
  children?: React.ReactNode;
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
  // Driven by the host: its own ⋮, a long-press on touch, a header title.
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
  // A header opens the menu before its row has loaded: adopt the row when it lands.
  useEffect(() => {
    setVisibility((chat.visibility as Visibility) ?? "private");
    setShareToken(chat.shareToken ?? null);
  }, [chat.visibility, chat.shareToken]);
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
      return true;
    } catch (e) {
      failed(e, t("menu.updateFailed"));
      return false;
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
          className="h-6 px-1.5 text-field md:text-meta"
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
      // Archiving is only a flag, so it is done at once with the way back in the toast.
      onSelect: async () => {
        if ((await patchChat({ archived: !chat.archived })) && !chat.archived) {
          toast.success(t("menu.archivedToast"), { action: { label: t("menu.archiveUndo"), onClick: () => void patchChat({ archived: false }) } });
        }
      },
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
        {/* Invisible anchor: keeps the desktop popover positioned beside the row
            (its host draws the visible ⋮) and lets a long-press open it through
            the controlled `open` with no tap target of its own. */}
        <DropdownMenuTrigger
          aria-hidden
          tabIndex={-1}
          nativeButton={false}
          render={<span />}
          className="pointer-events-none absolute right-1 top-1/2 z-10 h-0 w-0 -translate-y-1/2"
        />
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

          {/* Whether an internal conversation becomes publicly linkable: a radio
              group, so the choice is announced, not only tinted. */}
          <Choice
            label={t("share.title")}
            value={visibility}
            disabled={savingVisibility}
            onChange={changeVisibility}
            options={[
              { key: "private", label: t("share.private"), hint: t("share.privateHint") },
              { key: "link", label: t("share.link"), hint: t("share.linkHint") },
              { key: "users", label: t("share.users"), hint: t("share.usersHint") },
            ]}
          />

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
