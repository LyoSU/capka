"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTimeZone, useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { previewKind } from "@/lib/file-kinds";
import { replyFiles } from "@/lib/chat/artifacts";
import { editKey, type EditStat } from "@/lib/chat/edit-stats";
import { ArtifactCard, FilesCard } from "@/components/chat/artifact-card";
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

/**
 * The files a turn produced, as ONE list whose card and count agree: what the reply
 * names, in its order (drawn as it is written), then everything else the turn created or
 * changed, in the order it was made (`touchedFiles` is newest first). One file is its own
 * card (Components, "Результат"); several are one compact card, four names and then
 * "Ще N файлів" (Dense, "Багато файлів"). A file the workspace no longer has keeps its
 * place as a calm "no longer available" line — a card silently vanishing left "Here are
 * the files:" pointing at nothing. Live, `touchedFiles` is not known yet, so the list only
 * grows when the turn ends.
 */
export function ReplyFiles({ text, chatId, live, touched, stats, updated }: { text: string; chatId: string; live?: boolean; touched?: string[]; stats?: Map<string, EditStat>; updated?: { paths: string; at: string } }) {
  const tw = useTranslations("chat.workspace");
  const ta = useTranslations("chat.artifact");
  const locale = useLocale();
  const timeZone = useTimeZone();
  // A file an earlier reply already showed, changed again: "Updated · 16:39" (this
  // reply's time) where its kind would be, so one file reads as evolving, not as many.
  const again = new Set(updated?.paths.split("\n"));
  const time = updated ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(updated.at)) : "";
  const paths = useMemo(() => replyFiles(text, touched), [text, touched]);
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
          updated={again.has(paths[0]) ? ta("updated", { time }) : undefined}
        />
      ) : (
        <>
          <FilesCard paths={paths} chatId={chatId} viewable={viewable} live={live} updated={again.size ? again : undefined} />
          {/* Tall enough for the button that joins it at the end (a control's height on
              touch), so the row does not grow under the finished reply. The turn's last
              edge: its actions line up on this row, under the reply, not beside the card. */}
          <div data-edge="" className="flex min-h-9 w-fit items-center gap-1 pl-1 text-meta text-muted-foreground pointer-coarse:min-h-control">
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
    </div>
  );
}
