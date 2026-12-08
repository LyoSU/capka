import { Copy, Check } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { haptic } from "@/lib/haptics";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { copyToClipboard } from "@/lib/clipboard";

/** Every control under a message: one 36px circle (44px on touch), one 16px glyph.
 *  Quiet at rest — no edge, no fill; the wash and full-strength ink arrive on
 *  hover — but the circle is always there to aim at. */
export const ACTION_BTN =
  "grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-micro outline-none pointer-coarse:size-11 hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] active:bg-hover-strong disabled:pointer-events-none disabled:opacity-40";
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
        {copied ? <Check className="size-4 text-state-done" /> : <Copy className="size-4" />}
      </button>
    </Hint>
  );
}
