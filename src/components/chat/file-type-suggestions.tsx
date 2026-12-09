"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  ScanText, FormInput, FileType2, ChartBar, Sparkles, ScrollText,
  Languages, AlignLeft, ScanLine, Eraser, Crop, ChevronRight,
  type LucideIcon,
} from "lucide-react";
import { Segmented } from "@/components/ui/segmented";
import { Row } from "@/components/ui/row";

// File-centric starting points: each fills the composer with a scaffold the
// person finishes, usually by attaching the file.
const CATALOG: Record<string, { key: string; icon: LucideIcon }[]> = {
  pdf: [{ key: "extractText", icon: ScanText }, { key: "fillForm", icon: FormInput }, { key: "toWord", icon: FileType2 }],
  spreadsheet: [{ key: "analyze", icon: ChartBar }, { key: "chart", icon: Sparkles }, { key: "clean", icon: Eraser }],
  document: [{ key: "summarize", icon: ScrollText }, { key: "translate", icon: Languages }, { key: "reformat", icon: AlignLeft }],
  image: [{ key: "ocr", icon: ScanLine }, { key: "removeBg", icon: Eraser }, { key: "resize", icon: Crop }],
};
type Kind = keyof typeof CATALOG;

/** A file kind to pick, then three plain rows of what to do with it. No box:
 *  hints, not a form, so the greeting stays the only weight on the page. */
export function FileTypeSuggestions({ onPick }: { onPick: (text: string) => void }) {
  const t = useTranslations("chat.panel.getToWork");
  const [kind, setKind] = useState<Kind>("pdf");
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-3 text-meta text-muted-foreground">{t("header")}</h2>
      <Segmented
        label={t("header")}
        as="radiogroup"
        value={kind}
        onChange={setKind}
        options={Object.keys(CATALOG).map((k) => ({ key: k, label: t(`types.${k}`) }))}
        className="self-start"
      />
      <div key={kind} className="flex flex-col">
        {CATALOG[kind].map(({ key, icon: Icon }, i) => (
          <Row key={key} onClick={() => onPick(t(`${kind}.${key}.prompt`))} style={{ animationDelay: `${i * 55}ms` }} className="animate-step-in font-normal">
            <Icon className="text-muted-foreground" />
            <span className="flex-1">{t(`${kind}.${key}.label`)}</span>
            <ChevronRight className="size-4 text-faint" />
          </Row>
        ))}
      </div>
    </section>
  );
}
