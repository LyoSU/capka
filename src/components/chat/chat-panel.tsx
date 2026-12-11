"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import type { State } from "@/components/ui/status-pill";
import { ChatMessage, OwnBubble, reportedBranches } from "@/components/chat/message";
import type { MessageMeta } from "@/lib/chat/contracts";
import { TaskStatus } from "@/components/chat/task-status";
import { latestPlan } from "@/lib/chat/plan";
import { ChatInput, type ComposerModel } from "@/components/chat/chat-input";
import { useBranchList } from "@/hooks/use-branch-list";
import { branchGroup } from "@/components/branches/state";
import { BranchLinks } from "./branch-links";
import { useFolderSync } from "@/components/chat/use-folder-sync";
import { deriveContextFill } from "@/lib/chat/context/fill";
import { useAttachments, DRAFT_FILES_PREFIX } from "@/components/chat/use-attachments";
import { parseIntakeHash, takeIntake, type Intake } from "@/lib/chat/intake";
import { useChatDraft } from "@/components/chat/use-chat-draft";
import { useShareImport } from "@/components/chat/use-share-import";
import { ImportCard, SourceGlyph } from "@/components/chat/import-card";
import { sourceLabel } from "@/lib/import/detect";
import type { ImportSource } from "@/lib/import/types";
import type { FileRef } from "@/lib/constants";
import { modelSupportsModality, mimeToModality, type Modality } from "@/lib/providers/registry";
import { FileDropZone } from "@/components/chat/file-drop-zone";
import { ChatSecrets } from "@/components/chat/chat-secrets";
import { DEFAULT_THINK_AMOUNT, type ThinkAmount } from "@/lib/models/thinking";
import { WorkspacePanel } from "@/components/chat/workspace-panel";
import { PreviewProvider } from "@/components/chat/file-preview";
import { SelectionActions } from "@/components/chat/selection-actions";
import { useBackgroundChat, type TranscriptMessage } from "@/hooks/use-background-chat";
import { useChatScroll, ChatScrollProvider, useDisclosureAnchor, useUnreadOnce } from "@/components/chat/use-chat-scroll";
import { useIsMobile } from "@/hooks/use-mobile";
import { JumpPill } from "@/components/chat/jump-pill";
import { chatTarget } from "@/lib/workspace-target";
import { useConvSend } from "@/components/chat/conversation/use-conv-send";
import { branchRuns, useFoldOldMessages, useMessageJump, useTurnEnd } from "@/components/chat/conversation/use-conv-effects";
import { ConvHeader } from "@/components/chat/conversation/conv-header";
import { convNeed, convState } from "@/lib/chat/conv-state";
import { filesShownBefore } from "@/lib/chat/updated-files";
import { PinnedBar, usePins } from "@/components/chat/conversation/pinned-bar";
import { ConvDigest, useDigestRows, digestAfter, shownBranches, repeatedReports } from "@/components/chat/conversation/conv-digest";

interface ChatPanelProps {
  chatId: string;
  defaultModel: string;
  /** Thinking depth saved on this chat (server-resolved, "balanced" when unset). */
  initialThinkAmount?: ThinkAmount;
  projectId?: string;
  /** A branch the agent started: its main conversation, where "back" leads. */
  parentChatId?: string;
  /** The owning project's name — the channel the header wears. */
  projectName?: string;
  isAdmin?: boolean;
  /** Show the model's thinking (reasoning-visibility.ts, resolved by the page). */
  showReasoning?: boolean;
  /** The main conversation (personal or a project's): no progress chatter in it,
   *  a digest of unseen branches at the top, nothing to share, move or rename. */
  main?: boolean;
  /** Beside the transcript, after the reader: the branches panel of a main. */
  aside?: React.ReactNode;
  /** Server-known: does this chat already have messages? Lets first paint pick
   *  the transcript skeleton over the empty channel while history loads. */
  initialHasHistory?: boolean;
  /** The transcript as the server read it while rendering the page. */
  initialMessages?: TranscriptMessage[];
  /** Experimental: offer to import a pasted Claude/ChatGPT share link. */
  shareImportEnabled?: boolean;
  /** The chat's name at first paint; the header keeps it live from there. */
  title?: string | null;
  /** When the person last read this conversation (server time, ISO): what arrived
   *  after it gets the "new since you left" line, and the chat opens there. */
  lastReadAt?: string | null;
}

/**
 * What an existing chat shows before its history arrives: the shape of a
 * conversation — questions on the right, answers on the left — read from the top.
 * Decorative, so hidden from assistive tech; the log is marked busy meanwhile.
 */
function TranscriptSkeleton() {
  const widths = [["92%", "78%", "61%"], ["88%", "70%"], ["95%", "83%", "72%", "44%"]];
  return (
    <div aria-hidden className="flex flex-col gap-8 px-4 py-4 md:px-6">
      {widths.map((lines, i) => (
        <div key={i} className="space-y-5">
          <div className="flex justify-end">
            <Skeleton className={`h-11 rounded-menu ${i % 2 ? "w-36" : "w-52"}`} />
          </div>
          <div className="space-y-2.5">
            {lines.map((w) => <Skeleton key={w} className="h-4" style={{ width: w }} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Older branch reports folded into one pill (Dense, "Багато подій від гілок"): a dot per
 * branch in its state's colour and "Ще N від гілок"; pressed, the reports lay out in
 * place and the pill goes.
 */
function BranchRunFold({ messages, children }: { messages: TranscriptMessage[]; children: React.ReactNode }) {
  const t = useTranslations("chat.panel");
  const anchorDisclosure = useDisclosureAnchor();
  const [open, setOpen] = useState(false);
  const branches = messages.flatMap((m) => {
    const meta = m.metadata as MessageMeta | undefined;
    return meta?.jobNotice ? reportedBranches(m as never, meta.jobNotice.branches) : [];
  });
  if (open) return <>{children}</>;
  return (
    <div className="flex justify-center px-4 py-2 md:px-6">
      <Button
        variant="fill"
        aria-expanded={false}
        onClick={(e) => { anchorDisclosure({ reason: "trigger-press", trigger: e.currentTarget }); setOpen(true); }}
      >
        <span aria-hidden className="flex -space-x-1">
          {branches.slice(0, 3).map((b, i) => (
            <span key={i} className={`size-3 rounded-full ring-2 ring-background ${b.state === "failed" ? "bg-state-err" : "bg-state-done"}`} />
          ))}
        </span>
        {t("moreFromBranches", { count: branches.length })}
      </Button>
    </div>
  );
}

/** The calendar day `d` falls on in `timeZone`, as "YYYY-MM-DD", so two days compare as strings. */
function dayKey(d: Date, timeZone: string | undefined) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

type ModelStatus = Parameters<NonNullable<ComposerModel["onResolved"]>>[0];

export function ChatPanel({ chatId, defaultModel, initialThinkAmount, projectId, parentChatId, projectName, isAdmin, showReasoning, main, aside, initialHasHistory, initialMessages, shareImportEnabled, title, lastReadAt }: ChatPanelProps) {
  const t = useTranslations("chat");
  const tConv = useTranslations("conversation");
  const tTime = useTranslations("chat.time");
  const format = useFormatter();
  // next-intl's zone (the user's saved one), so server and browser print the same.
  const timeZone = useTimeZone();
  // Above the first message and the first of each new day: "today 12:16", "yesterday 09:40", else the date.
  const dayStamp = (iso: string) => {
    const d = new Date(iso);
    const now = new Date();
    const time = format.dateTime(d, { hour: "numeric", minute: "2-digit", timeZone });
    const days = Math.round((Date.parse(dayKey(now, timeZone)) - Date.parse(dayKey(d, timeZone))) / 86_400_000);
    if (days === 0) return tTime("today", { time });
    if (days === 1) return tTime("yesterdayAt", { time });
    return format.dateTime(d, {
      day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone,
      ...(dayKey(d, timeZone).slice(0, 4) === dayKey(now, timeZone).slice(0, 4) ? {} : { year: "numeric" }),
    });
  };
  const [model, setModel] = useState(defaultModel);

  // Thinking depth, persisted as soon as it settles (trailing 350 ms) so it survives
  // a reload of a chat not written to yet; a send carries it regardless.
  const [thinkAmount, setThinkAmount] = useState<ThinkAmount>(initialThinkAmount ?? DEFAULT_THINK_AMOUNT);
  const thinkSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleThinkAmount = useCallback(
    (next: ThinkAmount) => {
      setThinkAmount(next);
      if (thinkSaveRef.current) clearTimeout(thinkSaveRef.current);
      thinkSaveRef.current = setTimeout(() => {
        void fetch(`/api/chats/${chatId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ thinkAmount: next }),
        }).catch(() => {});
      }, 350);
    },
    [chatId],
  );

  // Whether the chat's model is still serveable, and what it reads natively — the
  // picker resolves it against the live list. Available until it settles otherwise.
  const [modelStatus, setModelStatus] = useState<ModelStatus>({ settled: false, available: true });
  const handleModelResolved = useCallback((s: ModelStatus) => setModelStatus(s), []);

  const router = useRouter();
  const chat = useBackgroundChat({ chatId, projectId, initialMessages });
  // The turn reads as over only once its last words are on screen. The reply's
  // renderer (Streamdown) paints a text change one frame after it receives it, and
  // the final words arrive in the same update that ends the turn — so the end
  // ("Download all", the composer's Send, a card leaving its live state) landed a
  // frame BEFORE the last paragraph, which then grew the reply under a finished turn.
  // Starting is immediate; ending waits two frames.
  const [isLoading, setIsLoading] = useState(chat.isLoading);
  if (chat.isLoading && !isLoading) setIsLoading(true);
  useEffect(() => {
    if (chat.isLoading || !isLoading) return;
    let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => setIsLoading(false)); });
    return () => cancelAnimationFrame(raf);
  }, [chat.isLoading, isLoading]);
  const { messages, error, historyLoaded, regenerate, editMessage, switchBranch, hasEarlier, loadEarlier, seekMessage, forkChat, stop, ensureChat, reload, awaitingInput, taskInfo, rowPending } = chat;
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const { setOpenMain, started } = useBranchList();
  const isMobile = useIsMobile();
  // The branches a reply may link inline: this main's own, and whether each waits on the person.
  const tBranches = useTranslations("branches");
  const branchLinks = useMemo(() => started && main ? {
    needs: (id: string) => { const row = started.rows.find((c) => c.id === id); return row ? branchGroup(row) === "needs_you" : null; },
    needsLabel: tBranches("status.needsYou"),
  } : null, [started, main, tBranches]);
  useEffect(() => {
    if (!main) return;
    setOpenMain({ id: chatId, running: isLoading });
    return () => setOpenMain(null);
  }, [main, chatId, isLoading, setOpenMain]);

  const lastUserId = messages.findLast((m) => m.role === "user")?.id;
  const attachments = useAttachments({ chatId, ensureChat, persistKey: DRAFT_FILES_PREFIX + chatId });
  const folderTarget = useMemo(() => chatTarget(chatId), [chatId]);
  const folderSync = useFolderSync({ target: folderTarget, ensureChat });
  const { draft: input, setDraft: setInput, clearDraft } = useChatDraft(chatId);
  const modelGone = !isLoading && modelStatus.settled && !modelStatus.available;
  // Same block, other remedy: the model is fine, its connection did not answer.
  const connectionDown = modelGone && !!modelStatus.connectionDown;
  // Choosing a model is the admin's: a member whose model was removed carries on with
  // the organisation's default (an empty ref, resolved by the server like a new chat's).
  useEffect(() => {
    if (modelGone && !connectionDown && !isAdmin && model) setModel("");
  }, [modelGone, connectionDown, isAdmin, model]);

  // The send hook comes first (the empty state depends on its queue) and reaches the
  // scroll engine, created right after it, through this box — only ever in callbacks.
  const scrollBox = useRef<ReturnType<typeof useChatScroll>["actions"] | null>(null);
  const send = useConvSend({
    chatId, chat, model, thinkAmount, input, setInput, clearDraft, attachments, folderSync,
    scroll: scrollBox, failedText: t("panel.sendFailed"),
  });
  const { outbox, sendAsUser } = send;
  // Messages sent INTO a reply, drawn at its tail until the server shows them back.
  // `""`: the reply on its way — the latest row, once that is a reply.
  const tailReply = messages.at(-1)?.role === "assistant" ? messages.at(-1)!.id : null;
  const outboxAt = useMemo(() => {
    const at = new Map<string, typeof outbox>();
    for (const x of outbox) {
      const key = x.anchor === "" ? tailReply : x.anchor;
      if (key) at.set(key, [...(at.get(key) ?? []), x]);
    }
    return at;
  }, [outbox, tailReply]);
  // Ids already on screen as a bubble inside a reply: their row, when it comes, does not
  // replay an entrance where the bubble already stands.
  const drawnRef = useRef(new Set<string>());
  for (const x of outbox) drawnRef.current.add(x.id);
  for (const m of messages) for (const sx of ((m.metadata as { inbox?: { id: string }[] } | undefined)?.inbox ?? [])) drawnRef.current.add(sx.id);
  // The empty channel ONLY for a genuinely fresh chat (the server's `initialHasHistory`
  // tells an empty chat from one mid-load); a queued ghost ends it too.
  const empty = !initialHasHistory && messages.length === 0 && outbox.length === 0;
  // The mirror case: history exists and has not arrived — a skeleton, not an empty pane.
  // A main's digest of unseen branches is placed from its branch list and the loaded
  // history (not the page's preload), which can answer after the messages are drawn:
  // the transcript waits for both (a moment, never past 1.5s), so the digest is in the
  // first paint instead of pushing every message down when it lands.
  const [listWaited, setListWaited] = useState(false);
  // This main's own list: on arrival from another main its list is still the one
  // shown for a moment, and a digest settled from it would list the wrong branches.
  const [mountedAt] = useState(() => Date.now());
  const listReady = !!started && started.at >= mountedAt;
  useEffect(() => {
    if (!main || (listReady && historyLoaded)) return;
    const timer = setTimeout(() => setListWaited(true), 1500);
    return () => clearTimeout(timer);
  }, [main, listReady, historyLoaded]);
  const holdForList = main && initialHasHistory && (!listReady || !historyLoaded) && !listWaited;
  const showSkeleton = initialHasHistory && ((!historyLoaded && messages.length === 0) || holdForList);

  // Everything about scrolling this transcript: the pin, following the tail, holding
  // the reader's place, the reading-line anchor and the jump pill.
  // The first reply new since the person last read this conversation (the sidebar's
  // unread-dot rule) — fixed for this visit, so what arrives while they are here is not
  // "new since they left", and gone on the next open, which is what marks it read.
  // Never for a chat not read yet.
  const unreadId = useUnreadOnce(chatId, () => {
    const since = lastReadAt ? Date.parse(lastReadAt) : NaN;
    return initialMessages?.find((m) => m.role === "assistant" && Date.parse((m.metadata as { createdAt?: string | null } | undefined)?.createdAt ?? "") > since)?.id ?? null;
  });
  const scroll = useChatScroll({
    // Nothing drawn while the rows are held back for the branch list: the first
    // positioning must find the saved row (or it lands at the end and stays there),
    // and the reading-line observer must be built over the rows, or no place is kept.
    turnKey: holdForList ? undefined : lastUserId, isStreaming: isLoading, messageCount: holdForList ? 0 : messages.length, enabled: !empty,
    chatKey: chatId, openAtId: unreadId, needsYou: awaitingInput,
    // Read once, at open: a reply still being written, or a question with none yet.
    openLive: initialMessages?.at(-1)?.role === "user" || !!initialMessages?.some((m) => (m.metadata as { taskStatus?: string } | undefined)?.taskStatus === "running"),
  });
  const scrollActions = scroll.actions;
  scrollBox.current = scrollActions;
  const jumpTo = useMessageJump({ scroll: scrollActions, historyLoaded, has: (id) => messages.some((m) => m.id === id), seekMessage });
  const { pins, toggle: togglePin } = usePins(chatId, messages.map((m) => m.id));
  // Before the bar's first read, the rows say whether there are pins: the room for it
  // is there in the first painted frame, not landing a moment later.
  const hasPins = pins ? pins.length > 0 : messages.some((m) => (m.metadata as { pinned?: boolean } | undefined)?.pinned);
  useFoldOldMessages(scroll.scrollRef, messages.length, isLoading);
  // A reader resting at the end stays there when the pane's width changes (a reader
  // docking or closing beside it re-wraps everything): the engine holds the line being
  // read, which would leave the last card under the composer and the pill on top of it.
  const atEnd = useRef(true);
  // Not while a reply streams: the engine is holding that turn itself, and a jump
  // would drag a reply pinned under its question down to the composer mid-sentence.
  atEnd.current = !scroll.showJump && !isLoading;
  useEffect(() => {
    const el = scroll.scrollRef.current;
    if (!el) return;
    // Followed for a moment after the width stops changing: a docking reader animates
    // it, and the card it opened from re-lays out once the reader is there.
    let w = el.clientWidth, until = 0;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== w && (atEnd.current || performance.now() < until)) until = performance.now() + 1000;
      w = el.clientWidth;
      if (performance.now() < until) scrollActions.jumpToBottom();
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [scroll.scrollRef, scrollActions]);


  // Media among the staged files the model cannot read natively — warned before sending.
  const blindModalities = useMemo(() => {
    const blind: Modality[] = [];
    for (const af of attachments.files) {
      const mod = mimeToModality(af.type);
      if (!mod || blind.includes(mod)) continue;
      if (modelSupportsModality(mod, modelStatus.provider ?? "", modelStatus.inputModalities ?? null)) continue;
      blind.push(mod);
    }
    return blind;
  }, [attachments.files, modelStatus.provider, modelStatus.inputModalities]);

  // Stable, so memo(ChatMessage) holds across keystrokes. An edit is a new turn and
  // claims the pin like a send; a regenerate re-seats the turn it already has.
  const handleFork = useCallback(async (messageId: string) => {
    const newId = await forkChat(messageId);
    if (newId) router.push(`/chat/${newId}`);
    else toast.error(t("forkFailed"));
  }, [forkChat, router, t]);
  const handleEdit = useCallback(
    (id: string, text: string, refs: FileRef[]) => {
      scrollActions.armForSend();
      return editMessage(id, text, model, refs).catch((e) => toast.error(e instanceof Error ? e.message : t("panel.sendFailed")));
    },
    [editMessage, model, t, scrollActions],
  );
  const handleRegenerate = useCallback(
    () => {
      scrollActions.pinLatest();
      return regenerate(model).catch((e) => toast.error(e instanceof Error ? e.message : t("panel.sendFailed")));
    },
    [regenerate, model, t, scrollActions],
  );

  const lastAssistantIndex = messages.findLastIndex((m) => m.role === "assistant");
  // A main's digest of unseen branches, and its runs of branch reports folded to a pill.
  // The digest is about the moment of arrival: what it lists and where it stands are
  // settled with the first drawn transcript, so nothing joins it (or moves it) later in
  // the visit. It leaves out every branch the loaded transcript already names.
  const allDigestRows = useDigestRows();
  const [digest, setDigest] = useState<{ ids: ReadonlySet<string>; after: string | null } | null>(null);
  if (main && historyLoaded && !holdForList && !digest) {
    const shown = shownBranches(messages);
    const after = digestAfter(messages, isLoading);
    setDigest({ ids: new Set(allDigestRows.filter(({ c }) => !shown.has(c.id)).map(({ c }) => c.id)), after: after >= 0 ? messages[after].id : null });
  }
  const digestRows = digest ? allDigestRows.filter(({ c }) => digest.ids.has(c.id)) : [];
  const digestAt = !digest || !digestRows.length ? -1 : digest.after === null ? 0 : messages.findIndex((m) => m.id === digest.after) + 1 || -1;
  // A report right under the reply that started its branch names no branch again.
  const repeated = useMemo(() => (main ? repeatedReports(messages) : new Map<string, ReadonlySet<string>>()), [main, messages]);
  const folds = useMemo(() => (main ? branchRuns(messages, isLoading) : new Map<number, string[]>()), [main, messages, isLoading]);
  const updatedFiles = useMemo(() => filesShownBefore(messages as never), [messages]);

  // An imported chat marks every row `import:<source>`: one pill at the very top.
  const importedFrom = (() => {
    const p = (messages[0]?.metadata as { platform?: string } | undefined)?.platform;
    return p?.startsWith("import:") ? (p.slice("import:".length) as ImportSource) : null;
  })();

  // Never in a main: it is meant to go on forever, so "N% full" reads as a countdown.
  const contextUsage = main ? null : deriveContextFill(messages);

  const toolRevision = useTurnEnd({ messages, isLoading, pullAll: folderSync.pullAll });

  // A starter or a quoted passage writes into the composer and hands it the focus.
  const [starterFocus, setStarterFocus] = useState(0);
  const fillFromStarter = useCallback(
    (text: string) => {
      setInput(text);
      setStarterFocus((n) => n + 1);
    },
    [setInput],
  );

  // Files and text handed over from outside (the OS share sheet, "Open with"):
  // staged in the composer, never sent for them.
  const { add: addFiles, restore: restoreFiles } = attachments;
  useEffect(() => {
    const apply = ({ refs, files, text }: Intake) => {
      if (refs?.length) restoreFiles(refs);
      if (files?.length) addFiles(files);
      if (text) setInput(text);
      setStarterFocus((n) => n + 1);
    };
    const fromHash = parseIntakeHash(window.location.hash);
    if (fromHash) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      apply(fromHash);
    }
    // A main also takes what was handed to "the main conversation" (launch-intake.tsx).
    const drain = () => [...takeIntake(chatId), ...(main ? takeIntake("main") : [])].forEach(apply);
    drain();
    window.addEventListener("capka:intake", drain);
    return () => window.removeEventListener("capka:intake", drain);
  }, [chatId, main, addFiles, restoreFiles, setInput]);

  // A pasted Claude/ChatGPT share link offers to import that conversation.
  const shareImport = useShareImport({
    text: input,
    model,
    onImported: (id) => {
      clearDraft();
      router.push(`/chat/${id}`);
    },
  });
  const importCardEl = shareImportEnabled && shareImport.detected ? (
    <ImportCard
      detected={shareImport.detected}
      state={shareImport.state}
      onImport={shareImport.startPreview}
      onConfirm={shareImport.confirmImport}
      onDismiss={shareImport.dismiss}
      onRetry={shareImport.retry}
    />
  ) : null;

  const [secretsOpen, setSecretsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);

  // A failed reply shows its own card; the bottom pill stays for load errors.
  const lastMsg = messages[messages.length - 1];
  const lastStatus = (lastMsg?.metadata as { taskStatus?: string } | undefined)?.taskStatus;
  const lastFailed = lastStatus === "failed";
  // A branch's state, said in its header — from what this transcript knows.
  const branchState: State | null = !parentChatId ? null
    : awaitingInput ? "need"
    : isLoading ? "work"
    : lastFailed ? "err"
    : lastStatus === "cancelled" ? "stop"
    : messages.length ? "done" : null;

  const inputEl = (
    <ChatInput
      value={input}
      onChange={setInput}
      onSubmit={send.submit}
      onStop={stop}
      isLoading={isLoading}
      // Never locked by a waiting card: a send goes past it (see useConvSend).
      awaitingInput={false}
      replyTo={send.reply}
      onClearReply={() => send.setReply(null)}
      chatId={chatId}
      files={attachments.files}
      onAddFiles={attachments.add}
      onRemoveFile={attachments.remove}
      onRetryFile={attachments.retry}
      blindModalities={blindModalities}
      contextUsage={contextUsage}
      folders={folderSync}
      focusSignal={starterFocus}
      model={{ isAdmin: !!isAdmin, value: model, onChange: setModel, onResolved: handleModelResolved, think: thinkAmount, onThinkChange: handleThinkAmount }}
      notice={
        modelGone ? (
          <>
            <AlertCircle className="size-3.5 shrink-0 text-state-need" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {connectionDown ? t(isAdmin ? "panel.connectionDownBody" : "panel.connectionDownBodyMember") : t("panel.modelGoneBody")}
            </span>
            {connectionDown && (
              <Button variant="fill" size="dense" onClick={() => modelStatus.retry?.()}>{t("panel.connectionDownRetry")}</Button>
            )}
          </>
        ) : undefined
      }
      sendBlocked={modelGone}
      onOpenSecrets={() => setSecretsOpen(true)}
      // A project's name does not fit a phone's composer: the short generic one there.
      placeholder={awaitingInput ? t("panel.orWriteOwn") : !main ? tConv("placeholderBranch") : projectName && !isMobile ? tConv("placeholderProject", { name: projectName }) : undefined}
    />
  );

  // Sent but not shown back by the server, with no reply to stand in (a send that
  // could not reach it): the person's bubble at the end, with a retry.
  const loose = outbox.filter((x) => !(x.anchor === "" ? tailReply : x.anchor) || (x.anchor !== "" && !messages.some((m) => m.id === x.anchor)));
  const outboxEl = loose.map((x) => (
    <div key={x.id} data-own-msg="" className="flex flex-col items-end px-4 pt-3 pb-1.5 md:px-6">
      <OwnBubble text={x.text} replyTo={x.replyTo} files={x.refs} chatId={chatId} delivery={x.state} onRetry={() => send.onRetry(x.id)} />
    </div>
  ));

  return (
    <BranchLinks.Provider value={branchLinks}>
    <ChatScrollProvider value={scrollActions}>
    <PreviewProvider>
    <FileDropZone onFiles={attachments.add} />
    <ChatSecrets chatId={chatId} ensureChat={ensureChat} open={secretsOpen} onOpenChange={setSecretsOpen} />
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
      {/* `overflow-clip`, not hidden: a hidden box is still scrollable by script, and
          the browser revealing the composer's caret (text put back after an early
          Stop) once scrolled this one, lifting the whole pane off its place. `min-h-0`:
          a clipping box, unlike a scrolling one, would otherwise grow to its content. */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-clip">
          {/* `overflow-anchor:none` is load-bearing: the engine does the anchoring, the
              same on every browser. The reading line is one CSS token: padding,
              scroll-padding and the line the engine measures against. */}
          <div
            ref={scroll.scrollRef}
            // The ring drawn inside: the pane fills the viewport, so an outside one is clipped.
            className="flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] focus-visible:-outline-offset-2"
            role="log"
            aria-label={t("panel.conversation")}
            // Focusable, so PageUp/PageDown/Home/End scroll it (WCAG 2.1.1). Typing
            // while it holds the focus goes on in the composer: moved in keydown, the
            // keystroke itself lands there.
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
              scroll.footerRef.current?.querySelector("textarea")?.focus();
            }}
            // A turn lands as one announcement, not a token at a time.
            aria-busy={isLoading || showSkeleton || undefined}
            style={{
              paddingTop: "calc(var(--reading-line) + env(safe-area-inset-top, 0px))",
              paddingBottom: `calc(${scroll.bottomReserve}px + var(--kb, 0px))`,
              scrollPaddingBlockStart: "calc(var(--reading-line) + env(safe-area-inset-top, 0px))",
              scrollPaddingBlockEnd: `calc(${scroll.bottomReserve}px + var(--kb, 0px))`,
              // The pinned bar (44px under the header, 8px apart) floats over the reading
              // line; a jump lands below it (use-chat-scroll `jumpToMessage`).
              ...(hasPins ? { "--pins-inset": "52px" } : {}),
            } as React.CSSProperties}
          >
            <div className="mx-auto max-w-3xl lg:max-w-4xl">
              {/* Room for the bar at the top of the transcript, so its first row is not
                  under it. Content, not padding: the engine holds what is being read
                  when it comes or goes, in the same frame (a height change it observes). */}
              <div aria-hidden className="h-(--pins-inset,0px)" />
              {importedFrom && !hasEarlier && (
                <div className="flex justify-center pb-2 pt-1">
                  <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-fill px-3 text-meta text-muted-foreground">
                    <SourceGlyph source={importedFrom} size={12} />
                    {t("panel.importedFrom", { service: sourceLabel(importedFrom) })}
                  </span>
                </div>
              )}
              {showSkeleton && <TranscriptSkeleton />}
              {hasEarlier && !holdForList && (
                <div className="flex justify-center px-4 pb-2 md:px-6">
                  <Button
                    variant="fill"
                    size="dense"
                    disabled={loadingEarlier}
                    aria-busy={loadingEarlier || undefined}
                    onClick={() => {
                      // Hold the row being read while earlier ones land above it.
                      scrollActions.holdInteraction(scroll.scrollRef.current?.querySelector("[data-msg-id]"), 1000);
                      setLoadingEarlier(true);
                      loadEarlier().finally(() => setLoadingEarlier(false));
                    }}
                  >
                    {t("panel.showEarlier")}
                  </Button>
                </div>
              )}
              {!holdForList && (() => {
                const row = (message: TranscriptMessage, i: number) => {
                  const isLast = i === messages.length - 1;
                  // Not a finished reply that only happens to be last while the next one
                  // (a branch's report, say) is read in: it would fold back to its typing line.
                  const isStreamingMsg = isLoading && isLast && message.role === "assistant" && !rowPending;
                  // A message still being sent or written has no time yet: it is now, so
                  // its day stamp is there from the start instead of pushing it down at the end.
                  const when = (m: TranscriptMessage) => (m.metadata as { createdAt?: string | null } | undefined)?.createdAt ?? new Date().toISOString();
                  const at = when(message);
                  const prev = i > 0 ? when(messages[i - 1]) : null;
                  // A new day, or the person writing again after an hour or more. Only on
                  // their row for the hour: a reply's own "now" grows while it streams and
                  // would put a stamp above it mid-turn.
                  const stamp = !prev || dayKey(new Date(prev), timeZone) !== dayKey(new Date(at), timeZone)
                    || (message.role === "user" && Date.parse(at) - Date.parse(prev) >= 3_600_000) ? dayStamp(at) : null;
                  return (
                    <div
                      key={message.id}
                      data-msg-id={message.id}
                      data-role={message.role}
                      // Anchor candidate; assistant messages also mark their blocks.
                      data-scroll-anchor="msg"
                      data-anchor-id={message.id}
                      // `flow-root`: a last child's margin stays inside the row, so the
                      // measured fold placeholder (layout-contained) is the row's whole
                      // extent and folding shifts nothing above the reply being read.
                      className="flow-root"
                      ref={message.id === lastUserId ? scroll.pinRef : undefined}
                    >
                      {message.id === unreadId && (
                        <div role="separator" className="flex items-center gap-3 px-4 pb-1 pt-4 text-caption text-muted-foreground md:px-6">
                          <span aria-hidden className="h-px flex-1 bg-border" />
                          {t("panel.unreadSince")}
                          <span aria-hidden className="h-px flex-1 bg-border" />
                        </div>
                      )}
                      {stamp && <p className="pt-2 text-center text-caption text-faint">{stamp}</p>}
                      <ChatMessage
                        message={message as never}
                        chatId={chatId}
                        isAdmin={isAdmin}
                        showReasoning={showReasoning}
                        main={main}
                        isStreaming={isStreamingMsg}
                        sandboxPending={isStreamingMsg && taskInfo.phase === "sandbox"}
                        pendingSteers={outboxAt.get(message.id)}
                        delivery={message.role !== "user" ? undefined : (message.metadata as { sending?: boolean } | undefined)?.sending ? "sending" : i < lastAssistantIndex ? "read" : "saved"}
                        onReply={send.setReply}
                        onRetrySend={send.onRetry}
                        onRegenerate={i === lastAssistantIndex ? handleRegenerate : undefined}
                        onEdit={handleEdit}
                        onSwitchBranch={switchBranch}
                        onFork={handleFork}
                        actionsDisabled={isLoading}
                        onSend={sendAsUser}
                        onReload={reload}
                        onContinue={i === lastAssistantIndex ? sendAsUser : undefined}
                        // The latest row only, nothing of the person's on its way, and a composer that can send.
                        onQuickReply={isLast && !isLoading && !outbox.length && !modelGone ? sendAsUser : undefined}
                        enter={!drawnRef.current.has(message.id)}
                        updated={updatedFiles.get(message.id)}
                        repeatedBranches={repeated.get(message.id)}
                        pinned={pins ? pins.some((p) => p.id === message.id) : !!(message.metadata as { pinned?: boolean } | undefined)?.pinned}
                        onPin={(message.metadata as { sending?: boolean } | undefined)?.sending ? undefined : togglePin}
                      />
                    </div>
                  );
                };
                const out: React.ReactNode[] = [];
                let digestDrawn = digestAt < 0;
                for (let i = 0; i < messages.length; i++) {
                  // "While you were away": at the end of what arrived meanwhile (after a
                  // fold that grew over that place, never inside it).
                  if (!digestDrawn && i >= digestAt) { digestDrawn = true; out.push(<ConvDigest key="digest" rows={digestRows} />); }
                  const fold = folds.get(i);
                  if (fold) {
                    const hidden = messages.slice(i, i + fold.length);
                    out.push(<BranchRunFold key={`fold-${messages[i].id}`} messages={hidden}>{hidden.map((m, k) => row(m, i + k))}</BranchRunFold>);
                    i += fold.length - 1;
                    continue;
                  }
                  out.push(row(messages[i], i));
                }
                if (!digestDrawn) out.push(<ConvDigest key="digest" rows={digestRows} />);
                return out;
              })()}
              {/* Inside the content, above `contentEndRef`, so "to the end" lands on them. */}
              {outboxEl}
              <div ref={scroll.contentEndRef} />
              <div ref={scroll.spacerRef} aria-hidden className="shrink-0" />
            </div>
          </div>

          {/* The header floats over the transcript, which dissolves into the fade under it. */}
          {/* `flex-wrap`: the pinned bar takes a row of its own under the header's, in this
              absolute layer, so neither the header's height nor the transcript moves. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-2 px-3 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-6">
            <div aria-hidden className="edge-fade-t edge-fade-bar -z-10" />
            {/* Under a pinned bar, the same fade again one bar lower: the gap between it
                and the header is covered, and the bar's edge dissolves as the header's does. */}
            {hasPins && <div aria-hidden className="edge-fade-t edge-fade-bar -z-10 translate-y-13" />}
            <ConvHeader
              chatId={chatId}
              title={title}
              projectId={projectId}
              projectName={projectName}
              main={main}
              branch={parentChatId ? (projectId ? `/projects/${projectId}` : "/") : undefined}
              state={branchState}
              convState={main ? convState(lastMsg as never, isLoading) : null}
              need={main ? convNeed(lastMsg as never) : null}
              onStop={() => { void stop(); }}
              folderSync={folderSync}
            />
            {pins && <PinnedBar pins={pins} onJump={jumpTo} onUnpin={(id) => togglePin({ id, text: "" }, false)} />}
          </div>


          {/* Click-through except for the real controls; lifted above the keyboard. */}
          <div
            ref={scroll.footerRef}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 pt-10 transition-transform duration-200 ease-out"
            style={{ transform: "translateY(calc(-1 * var(--kb, 0px)))" }}
          >
            <div aria-hidden className="edge-fade-b -z-10" />
            <div className="pointer-events-auto">
              {/* A load failure: a calm sentence with the way out beside it. */}
              {error && !lastFailed && (
                <div className="mx-auto flex max-w-3xl justify-center px-4 pb-2 md:px-6 lg:max-w-4xl">
                  <div role="alert" className="glass animate-pop-in flex max-w-full items-center gap-2 rounded-menu py-1 pl-4 pr-1 text-meta text-foreground">
                    <AlertCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 py-1.5">{error}</span>
                    <Button variant="ghost" onClick={reload}>
                      <RefreshCw aria-hidden="true" />
                      {t("panel.retry")}
                    </Button>
                  </div>
                </div>
              )}
              {/* Highlight a passage of a reply → quote it into the composer. */}
              <SelectionActions onPrompt={fillFromStarter} />
              {/* An empty channel (States "Перший запуск"): a quiet question and three
                  everyday office tasks just above the composer, each filling it (never
                  sending). Gone with the first message; a chat with history never has it. */}
              {empty && (
                <section className="mx-auto flex max-w-3xl flex-col gap-2 px-4 pb-3 md:px-6 lg:max-w-4xl">
                  <h1 className="animate-blur-rise text-ui text-muted-foreground">
                    {projectName ? tConv("empty.project", { name: projectName }) : tConv("empty.title")}
                  </h1>
                  <div className="flex flex-wrap gap-2">
                    {[
                      [tConv("empty.summary"), tConv("empty.summaryPrompt")],
                      [tConv("empty.notes"), tConv("empty.notesPrompt")],
                      [tConv("empty.reply"), tConv("empty.replyPrompt")],
                    ].map(([label, prompt]) => (
                      <Button key={label} variant="fill" size="dense" className="animate-blur-rise" onClick={() => fillFromStarter(prompt)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                </section>
              )}
              {importCardEl}
              {inputEl}
            </div>
          </div>

          {/* The messenger's "typing…" line, laid over the band at the top of the footer
              — the room the reserve already keeps under the last bubble — and never in
              the transcript's flow, so it coming and going moves nothing being read.
              Shown while the turn runs; the words the agent is writing run through it
              (a reply shows them only once the turn is over). Not while a card waits on the person,
              and not under the jump pill, which says "still writing" itself. The live
              region outlives its contents. The task's own flag, not the trailing
              `isLoading`: the turn's info is already reset by then. */}
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute inset-x-0 z-10 transition-transform duration-200 ease-out"
            style={{ bottom: `${scroll.bottomReserve - 34}px`, transform: "translateY(calc(-1 * var(--kb, 0px)))" }}
          >
            {chat.isLoading && !awaitingInput && !scroll.showJump && (() => {
              const last = messages[messages.length - 1] as { role: string; parts?: { type: string; state?: string; toolName?: string; input?: unknown; text?: string }[] } | undefined;
              const tail = last?.role === "assistant" ? last.parts?.at(-1) : undefined;
              const words = tail?.type === "text" ? tail.text : undefined;
              const running = tail?.type === "dynamic-tool" && (tail.state === "input-streaming" || tail.state === "input-available") ? { name: tail.toolName ?? "", input: tail.input } : null;
              return (
                <div className="mx-auto max-w-3xl px-4 md:px-6 lg:max-w-4xl">
                  <TaskStatus
                    startedAt={taskInfo.startedAt}
                    tool={words != null ? null : running ?? (taskInfo.currentTool ? { name: taskInfo.currentTool } : null)}
                    plan={last?.role === "assistant" ? latestPlan(last.parts ?? [], true) : null}
                    retrying={taskInfo.retrying}
                    phase={taskInfo.phase}
                    words={words}
                  />
                </div>
              );
            })()}
          </div>

          {/* Outside the footer's flow, resting on its fade. */}
          <JumpPill
            show={scroll.showJump}
            tone={scroll.jumpTone}
            bottom={scroll.bottomReserve - 38}
            onClick={scrollActions.jumpToBottom}
            count={scroll.unseen}
            newLabel={t("panel.newMessage", { count: scroll.unseen })}
            label={t("panel.scrollDown")}
          />
        </div>
      </div>
      <WorkspacePanel
        chatId={chatId}
        open={filesOpen}
        onOpen={() => setFilesOpen(true)}
        onClose={() => setFilesOpen(false)}
        running={isLoading}
        revision={toolRevision}
        folderSync={folderSync}
        onPrompt={fillFromStarter}
      />
      {aside}
    </div>
    </PreviewProvider>
    </ChatScrollProvider>
    </BranchLinks.Provider>
  );
}
