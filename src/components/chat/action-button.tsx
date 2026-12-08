import { Copy, Check } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { haptic } from "@/lib/haptics";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { copyToClipboard } from "@/lib/clipboard";

/** Every control under a finished answer: one 32px square, one 16px glyph.
 *  The row used to be five hand-written class strings at three different sizes
 *  (px-1.5 py-1 buttons beside p-0.5 chevrons), so the icons sat on no shared
 *  baseline and the hit targets ranged from 20px to 28px. Quiet at rest — no
 *  edge, no fill; the wash and full-strength ink arrive on hover — but the
 *  square is always there to aim at. */
export const ACTION_BTN =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-micro outline-none hover:bg-hover hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.97] active:bg-hover-strong disabled:pointer-events-none disabled:opacity-40";
/** Hover-revealed "copy" action for an assistant reply. Swaps to a check for a
 *  beat on success and fires a light haptic — quiet until the user reaches for it. */
export function CopyButton({ text }: { text: string }) {
  const t = useTranslations("chat.message");
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    // Blocked outright (permissions policy in an embed) — fail quietly rather
    // than claim a copy that didn't happen.
    if (!(await copyToClipboard(text))) return;
    setCopied(true);
    haptic("tap");
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Hint label={copied ? t("copied") : t("copy")}>
      <button
        type="button"
        onClick={onCopy}
        className={ACTION_BTN}
      >
        {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </button>
    </Hint>
  );
}
