"use client";

import { createContext, useContext, useState, type ComponentPropsWithoutRef, type MouseEvent } from "react";
import { ChatImage } from "./chat-image";
import { useTranslations } from "next-intl";
import { visit, SKIP } from "unist-util-visit";
import type { Root, RootContent } from "mdast";
import { useFileStatus, type PreviewFile } from "./files/file-status";
import { usePreview } from "./files/preview-context";
import { fileKind } from "@/lib/file-kinds";
import { freshWorkspacePathRe, isSafeWorkspaceRel, workspaceRelFromHref } from "@/lib/chat/artifacts";
import { CitationChip } from "./sources";
import type { NumberedSource } from "@/lib/mcp/search-normalize";
import { Hint } from "@/components/ui/tooltip";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { linkNeedsConfirm } from "@/lib/link-safety";
import { cn } from "@/lib/utils";

/** An mdast link to a workspace file, captioned with just the file name. */
function fileLink(rel: string): RootContent {
  const name = rel.split("/").pop() || rel;
  return { type: "link", url: `/workspace/${rel}`, title: null, children: [{ type: "text", value: name }] };
}

/**
 * remark plugin: turn the `/workspace/<file>` paths an assistant writes — in
 * prose or in inline `code` — into links to that file. The markdown renderer
 * then shows them as clickable file chips (see makeWorkspaceComponents). Fenced
 * code blocks are a different node type and are left untouched, so code samples
 * keep their highlighting. Traversal paths are ignored (shared safe check).
 */
export function remarkWorkspacePaths() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (!parent || index == null) return;

      if (node.type === "inlineCode") {
        const rel = workspaceRelFromHref(node.value);
        if (rel) parent.children[index] = fileLink(rel);
        return;
      }

      if (node.type === "text") {
        const value = node.value;
        // Fresh regex — the exported one is global and carries lastIndex state.
        const re = freshWorkspacePathRe();
        const out: RootContent[] = [];
        let last = 0;
        for (let m = re.exec(value); m; m = re.exec(value)) {
          if (!isSafeWorkspaceRel(m[1])) continue;
          if (m.index > last) out.push({ type: "text", value: value.slice(last, m.index) });
          out.push(fileLink(m[1]));
          last = m.index + m[0].length;
        }
        if (out.length === 0) return;
        if (last < value.length) out.push({ type: "text", value: value.slice(last) });
        parent.children.splice(index, 1, ...out);
        return [SKIP, index + out.length];
      }
    });
  };
}

/**
 * Whether the reply the chips sit in is still being written. Published as context
 * rather than closed over by `makeWorkspaceComponents`: Streamdown's memo does not
 * compare `components`, so a factory re-run on the streaming flag could only reach
 * the renderer by remounting it — a full re-parse of the whole message at the very
 * moment the reader's eye is on its last line. A context value changes without the
 * tree changing.
 */
export const LiveContext = createContext(false);

/** Every file the reply around `el` names — its chips and its cards, in reading
 *  order — so the reader pages through the reply's set, not one file alone. */
function replySet(el: HTMLElement, file: PreviewFile): { files: PreviewFile[]; index: number } {
  const reply = el.closest("[data-msg-id]") ?? el.parentElement;
  const paths = [...new Set([...(reply?.querySelectorAll<HTMLElement>("[data-workspace-file]") ?? [])].map((n) => n.dataset.workspaceFile!))];
  const files = paths.map((path) => ({ path, name: path.split("/").pop() || path, chatId: file.chatId }));
  const index = paths.indexOf(file.path);
  return index >= 0 ? { files, index } : { files: [file], index: 0 };
}

/** A workspace file the model named, as a fill pill in the prose: type glyph and
 *  name, opening the reader. A path the model named but never created is struck
 *  through and inert (see useFileStatus). */
function WorkspacePathChip({ rel, chatId }: { rel: string; chatId: string }) {
  const live = useContext(LiveContext);
  const { open } = usePreview();
  const tw = useTranslations("chat.workspace");
  const name = rel.split("/").pop() || rel;
  const { Icon, color } = fileKind(name);
  const file: PreviewFile = { path: rel, name, chatId };
  // Verify once the reply is final; while streaming stay optimistic.
  const missing = useFileStatus(file, !live) === "gone";
  const cls = "mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full bg-fill px-2 align-baseline font-medium text-foreground no-underline";
  const inner = (
    <>
      <Icon aria-hidden className={cn("size-4 shrink-0", !missing && color)} />
      <span className="truncate">{name}</span>
    </>
  );
  if (missing)
    return (
      <Hint label={tw("notCreated")}>
        <span className={cn(cls, "text-muted-foreground line-through")}>{inner}</span>
      </Hint>
    );
  // Named for a person, never by the sandbox path: the chip already shows the file's name,
  // so the hint only adds where it sits when that is a folder, and says nothing otherwise.
  const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : null;
  const label = folder ? tw("openFileIn", { name, folder }) : tw("openFile", { name });
  return (
    <Hint label={folder && label}>
      <button
        type="button"
        aria-label={label}
        data-workspace-file={rel}
        onClick={(e) => {
          const set = replySet(e.currentTarget, file);
          open(set.files, set.index);
        }}
        className={cn(cls, "hit cursor-pointer transition-colors hover:bg-fill-strong active:bg-fill-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
      >
        {inner}
      </button>
    </Hint>
  );
}

/** A link in a reply. One whose text is not plainly its own address asks first, showing
 *  where it really goes (see linkNeedsConfirm). Middle-click asks too. */
function ReplyLink({ href, children, ...rest }: ComponentPropsWithoutRef<"a">) {
  const t = useTranslations("chat.link");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const check = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button > 1 || !href || !linkNeedsConfirm(href, e.currentTarget.textContent ?? "")) return;
    e.preventDefault();
    setOpen(true);
  };
  return (
    <>
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" {...rest} onClick={check} onAuxClick={check}>
        {children}
      </a>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="rounded-row bg-fill px-3 py-2 text-ui break-all text-foreground">{href}</p>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                window.open(href, "_blank", "noopener,noreferrer");
                setOpen(false);
              }}
            >
              {t("open")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * Markdown `components` for the chat transcript: render links the remark plugin
 * produced for `/workspace/` files as file chips, and the numbered links the
 * citations plugin produced as citation chips; everything else is a normal,
 * safe external link. Closes over chatId so the file chip can address the file.
 *
 * Citations are recognized by CONTENT (label is the source's number, href is
 * the source's url), not by the `data-citation` attribute the plugin also sets:
 * Streamdown sanitizes the tree with rehype-sanitize's default schema, which
 * strips data-* attributes before components ever see them.
 */
export function makeWorkspaceComponents(chatId?: string, sources?: NumberedSource[]) {
  const byN = sources?.length ? new Map(sources.map((s) => [s.n, s])) : null;
  return {
    // Every image gets a reserved box and a fade-in (see ChatImage); Streamdown's
    // own renderer lets an unsized picture shove the transcript when it decodes.
    img({ src, alt }: ComponentPropsWithoutRef<"img">) {
      return <ChatImage src={typeof src === "string" ? src : undefined} alt={alt} />;
    },
    // The `node` prop react-markdown also passes is destructured away so it
    // never lands on the DOM element.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructured only to keep react-markdown's AST handle off the DOM element
    a({ href, children, node: _node, ...rest }: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
      const rel = typeof href === "string" ? workspaceRelFromHref(href) : null;
      if (rel && chatId) return <WorkspacePathChip rel={rel} chatId={chatId} />;
      // `[[2]](url)` arrives as a link labelled "[2]" — the brackets are the
      // citation's own markup, not part of its label.
      const label = typeof children === "string" ? children.replace(/^\[(\d{1,4})\]$/, "$1") : null;
      if (byN && label && /^\d{1,4}$/.test(label)) {
        const source = byN.get(parseInt(label, 10));
        // Both matches exact, so the chip never changes what the model wrote:
        // canonical text equality keeps a hand-written "007" a plain link, and
        // URL equality keeps a model-authored [7](elsewhere) pointing elsewhere
        // instead of being silently redirected to the numbered source.
        if (source && String(source.n) === label && source.url === href) {
          return <CitationChip n={source.n} source={source} />;
        }
      }
      return <ReplyLink href={href} {...rest}>{children}</ReplyLink>;
    },
  };
}
