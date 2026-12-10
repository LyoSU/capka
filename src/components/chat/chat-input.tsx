"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUp, Info, Loader2, Mic, Reply, Square, Undo2, X } from "lucide-react";
import { IconButton } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { ContextMeter } from "@/components/chat/context-meter";
import { ComposerMenu } from "@/components/chat/composer-menu";
import { composerSlot, upEditsLast } from "@/components/chat/composer-slot";
import { MicSettings } from "@/components/chat/mic-settings";
import { FolderChips } from "@/components/chat/folder-chips";
import { AttachmentTray } from "@/components/chat/attachment-tray";
import { thinkingStops } from "@/components/chat/thinking-picker";
import { useAutoGrow } from "@/components/chat/use-auto-grow";
import { useDictation, useDictationLang, type DictationErrorKind } from "@/components/chat/use-dictation";
import { groupOf, refOf, stripGroup, useModelCatalog, type ModelStatus } from "@/components/chat/composer/models";
import { insertAtCaret, PASTE_AS_FILE_CHARS, pastedTextFile, uniquelyNamedPaste } from "@/components/chat/composer/paste";
import { useIsMobile, MOBILE_BREAKPOINT } from "@/hooks/use-mobile";
import { useLongPress } from "@/hooks/use-long-press";
import { clampAmount, type ThinkAmount } from "@/lib/models/thinking";
import type { FileRef } from "@/lib/constants";
import type { ReplyTo } from "@/lib/chat/contracts";
import type { Modality } from "@/lib/providers/registry";
import type { ModelInfo } from "@/app/api/models/route";
import type { useFolderSync } from "@/components/chat/use-folder-sync";

export { PASTE_AS_FILE_CHARS, pastedTextFile, isPastedText, insertAtCaret, uniquelyNamedPaste } from "@/components/chat/composer/paste";

/**
 * A composer attachment, uploaded eagerly on attach: `uploading`, then `ready`
 * with its sandbox `ref`, or `error` (retryable). `file` holds local bytes for a
 * fresh one and is absent for one restored from a draft. `owned` marks a file this
 * composer uploaded, the only kind deleted from the sandbox when detached.
 */
export type AttachedFile = {
  id: string;
  status: "uploading" | "ready" | "error";
  name: string;
  type: string;
  file?: File;
  ref?: FileRef;
  owned?: boolean;
};

/** The chat's model and answer depth. The composer resolves the model for every
 *  user (so a gone model blocks sending and unreadable attachments are flagged);
 *  only an admin gets the row that changes it. */
export type ComposerModel = {
  isAdmin: boolean;
  value: string;
  onChange: (ref: string) => void;
  onResolved?: (status: ModelStatus) => void;
  think: ThinkAmount;
  onThinkChange: (v: ThinkAmount) => void;
};

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Always sends: the server places the message (into the running reply or next). */
  onSubmit: () => void;
  onStop: () => void;
  isLoading: boolean;
  /** A card above awaits the user (approval or question): it is the only next action. */
  awaitingInput?: boolean;
  /** The bubble the next message answers: a dismissible quote above the field. */
  replyTo?: ReplyTo | null;
  onClearReply?: () => void;
  chatId: string;
  files: AttachedFile[];
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveFile: (id: string) => void;
  onRetryFile: (id: string) => void;
  /** Staged media the current model cannot read natively — a quiet line before sending. */
  blindModalities?: Modality[];
  /** Context-window fill; the meter shows from half full. The panel passes none in the main conversation. */
  contextUsage?: { used: number; window: number } | null;
  folders?: ReturnType<typeof useFolderSync>;
  /** Bumped when something outside wrote into the composer: take the focus, caret at the end. */
  focusSignal?: number;
  model?: ComposerModel;
  /** A sentence the composer has to say about itself (the model is gone, its connection is down), above the row. */
  notice?: ReactNode;
  /** Refuses sending (Enter and the button) but not typing, so the draft survives. */
  sendBlocked?: boolean;
  onOpenSecrets?: () => void;
  /** What the empty box says (a project's "Write in Marketing"); the generic line otherwise. */
  placeholder?: string;
}

/**
 * The composer: one glass pill — "+", the growing text, the one action (record,
 * send, stop). Everything else opens from "+" or from holding the microphone.
 */
export function ChatInput({
  value, onChange, onSubmit, onStop, isLoading, awaitingInput = false, replyTo, onClearReply, chatId,
  files, onAddFiles, onRemoveFile, onRetryFile, blindModalities, contextUsage, focusSignal, folders,
  model, notice, sendBlocked = false, onOpenSecrets, placeholder: idle,
}: ChatInputProps) {
  const t = useTranslations("chat.input");
  const tNotice = useTranslations("chat.notice");
  const tm = useTranslations("chat.model");
  const tt = useTranslations("chat.thinking");
  const locale = useLocale();
  const isMobile = useIsMobile();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const micRef = useRef<HTMLButtonElement>(null);
  const [micOpen, setMicOpen] = useState(false);
  const resize = useAutoGrow(textareaRef, value);

  // The model, resolved here for everyone; an off-catalog pick is remembered so it is not reported gone.
  const [picked, setPicked] = useState<ModelInfo | null>(null);
  const catalog = useModelCatalog({ mode: "active" }, model?.value ?? "", tm("loadError"), model?.onResolved, picked);
  const stops = thinkingStops(catalog.provider, catalog.reasoning, catalog.efforts);
  const menuModel = model && {
    isAdmin: model.isAdmin,
    state: catalog.state,
    currentRef: catalog.current ? refOf(catalog.current) : model.value,
    currentName: catalog.current ? stripGroup(catalog.current.name, groupOf(catalog.current)) : "",
    missing: catalog.missing,
    onSelect: (m: ModelInfo) => {
      if (!catalog.state.models.some((x) => refOf(x) === refOf(m))) setPicked(m);
      model.onChange(refOf(m));
    },
    think: model.think,
    onThinkChange: model.onThinkChange,
    provider: catalog.provider,
    reasoning: catalog.reasoning,
    efforts: catalog.efforts,
    depthLabel: stops.length ? tt(`amount.${clampAmount(model.think, stops)}`) : null,
  };

  const onDictationError = useCallback((kind: DictationErrorKind) => {
    if (kind === "pending") return void toast(t("dictation.pending"));
    const key: Record<Exclude<DictationErrorKind, "pending">, string> = {
      permission: "dictation.permissionDenied", silence: "dictation.silence", "no-microphone": "dictation.noMicrophone",
      network: "dictation.network", language: "dictation.language", insecure: "dictation.insecure", failed: "dictation.failed",
    };
    toast.error(t(key[kind]));
  }, [t]);
  const [dictationLang, setDictationLang] = useDictationLang(locale);
  const dictation = useDictation({ textareaRef, value, onChange, lang: dictationLang, onError: onDictationError });
  const { stop: stopDictation } = dictation;
  // Spoken words grow the box exactly as typed ones do.
  useEffect(() => {
    if (dictation.listening) resize();
  }, [dictation.listening, value, resize]);

  // Holding (or right-clicking) the mic opens its language and level; the click a
  // long press ends with must not also start recording.
  const longFired = useRef(false);
  const longPress = useLongPress(() => { longFired.current = true; setMicOpen(true); });
  const micProps = {
    ref: micRef,
    ...longPress,
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setMicOpen(true); },
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: () => {
      if (longFired.current) longFired.current = false;
      else dictation.start();
    },
  };

  const submit = () => {
    stopDictation();
    onSubmit();
  };
  // Choosing "Reply" puts the caret here, ready to write.
  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo]);

  // Desktop only: a physical keyboard costs nothing to focus, while a phone would
  // pop its keyboard on every resume. matchMedia directly, since `isMobile` is
  // false until its effect runs.
  useEffect(() => {
    if (!window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`).matches) textareaRef.current?.focus();
  }, [chatId]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!focusSignal || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusSignal]);

  const uploading = files.some((f) => f.status === "uploading");
  const hasContent = Boolean(value.trim()) || files.some((f) => f.status === "ready");
  const canSend = hasContent && !uploading && !awaitingInput && !sendBlocked;
  const slot = composerSlot({
    hasContent, hasStaged: files.length > 0, isRunning: isLoading,
    isDictating: dictation.listening, dictationSupported: dictation.supported, awaitingInput,
  });

  // Closing the tab drops an upload still on its way: ask first, only while one runs.
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  // Stop is replaced in place (by the mic, or Send): the second click of a double-click
  // on Stop must not land on what took its place. Pointer clicks only (`detail` is 0
  // for Enter/Space), so a keyboard is never held up.
  const stoppedAt = useRef(-Infinity);
  const swallowEcho = (e: React.MouseEvent) => {
    if (e.detail > 0 && e.timeStamp - stoppedAt.current < 600) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // The button in the slot is replaced under a keyboard user's focus; keep focus in the composer.
  const slotHadFocus = useRef(false);
  useLayoutEffect(() => {
    if (slotHadFocus.current && (!document.activeElement || document.activeElement === document.body)) textareaRef.current?.focus();
    slotHadFocus.current = false;
  }, [slot]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Escape takes a dictation back, unless something above already claimed it.
    if (e.key === "Escape" && !e.defaultPrevented && (dictation.listening || dictation.canUndo)) {
      e.preventDefault();
      if (dictation.canUndo) dictation.undo();
      else dictation.stop();
      return;
    }
    if (e.key === "Escape" && !e.defaultPrevented && replyTo) {
      e.preventDefault();
      onClearReply?.();
      return;
    }
    // Up in an empty box edits the person's last message, as in a messenger (the
    // conditions: upEditsLast).
    if (upEditsLast({ key: e.key, isComposing: e.nativeEvent.isComposing, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey }, { value, staged: files.length, caret: e.currentTarget.selectionStart, isRunning: isLoading, isMobile })) {
      const own = document.querySelectorAll("[data-own-msg]");
      const last = own[own.length - 1];
      if (last) {
        e.preventDefault();
        last.dispatchEvent(new Event("capka:edit"));
      }
      return;
    }
    // Enter sends on a physical keyboard only; on a phone it is the newline. Never mid-IME.
    if (e.key === "Enter" && !e.shiftKey && !isMobile && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) submit();
    }
  };

  // The way back from paste-to-file: the chip's text returns to the box.
  const insertPastedAsText = async (af: AttachedFile) => {
    if (!af.file) return;
    const ta = textareaRef.current;
    const next = insertAtCaret(value, await af.file.text(), ta?.selectionStart ?? value.length, ta?.selectionEnd ?? value.length);
    onRemoveFile(af.id);
    onChange(next.value);
    requestAnimationFrame(() => {
      resize();
      ta?.focus();
      ta?.setSelectionRange(next.caret, next.caret);
    });
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const pasted = Array.from(e.clipboardData.files);
    const text = e.clipboardData.getData("text/plain");
    if (pasted.length > 0) {
      e.preventDefault();
      onAddFiles(pasted.map(uniquelyNamedPaste));
    } else if (text.length >= PASTE_AS_FILE_CHARS) {
      e.preventDefault();
      onAddFiles([pastedTextFile(text)]);
    }
  };

  const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };
  const placeholder = dictation.listening
    ? t(dictation.phase === "hearing" ? "dictation.listening" : "dictation.starting")
    : awaitingInput ? t("awaitingInput") : files.length > 0 ? t("placeholderFiles") : idle ?? t(isMobile ? "placeholderShort" : "placeholder");

  return (
    // An empty input box says nothing on paper.
    <div data-print="hide" className="pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {/* The transcript's column exactly (chat-panel), so the card and the bubbles share both edges. */}
      <div className="mx-auto max-w-3xl px-4 md:px-6 lg:max-w-4xl">
        {folders && <FolderChips folders={folders} />}
        {/* `relative` for the activity line, a sibling so the card's clip cannot shave it. */}
        <div className="relative">
          <div className="glass flex flex-col gap-2 rounded-(--radius-composer) p-2">
            <div aria-live="polite" className="contents">
              {replyTo && (
                <div className="flex items-start gap-2 pl-2 text-meta">
                  <Reply className="mt-1 size-4 shrink-0 text-muted-glass" aria-hidden />
                  <p className="min-w-0 flex-1 py-0.5">
                    <span className="sr-only">{t("replyingTo")} </span>
                    <span className="line-clamp-2 text-muted-glass [overflow-wrap:anywhere]">{replyTo.quote}</span>
                  </p>
                  <IconButton label={t("replyCancel")} onClick={() => { onClearReply?.(); textareaRef.current?.focus(); }}>
                    <X />
                  </IconButton>
                </div>
              )}
            </div>
            <AttachmentTray files={files} chatId={chatId} onRemove={onRemoveFile} onRetry={onRetryFile} onInsertText={insertPastedAsText} />
            {blindModalities && blindModalities.length > 0 && (
              <p className="flex items-center gap-2 px-2 text-meta text-muted-glass">
                <Info className="size-4 shrink-0" aria-hidden />
                {t("blindModalities", { modalities: blindModalities.map((m) => tNotice(`modality.${m}`)).join(", ") })}
              </p>
            )}
            {notice && (
              <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-row bg-state-need-surface px-3 py-2 text-meta text-foreground">
                {notice}
              </div>
            )}
            <div className="flex items-end gap-1.5">
              {dictation.listening ? (
                // The wave says the microphone is open, where "+" was.
                <span aria-hidden className="flex size-control shrink-0 items-center justify-center gap-0.5">
                  {["h-2", "h-4", "h-5", "h-3", "h-2"].map((h, i) => (
                    <i key={i} className={`${h} w-1 animate-pulse rounded-full bg-state-err`} style={{ animationDelay: `${i * 150}ms` }} />
                  ))}
                </span>
              ) : (
                <ComposerMenu
                  folders={folders}
                  onUpload={() => fileInputRef.current?.click()}
                  onOpenSecrets={onOpenSecrets}
                  model={menuModel}
                />
              )}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) onAddFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="relative min-w-0 flex-1">
                {/* Its own scroller (max-height + overflow from useAutoGrow), so the
                    browser keeps the caret in view. No focus outline: the caret is
                    the focus, and an autofocused box would otherwise wear a ring. */}
                <textarea
                  ref={textareaRef}
                  value={value}
                  onChange={(e) => { onChange(e.target.value); resize(); }}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  aria-label={placeholder}
                  rows={1}
                  className="block max-h-52 w-full resize-none overflow-y-hidden bg-transparent px-2 py-2.5 text-read/6 text-foreground outline-none scrollbar-thin focus-visible:outline-none disabled:opacity-60"
                />
                {/* One truncating line: a native placeholder wraps on a narrow screen. */}
                {!value && <span aria-hidden className="pointer-events-none absolute inset-x-2 top-2.5 truncate text-read/6 text-muted-glass">{placeholder}</span>}
              </div>
              {contextUsage && <ContextMeter used={contextUsage.used} window={contextUsage.window} />}
              {dictation.canUndo && (
                <IconButton label={t("dictation.undo")} {...keep} onClick={dictation.undo}>
                  <Undo2 />
                </IconButton>
              )}
              {slot === "stop" && dictation.supported && !hasContent && files.length === 0 && !awaitingInput && (
                <Hint label={t("dictation.startHint")}>
                  <IconButton hint={false} label={t("dictation.start")} {...micProps}>
                    <Mic />
                  </IconButton>
                </Hint>
              )}
              <div className="size-control shrink-0" onClickCapture={swallowEcho} onFocus={() => (slotHadFocus.current = true)} onBlur={(e) => { if (e.relatedTarget) slotHadFocus.current = false; }}>
                <div key={slot} className="animate-slot-swap size-full">
                  {slot === "stop" ? (
                    <IconButton variant="solid" label={t("stop")} {...keep} onClick={(e) => { stoppedAt.current = e.timeStamp; onStop(); }}>
                      <Square className="size-3.5 fill-current" />
                    </IconButton>
                  ) : slot === "dictate-stop" ? (
                    <IconButton variant="danger" aria-pressed label={t("dictation.stop")} {...keep} onClick={dictation.stop}>
                      <Square className="size-3.5 fill-current" />
                    </IconButton>
                  ) : slot === "mic" ? (
                    <Hint label={t("dictation.startHint")}>
                      <IconButton variant="solid" hint={false} label={t("dictation.start")} {...micProps}>
                        <Mic />
                      </IconButton>
                    </Hint>
                  ) : (
                    <IconButton
                      variant="solid"
                      label={t("send")}
                      disabled={!canSend}
                      {...keep}
                      onClick={() => submit()}
                    >
                      {uploading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <ArrowUp className="stroke-2" />}
                    </IconButton>
                  )}
                </div>
              </div>
            </div>
          </div>
          {/* One line travelling the card's edge while a turn runs: the Stop button is
              a control, not a signal, and a long turn otherwise reads as frozen. Always
              mounted so it fades out; hidden under reduced motion (globals.css). */}
          <svg aria-hidden data-on={isLoading || undefined} className="composer-activity pointer-events-none absolute inset-[0.5px]" width="100%" height="100%" fill="none">
            <rect x="0" y="0" width="100%" height="100%" pathLength={100} />
          </svg>
        </div>
      </div>
      <MicSettings lang={dictationLang} onLangChange={setDictationLang} open={micOpen} onOpenChange={setMicOpen} anchor={micRef} />
    </div>
  );
}
