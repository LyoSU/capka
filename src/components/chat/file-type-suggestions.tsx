"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  FileText, Sheet, FileType, Image as ImageIcon,
  ScanText, FormInput, FileType2, ChartBar, Sparkles, ScrollText,
  Languages, AlignLeft, ScanLine, Eraser, Crop, ArrowRight,
  type LucideIcon,
} from "lucide-react";

// Curated, file-centric starting points. Each action fills the composer with a
// scaffold the user finishes (usually by attaching the file), reflecting the
// "drop a file in, get work back" model. Switching type swaps the action set.
// Each action carries its own glyph so the list reads as distinct verbs, not a
// column of the same file icon.
const CATALOG: Record<string, { icon: LucideIcon; actions: { key: string; icon: LucideIcon }[] }> = {
  pdf: { icon: FileText, actions: [
    { key: "extractText", icon: ScanText },
    { key: "fillForm", icon: FormInput },
    { key: "toWord", icon: FileType2 },
  ] },
  spreadsheet: { icon: Sheet, actions: [
    { key: "analyze", icon: ChartBar },
    { key: "chart", icon: Sparkles },
    { key: "clean", icon: Eraser },
  ] },
  document: { icon: FileType, actions: [
    { key: "summarize", icon: ScrollText },
    { key: "translate", icon: Languages },
    { key: "reformat", icon: AlignLeft },
  ] },
  image: { icon: ImageIcon, actions: [
    { key: "ocr", icon: ScanLine },
    { key: "removeBg", icon: Eraser },
    { key: "resize", icon: Crop },
  ] },
};
const TYPES = Object.keys(CATALOG);

export function FileTypeSuggestions({ onPick }: { onPick: (text: string) => void }) {
  const t = useTranslations("chat.panel.getToWork");
  const [type, setType] = useState<string>("pdf");
  const { actions } = CATALOG[type];

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <h2 className="text-sm text-muted-foreground">{t("header")}</h2>
        {TYPES.map((ty) => (
          <button
            key={ty}
            type="button"
            onClick={() => setType(ty)}
            // A standalone chip, not a row in the clipped list below — so this is
            // the one that keeps the project's `active:scale` press.
            aria-pressed={ty === type}
            className={`rounded-full border px-3 py-1.5 text-sm pointer-coarse:min-h-11 transition-micro active:scale-[0.97] ${
              ty === type
                ? "border-transparent bg-foreground text-background"
                : "border-transparent text-muted-foreground hover:bg-hover"
            }`}
          >
            {t(`types.${ty}`)}
          </button>
        ))}
      </div>

      {/* key={type} remounts the list when the type changes, so the rows
          re-run their staggered entrance — switching tabs feels alive.

          No box. These three rows used to sit in a bordered card, which drew a
          frame around the emptiest screen in the app and made three suggestions
          look like a form to fill in. They are hints, not a section: each row
          carries its own hover fill and nothing carries an edge, so the greeting
          above them stays the only thing on the page with any weight. */}
      <div key={type} className="flex flex-col">
        {actions.map(({ key: a, icon: ActionIcon }, i) => (
          <button
            key={a}
            type="button"
            onClick={() => onPick(t(`${type}.${a}.prompt`))}
            style={{ animationDelay: `${i * 55}ms` }}
            // Darkens rather than shrinks, the same press rule as the recent-chats
            // rows: a full-width row is wide enough that a scale reads as the whole
            // list flinching, not as one control being pressed.
            className="group/sg animate-step-in flex min-h-11 w-full items-center gap-3 rounded-[14px] px-3 py-2 text-left text-[15px] leading-5 transition-colors hover:bg-hover active:bg-hover-strong"
          >
            <ActionIcon className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/sg:text-foreground" />
            <span className="flex-1">{t(`${type}.${a}.label`)}</span>
            <ArrowRight className="size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-[transform,opacity] group-hover/sg:translate-x-0 group-hover/sg:opacity-100" />
          </button>
        ))}
      </div>
    </section>
  );
}
