"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { previewKind } from "@/lib/file-kinds";
import { extractWorkspacePaths, splitTouchedByMention } from "@/lib/chat/artifacts";
import { editKey, type EditStat } from "@/lib/chat/edit-stats";
import { useDisclosureAnchor } from "@/components/chat/use-chat-scroll";
import { ArtifactCard, FilesCard } from "@/components/chat/artifact-card";
import { SandboxFileTile } from "./file-thumbs";
import { probeFile, type PreviewFile } from "./file-status";

const nameOf = (p: string) => p.split("/").pop() || p;
const viewableOf = (paths: string[], chatId: string): PreviewFile[] =>
  paths.filter((p) => previewKind(nameOf(p)) !== null).map((p) => ({ path: p, name: nameOf(p), chatId }));

/** `+74 −41` under a written text file's card — the size of the change. */
function EditStatMeta({ stat }: { stat?: EditStat }) {
  if (!stat || (stat.added === 0 && stat.removed === 0)) return null;
  return (
    <span className="font-mono">
      {" · "}
      <span className="text-state-done">+{stat.added}</span>
      {stat.removed > 0 && <span className="text-state-err"> −{stat.removed}</span>}
    </span>
  );
}

/** Tier two: everything the turn changed that its reply never mentioned, behind one
 *  quiet row — it answers "what else did it touch?", a question nobody asks on a good turn. */
function AlsoChanged({ paths, chatId }: { paths: string[]; chatId: string }) {
  const tw = useTranslations("chat.workspace");
  const anchorDisclosure = useDisclosureAnchor();
  const viewable = useMemo(() => viewableOf(paths, chatId), [paths, chatId]);
  return (
    <Collapsible defaultOpen={false} onOpenChange={(_, d) => anchorDisclosure(d)}>
      <CollapsibleTrigger className="group/also mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-chip text-caption text-muted-foreground transition-micro hover:text-foreground pointer-coarse:min-h-control [&[data-panel-open]_.chevron]:rotate-90">
        <ChevronRight className="chevron size-3.5 shrink-0 opacity-40 transition-transform group-hover/also:opacity-100" />
        <span>{tw("alsoChanged", { count: paths.length })}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(min(148px,calc(50%-6px)),1fr))] gap-3">
          {paths.map((p) => (
            <SandboxFileTile key={p} file={{ path: p, name: nameOf(p), chatId }} viewable={viewable} className="w-full" />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The files a turn produced, in the two tiers `lib/chat/artifacts.ts` defines.
 *
 * Tier one is what the reply NAMES: one file is its own card (Components,
 * "Результат"); several are ONE compact card of names with "Ще N файлів" inside it and
 * the count under it (Dense, "Багато файлів"). A file the workspace no longer has keeps
 * its place as a calm "no longer available" line — a card silently vanishing left
 * "Here are the files:" pointing at nothing. Tier two (`touchedFiles` the reply never
 * named) folds behind one quiet row; when the reply names nothing at all it is promoted
 * to tier one, so a "Done!" whose script wrote the .xlsx still shows the file.
 */
export function ReplyFiles({ text, chatId, live, touched, stats }: { text: string; chatId: string; live?: boolean; touched?: string[]; stats?: Map<string, EditStat> }) {
  const tw = useTranslations("chat.workspace");
  const { paths, folded } = useMemo(() => {
    const named = extractWorkspacePaths(text);
    const { mentioned, rest } = splitTouchedByMention(touched ?? [], text);
    const tierOne = [...named, ...mentioned.filter((p) => !named.includes(p))];
    if (tierOne.length === 0) return { paths: rest, folded: [] as string[] };
    return { paths: tierOne, folded: rest };
  }, [text, touched]);
  const viewable = useMemo(() => viewableOf(paths, chatId), [paths, chatId]);
  // Nothing to download once every file is gone (the rows ask the same shared probe).
  const [allGone, setAllGone] = useState(false);
  const several = !live && paths.length > 1;
  useEffect(() => {
    if (!several) return;
    let alive = true;
    void Promise.all(paths.map((p) => probeFile({ path: p, name: nameOf(p), chatId }))).then((v) => alive && setAllGone(v.every((s) => s === "gone")));
    return () => { alive = false; };
  }, [several, paths, chatId]);
  if (paths.length === 0) return null;

  const downloadAll = () => {
    const params = new URLSearchParams({ chatId });
    paths.forEach((p) => params.append("paths", p));
    const a = document.createElement("a");
    a.href = `/api/sandbox/files/download-all?${params}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="mt-1 flex w-full max-w-md flex-col">
      {paths.length === 1 ? (
        // "+74 −41" only for code and text: on a document it is machinery.
        <ArtifactCard
          file={{ path: paths[0], name: nameOf(paths[0]), chatId }}
          viewable={viewable}
          live={live}
          meta={previewKind(paths[0]) === "text" ? <EditStatMeta stat={stats?.get(editKey(paths[0]))} /> : null}
        />
      ) : (
        <>
          <FilesCard paths={paths} chatId={chatId} viewable={viewable} live={live} />
          {/* Tall enough for the button that joins it at the end (a control's height on
              touch), so the row does not grow under the finished reply. */}
          <div className="flex min-h-9 items-center gap-1 pl-1 text-meta text-muted-foreground pointer-coarse:min-h-control">
            <span>{tw("count", { count: paths.length })}</span>
            {!live && !allGone && (
              <Button variant="ghost" size="dense" className="text-muted-foreground" onClick={downloadAll}>
                <Download />
                {tw("downloadAll")}
              </Button>
            )}
          </div>
        </>
      )}
      {folded.length > 0 && <AlsoChanged paths={folded} chatId={chatId} />}
    </div>
  );
}
