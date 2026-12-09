"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import type { State } from "@/components/ui/status-pill";
import { ChatMessage } from "@/components/chat/message";
import { QueuedBubble, QueuedCaption } from "@/components/chat/queued-bubble";
import { TaskStatus } from "@/components/chat/task-status";
import { ChatInput, type ComposerModel } from "@/components/chat/chat-input";
import { useBranchList } from "@/hooks/use-branch-list";
import { useFolderSync } from "@/components/chat/use-folder-sync";
import { deriveContextFill } from "@/lib/chat/context/fill";
import { useAttachments, DRAFT_FILES_PREFIX } from "@/components/chat/use-attachments";
import { parseIntakeHash, takeIntake, type Intake } from "@/lib/chat/intake";
import { useChatDraft } from "@/components/chat/use-chat-draft";
import { visibleQueue } from "@/components/chat/use-chat-queue";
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
import { MoveToProjectDialog } from "@/components/projects/move-to-project-dialog";
import { ChannelMark } from "@/components/projects/channel";
import { FileTypeSuggestions } from "@/components/chat/file-type-suggestions";
import { SelectionActions } from "@/components/chat/selection-actions";
import { useBackgroundChat, type TranscriptMessage } from "@/hooks/use-background-chat";
import { useChatScroll, ChatScrollProvider } from "@/components/chat/use-chat-scroll";
import { JumpPill } from "@/components/chat/jump-pill";
import { ClawMark } from "@/components/brand/claw-mark";
import { pickGreeting } from "@/lib/chat/greeting";
import { chatTarget } from "@/lib/workspace-target";
import { useConvSend } from "@/components/chat/conversation/use-conv-send";
import { useFoldOldMessages, useMessageJump, useTurnEnd } from "@/components/chat/conversation/use-conv-effects";
import { ConvHeader } from "@/components/chat/conversation/conv-header";
import { ConvDigest } from "@/components/chat/conversation/conv-digest";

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
  /** The main conversation (personal or a project's): no progress chatter in it,
   *  a digest of unseen branches at the top, nothing to share, move or rename. */
  main?: boolean;
  /** Beside the transcript, after the reader: the branches panel of a main. */
  aside?: React.ReactNode;
  /** Server-known: does this chat already have messages? Lets first paint pick
   *  the message-stream shell over the new-chat greeting while history loads. */
  initialHasHistory?: boolean;
  /** The transcript as the server read it while rendering the page. */
  initialMessages?: TranscriptMessage[];
  /** The signed-in user's display name — woven into the new-chat greeting. */
  userName?: string | null;
  /** Experimental: offer to import a pasted Claude/ChatGPT share link. */
  shareImportEnabled?: boolean;
  /** The chat's name at first paint; the header keeps it live from there. */
  title?: string | null;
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
            <Skeleton className={`h-11 rounded-card ${i % 2 ? "w-36" : "w-52"}`} />
          </div>
          <div className="space-y-2.5">
            {lines.map((w) => <Skeleton key={w} className="h-4" style={{ width: w }} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The calendar day `d` falls on in `timeZone`, as "YYYY-MM-DD", so two days compare as strings. */
function dayKey(d: Date, timeZone: string | undefined) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

type ModelStatus = Parameters<NonNullable<ComposerModel["onResolved"]>>[0];

export function ChatPanel({ chatId, defaultModel, initialThinkAmount, projectId, parentChatId, projectName, isAdmin, main, aside, initialHasHistory, initialMessages, userName, shareImportEnabled, title }: ChatPanelProps) {
  const t = useTranslations("chat");
  const tGreeting = useTranslations("chat.greetings");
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

  // Random and time-of-day dependent: picked after mount, per chat.
  const [greeting, setGreeting] = useState<string | null>(null);
  useEffect(() => {
    setGreeting(pickGreeting({ name: userName, t: tGreeting }));
  }, [chatId, userName, tGreeting]);
  const router = useRouter();
  const chat = useBackgroundChat({ chatId, projectId, initialMessages });
  const { messages, isLoading, error, historyLoaded, regenerate, editMessage, switchBranch, hasEarlier, loadEarlier, seekMessage, forkChat, stop, ensureChat, reload, awaitingInput, taskInfo, queuedTurn, refreshQueuedTurn } = chat;
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const { setOpenMain } = useBranchList();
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

  // The send hook comes first (the greeting depends on its queue) and reaches the
  // scroll engine, created right after it, through this box — only ever in callbacks.
  const scrollBox = useRef<ReturnType<typeof useChatScroll>["actions"] | null>(null);
  const send = useConvSend({
    chatId, chat, model, thinkAmount, input, setInput, clearDraft, attachments, folderSync,
    scroll: scrollBox, modelGone, failedText: t("panel.sendFailed"),
  });
  const { queued, setQueued, sending, messageIds, ghostedRef, editingId, setEditingId, pendingSteers, canSteer, steer, sendAsUser } = send;
  // Show the greeting ONLY for a genuinely fresh chat (the server's `initialHasHistory`
  // tells an empty chat from one mid-load); a queued ghost ends it too.
  const showGreeting = !initialHasHistory && messages.length === 0 && queued.length === 0;
  // The mirror case: history exists and has not arrived — a skeleton, not an empty pane.
  const showSkeleton = initialHasHistory && !historyLoaded && messages.length === 0;

  // Everything about scrolling this transcript: the pin, following the tail, holding
  // the reader's place, the reading-line anchor and the jump pill.
  const scroll = useChatScroll({ turnKey: lastUserId, isStreaming: isLoading, messageCount: messages.length, enabled: !showGreeting });
  const scrollActions = scroll.actions;
  scrollBox.current = scrollActions;
  useMessageJump({ scroll: scrollActions, historyLoaded, has: (id) => messages.some((m) => m.id === id), seekMessage });
  useFoldOldMessages(scroll.scrollRef, messages.length, isLoading);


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
    const drain = () => takeIntake(chatId).forEach(apply);
    drain();
    window.addEventListener("capka:intake", drain);
    return () => window.removeEventListener("capka:intake", drain);
  }, [chatId, addFiles, restoreFiles, setInput]);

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
  const [moveOpen, setMoveOpen] = useState(false);
  const ghostGroupRef = useRef<HTMLDivElement>(null);

  // A failed reply shows its own card; the bottom pill stays for load errors.
  const lastMsg = messages[messages.length - 1];
  const lastFailed = (lastMsg?.metadata as { taskStatus?: string } | undefined)?.taskStatus === "failed";
  // A branch's state, said in its header — from what this transcript knows.
  const branchState: State | null = !parentChatId ? null
    : awaitingInput ? "need"
    : isLoading ? "work"
    : lastFailed ? "err"
    : messages.length ? "done" : null;

  const inputEl = (
    <ChatInput
      value={input}
      onChange={setInput}
      onSubmit={send.submit}
      onStop={stop}
      isLoading={isLoading}
      awaitingInput={awaitingInput}
      canSteer={canSteer}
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
      onMoveToProject={showGreeting || main ? undefined : () => setMoveOpen(true)}
      projectName={projectName}
    />
  );

  // Messages typed while a reply runs, drawn translucent where they will land.
  const ghosts = visibleQueue({ sending, queued, messageIds });
  const ghostsEl = ghosts.length > 0 ? (
    // The group takes the focus when a removed ghost unmounts the × that held it.
    <div ref={ghostGroupRef} tabIndex={-1} role="group" aria-label={t("panel.queuedPending")} className="focus:outline-none">
      {ghosts.map((q) => {
        // Already handed to the server: neither pencil nor ×.
        const onWire = q.id === sending?.id;
        return (
          <QueuedBubble
            key={q.id}
            text={q.text}
            refs={q.refs}
            chatId={chatId}
            editing={editingId === q.id}
            onEditingChange={onWire ? undefined : (open) => setEditingId(open ? q.id : null)}
            onEdit={onWire ? undefined : (next, nextRefs) => {
              setQueued((qq) => qq.map((x) => (x.id === q.id ? { ...x, text: next, refs: nextRefs } : x)));
            }}
            onCancel={onWire ? undefined : () => {
              setQueued((qq) => qq.filter((x) => x.id !== q.id));
              if (editingId === q.id) setEditingId(null);
              ghostGroupRef.current?.focus();
            }}
            onSteer={!onWire && canSteer && q.text && q.refs.length === 0 ? async () => {
              if (await steer(q.id, q.text)) {
                setQueued((qq) => qq.filter((x) => x.id !== q.id));
                ghostGroupRef.current?.focus();
              }
            } : undefined}
          />
        );
      })}
      <QueuedCaption
        count={ghosts.length}
        held={editingId !== null}
        label={awaitingInput && editingId === null ? t("panel.queuedAwaiting", { count: ghosts.length }) : undefined}
        onSendNow={isLoading && !awaitingInput && historyLoaded ? () => { void stop(); } : undefined}
      />
    </div>
  ) : null;

  // A waiting turn NOT typed here (Telegram, another device, an automation).
  const serverQueued = !sending && queuedTurn ? queuedTurn : null;
  const serverQueuedEl = serverQueued ? (
    <QueuedCaption
      label={t(
        serverQueued.platform === "telegram" ? "panel.serverQueuedTelegram"
        : serverQueued.platform === "automation" ? "panel.serverQueuedAutomation"
        : "panel.serverQueuedDevice",
      )}
      onSendNow={isLoading && !awaitingInput && historyLoaded ? () => { void stop(); } : undefined}
      onDrop={() => {
        void fetch(`/api/tasks/${serverQueued.id}/cancel`, { method: "POST" })
          .catch(() => {})
          .then(() => refreshQueuedTurn());
      }}
    />
  ) : null;

  return (
    <ChatScrollProvider value={scrollActions}>
    <PreviewProvider>
    <FileDropZone onFiles={attachments.add} />
    <ChatSecrets chatId={chatId} ensureChat={ensureChat} open={secretsOpen} onOpenChange={setSecretsOpen} />
    <MoveToProjectDialog
      open={moveOpen}
      onOpenChange={setMoveOpen}
      chat={{ id: chatId, title: title ?? null, projectId: projectId ?? null }}
      onMoved={() => {
        window.dispatchEvent(new CustomEvent("chat:changed", { detail: { id: chatId } }));
        router.refresh();
      }}
    />
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
      {showGreeting ? (
        <div className="relative flex flex-1 flex-col overflow-hidden">
          <SidebarTrigger className="absolute left-3 top-[max(0.75rem,env(safe-area-inset-top))] z-20 glass md:hidden" />
          {/* Centres when it fits, scrolls when it does not (a phone with its keyboard up). */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden" style={{ paddingBottom: "calc(2.5rem + var(--kb, 0px))" }}>
          <div className="flex min-h-full flex-col items-center justify-center py-10">
          <div className="relative z-10 w-full">
            <div className="mb-8 flex flex-col items-center px-6">
              <ClawMark animated className="size-12 text-foreground md:size-14" />
              <h1 className="animate-claw-greet mt-5 text-balance text-center text-page font-semibold text-foreground">
                {greeting ?? t("panel.greeting")}
              </h1>
              {/* Where this conversation will live, so nobody types into the wrong channel. */}
              {projectId && projectName && (
                <Link href={`/projects/${projectId}`} className="animate-claw-greet mt-4 inline-flex min-h-11 max-w-full items-center gap-2 rounded-full px-3 text-meta text-muted-foreground hover:text-foreground">
                  <ChannelMark projectId={projectId} />
                  <span className="truncate">{main ? tConv("placeholderProject", { name: projectName }) : t("panel.newChatInProject", { name: projectName })}</span>
                </Link>
              )}
            </div>

            {importCardEl}
            <div className="animate-blur-rise [--delay:80ms]">{inputEl}</div>

            <div className="mx-auto max-w-3xl px-4 md:px-6 lg:max-w-4xl">
              {/* The starters collapse (grid-rows 1fr→0fr) the moment the person types. */}
              <div
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${input ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"}`}
                inert={input ? true : undefined}
              >
                <div className="overflow-hidden">
                  <div className="animate-blur-rise pt-8 [--delay:200ms]">
                    <FileTypeSuggestions onPick={fillFromStarter} />
                  </div>
                </div>
              </div>
            </div>
          </div>
          </div>
          </div>
        </div>
      ) : (
        <div className="relative flex flex-1 flex-col overflow-hidden">
          {/* `overflow-anchor:none` is load-bearing: the engine does the anchoring, the
              same on every browser. The reading line is one CSS token: padding,
              scroll-padding and the line the engine measures against.
              `container-type: inline-size` lets a wide table measure this element. */}
          <div
            ref={scroll.scrollRef}
            className="flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] [container-type:inline-size]"
            role="log"
            aria-label={t("panel.conversation")}
            // A turn lands as one announcement, not a token at a time.
            aria-busy={isLoading || showSkeleton || undefined}
            style={{
              paddingTop: "calc(var(--reading-line) + env(safe-area-inset-top, 0px))",
              paddingBottom: `calc(${scroll.bottomReserve}px + var(--kb, 0px))`,
              scrollPaddingBlockStart: "calc(var(--reading-line) + env(safe-area-inset-top, 0px))",
              scrollPaddingBlockEnd: `calc(${scroll.bottomReserve}px + var(--kb, 0px))`,
            }}
          >
            {/* `--table-wide`: how far a wide table may run past the column into the margins. */}
            <div className="mx-auto max-w-3xl lg:max-w-4xl md:[--table-wide:max(0px,calc((100cqw_-_48rem)_/_2_-_1rem))] lg:[--table-wide:max(0px,calc((100cqw_-_56rem)_/_2_-_1rem))]">
              {importedFrom && !hasEarlier && (
                <div className="flex justify-center pb-2 pt-1">
                  <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-fill px-3 text-caption text-muted-foreground">
                    <SourceGlyph source={importedFrom} size={12} />
                    {t("panel.importedFrom", { service: sourceLabel(importedFrom) })}
                  </span>
                </div>
              )}
              {showSkeleton && <TranscriptSkeleton />}
              {main && historyLoaded && <ConvDigest />}
              {hasEarlier && (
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
              {messages.map((message, i) => {
                const isLast = i === messages.length - 1;
                const isStreamingMsg = isLoading && isLast && message.role === "assistant";
                const at = (message.metadata as { createdAt?: string | null } | undefined)?.createdAt;
                const prevAt = i > 0 ? (messages[i - 1].metadata as { createdAt?: string | null } | undefined)?.createdAt : null;
                const stamp = at && (i === 0 || (prevAt && dayKey(new Date(prevAt), timeZone) !== dayKey(new Date(at), timeZone))) ? dayStamp(at) : null;
                return (
                  <div
                    key={message.id}
                    data-msg-id={message.id}
                    data-role={message.role}
                    // Anchor candidate; assistant messages also mark their blocks.
                    data-scroll-anchor="msg"
                    data-anchor-id={message.id}
                    ref={message.id === lastUserId ? scroll.pinRef : undefined}
                  >
                    {stamp && <p className="pt-2 text-center text-caption text-faint">{stamp}</p>}
                    <ChatMessage
                      message={message as never}
                      chatId={chatId}
                      isAdmin={isAdmin}
                      main={main}
                      isStreaming={isStreamingMsg}
                      sandboxPending={isStreamingMsg && taskInfo.phase === "sandbox"}
                      pendingSteers={isStreamingMsg ? pendingSteers : undefined}
                      onRegenerate={i === lastAssistantIndex ? handleRegenerate : undefined}
                      onEdit={handleEdit}
                      onSwitchBranch={switchBranch}
                      onFork={handleFork}
                      actionsDisabled={isLoading}
                      onSend={sendAsUser}
                      onReload={reload}
                      onContinue={i === lastAssistantIndex ? sendAsUser : undefined}
                      enter={!ghostedRef.current.has(message.id)}
                    />
                  </div>
                );
              })}
              {/* One persistent "working…" row, so it never remounts: while nothing has
                  streamed, after a tool returned and the model is deciding, during a
                  provider stall, and (deciding by the silence itself) under text that
                  stopped growing. In a main there is no rail for it to continue. */}
              {isLoading && (() => {
                const last = messages[messages.length - 1] as { role: string; parts?: { type: string; state?: string; toolName?: string }[] } | undefined;
                const tail = last?.parts?.at(-1);
                const afterTool = last?.role === "assistant" && tail?.type === "dynamic-tool" && !!tail.state?.startsWith("output-");
                const showStatus = !!taskInfo.retrying || (!!last && (last.role === "user" || (last.role === "assistant" && (last.parts?.length ?? 0) === 0) || afterTool));
                const continuesRail = !main && afterTool && tail?.toolName !== "manage" && tail?.toolName !== "ask" && tail?.toolName !== "update_plan";
                const quietText = last?.role === "assistant" && tail?.type === "text";
                return showStatus || quietText ? (
                  <div className={continuesRail ? "-mt-4 px-4 pb-4 md:px-6" : "px-4 py-4 md:px-6"}>
                    <TaskStatus startedAt={taskInfo.startedAt} currentTool={taskInfo.currentTool} retrying={taskInfo.retrying} phase={taskInfo.phase} continuesRail={continuesRail} quietSince={quietText && !showStatus ? taskInfo.lastEventAt : undefined} />
                  </div>
                ) : null;
              })()}
              {/* Inside the content, above `contentEndRef`, so "to the end" lands on them. */}
              {ghostsEl}
              {serverQueuedEl}
              <div ref={scroll.contentEndRef} />
              <div ref={scroll.spacerRef} aria-hidden className="shrink-0" />
            </div>
          </div>

          {/* The header floats over the transcript, which dissolves into the fade under it. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-2 px-3 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-6">
            <div aria-hidden className="edge-fade-t -z-10" />
            <ConvHeader
              chatId={chatId}
              title={title}
              projectId={projectId}
              projectName={projectName}
              main={main}
              branch={parentChatId ? (projectId ? `/projects/${projectId}` : "/") : undefined}
              state={branchState}
              folderSync={folderSync}
            />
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
                  <div role="alert" className="glass animate-pop-in flex max-w-full items-center gap-2 rounded-bar py-1 pl-4 pr-1 text-meta text-foreground">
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
              {importCardEl}
              {inputEl}
            </div>
          </div>

          {/* Outside the footer's flow, resting on its fade. */}
          <JumpPill
            show={scroll.showJump}
            tone={scroll.jumpTone}
            bottom={scroll.bottomReserve - 38}
            onClick={scrollActions.jumpToBottom}
            newLabel={t("panel.newMessage")}
            label={t("panel.scrollDown")}
          />
        </div>
      )}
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
  );
}
