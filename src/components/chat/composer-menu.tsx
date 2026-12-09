"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, FileUp, FolderInput, FolderPlus, KeyRound, Loader2, Plus, Sparkles, Brain, Cpu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Row, RowText } from "@/components/ui/row";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import { FloatingPanel } from "@/components/chat/composer/floating-panel";
import { ModelList } from "@/components/chat/composer/model-list";
import { type ModelsState } from "@/components/chat/composer/models";
import { ThinkingPicker } from "@/components/chat/thinking-picker";
import { targetQuery } from "@/lib/workspace-target";
import { FOLDER_MAX_FILES, FOLDER_MAX_TOTAL_MB } from "@/lib/folder-bridge/filter";
import { formatSize } from "@/lib/constants";
import { useIsAdmin } from "@/hooks/use-is-admin";
import type { ModelInfo } from "@/app/api/models/route";
import type { ThinkAmount } from "@/lib/models/thinking";

type FolderSync = ReturnType<typeof useFolderSync>;

/** What the menu can say and do about the model; absent where the chat has none. */
export type MenuModel = {
  /** Model choice is provider plumbing: an admin's row only. */
  isAdmin: boolean;
  state: ModelsState;
  currentRef: string;
  currentName: string;
  missing: boolean;
  onSelect: (m: ModelInfo) => void;
  /** Depth, offered to everyone whose model has a real choice (`stops` non-empty). */
  think: ThinkAmount;
  onThinkChange: (v: ThinkAmount) => void;
  provider?: string;
  reasoning?: boolean | null;
  efforts?: string[] | null;
  depthLabel: string | null;
};

type View = "main" | "capabilities" | "model" | "depth";

/**
 * The composer's "+": everything a person can give Capka, in one place — a file,
 * a folder from their computer, a password for this conversation, where the
 * conversation lives — and, for an admin, which model answers. Answer depth joins
 * when the model offers a real choice. Sub-lists open in place behind a back row,
 * so one surface holds it all on a phone and on a desktop.
 */
export function ComposerMenu({
  folders, onUpload, onOpenSecrets, onMoveToProject, projectName, model,
}: {
  folders?: FolderSync;
  onUpload: () => void;
  /** Absent for a chat that cannot hold credentials. */
  onOpenSecrets?: () => void;
  /** Absent for a chat that is not saved yet. */
  onMoveToProject?: () => void;
  projectName?: string | null;
  model?: MenuModel;
}) {
  const t = useTranslations("chat.input");
  const isAdmin = useIsAdmin();
  const tf = useTranslations("chat.folders");
  const tc = useTranslations("chat.menu");
  const tm = useTranslations("chat.model");
  const tt = useTranslations("chat.thinking");
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("main");
  const [busy, setBusy] = useState(false);
  const close = () => setOpen(false);
  const go = (fn: () => void) => () => { close(); fn(); };

  const tooLarge = (count: number, bytes: number) =>
    toast.error(tf("tooLarge", { count, size: formatSize(bytes), maxFiles: FOLDER_MAX_FILES, maxMb: FOLDER_MAX_TOTAL_MB }));

  // Live sync where the browser can (Chrome/Edge); a one-shot import elsewhere.
  const addFolder = async () => {
    if (!folders) return;
    setBusy(true);
    try {
      if (folders.supported) {
        const r = await folders.connect();
        // An attached folder shows its own state on its chip; only one that never
        // made it needs a word here.
        if (!r.ok && r.tooLarge) tooLarge(r.tooLarge.count, r.tooLarge.bytes);
        else if (!r.ok && !r.attached) toast.error(tf("attachFailed"));
        else if (r.ok) close();
      } else {
        const r = await folders.importFallback();
        if (r && r.count > 0) {
          const zip = `/api/sandbox/files/download-all?${targetQuery(folders.target)}&paths=${encodeURIComponent(r.name)}`;
          toast(tf("imported", { n: r.count, name: r.name }), { action: { label: tf("downloadZip"), onClick: () => Object.assign(document.createElement("a"), { href: zip }).click() } });
          close();
        } else if (r) toast(tf("nothingImported"));
      }
    } catch (e) {
      const m = e as Error & { count?: number; bytes?: number };
      if (m?.name === "FolderTooLargeError") tooLarge(m.count ?? 0, m.bytes ?? 0);
      else toast.error(tf("attachFailed"));
    } finally {
      setBusy(false);
    }
  };

  const back = (title: string) => (
    <Row onClick={() => setView("main")} className="text-muted-foreground">
      <ChevronLeft />
      {title}
    </Row>
  );

  const body =
    view === "capabilities" ? (
      <>
        {back(t("menu.capabilities"))}
        {/* The library and plugins are the admin's; a person's own connectors are theirs. */}
        {(isAdmin ? [["/admin/connections", "skills"], ["/settings/connectors", "connectors"], ["/admin/connections?tab=plugins", "plugins"]] : [["/settings/connectors", "connectors"]]).map(([href, key]) => (
          <Row key={key} render={<Link href={href} onClick={close} />}>
            <span className="flex-1">{t(`menu.${key}`)}</span>
            <ChevronRight className="size-4 text-faint" />
          </Row>
        ))}
      </>
    ) : view === "model" && model ? (
      <>
        {back(tm("selectModel"))}
        <ModelList
          state={model.state}
          currentRef={model.currentRef}
          missing={model.missing}
          onSelect={(m) => { model.onSelect(m); close(); }}
          className="max-h-96 pt-1.5 pointer-coarse:max-h-none"
        />
      </>
    ) : view === "depth" && model ? (
      <>
        {back(tt("label"))}
        <div className="p-1.5">
          <ThinkingPicker
            value={model.think}
            onChange={(v) => { model.onThinkChange(v); close(); }}
            provider={model.provider}
            reasoning={model.reasoning}
            efforts={model.efforts}
          />
        </div>
      </>
    ) : (
      <>
        <Row onClick={go(onUpload)}>
          <FileUp />
          {t("menu.files")}
        </Row>
        {folders?.canAttach && (
          <Row onClick={addFolder} disabled={busy}>
            {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <FolderPlus />}
            {t("menu.folder")}
          </Row>
        )}
        {onOpenSecrets && (
          <Row onClick={go(onOpenSecrets)}>
            <KeyRound />
            {t("menu.key")}
          </Row>
        )}
        {onMoveToProject && (
          <Row size={projectName ? "tall" : "default"} onClick={go(onMoveToProject)}>
            <FolderInput />
            <RowText title={tc("moveToProject")} sub={projectName} />
          </Row>
        )}
        {model?.isAdmin && (
          <Row size="tall" onClick={() => setView("model")}>
            <Cpu />
            <RowText title={t("menu.model")} sub={model.currentName || tm("placeholder")} />
            <ChevronRight className="size-4 text-faint" />
          </Row>
        )}
        {model?.depthLabel && (
          <Row size="tall" onClick={() => setView("depth")}>
            <Brain />
            <RowText title={tt("label")} sub={model.depthLabel} />
            <ChevronRight className="size-4 text-faint" />
          </Row>
        )}
        <Row onClick={() => setView("capabilities")}>
          <Sparkles />
          <span className="flex-1">{t("menu.capabilities")}</span>
          <ChevronRight className="size-4 text-faint" />
        </Row>
      </>
    );

  return (
    <FloatingPanel
      open={open}
      onOpenChange={(o) => { setOpen(o); if (!o) setView("main"); }}
      title={t("add")}
      titleHidden
      className={view === "model" ? "w-96" : undefined}
      trigger={
        <Button variant="fill" size="icon" aria-label={t("add")}>
          <Plus />
        </Button>
      }
    >
      {body}
    </FloatingPanel>
  );
}

