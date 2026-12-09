"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { FloatingPanel } from "@/components/chat/composer/floating-panel";
import { dictationLanguages, speechLangLabels } from "@/components/chat/use-dictation";

/**
 * The microphone's second face, opened by holding (or right-clicking) the mic:
 * which language dictation listens for, and whether the microphone hears anything
 * right now.
 *
 * The language matters because the speech engine transcribes in exactly one
 * language per session and cannot tell which one it heard. The live level answers
 * "I pressed it and nothing happened" in a second. Deliberately not a device
 * picker: `SpeechRecognition` always uses the system default input, so a list
 * would change the meter and not the dictation.
 */
export function MicSettings({
  lang, onLangChange, open, onOpenChange, anchor,
}: {
  lang: string;
  onLangChange: (tag: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("chat.input.dictation");
  const locale = useLocale();
  const languages = useMemo(
    () => speechLangLabels(dictationLanguages(locale, typeof navigator === "undefined" ? [] : navigator.languages, lang), locale),
    [locale, lang],
  );
  const [level, setLevel] = useState(0);
  const [device, setDevice] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "listening" | "denied" | "none">("idle");
  const stopRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!open) return stopRef.current();
    let cancelled = false;
    (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        const name = e instanceof Error ? e.name : "";
        if (!cancelled) setState(name === "NotFoundError" || name === "OverconstrainedError" ? "none" : "denied");
        return;
      }
      if (cancelled) return stream.getTracks().forEach((tr) => tr.stop());
      setState("listening");
      // The default input's human name, readable once capture is permitted.
      setDevice(stream.getAudioTracks()[0]?.label || null);
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let raf = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        // RMS around the 128 midpoint, scaled so speech fills about half the bar.
        let sum = 0;
        for (const b of data) sum += ((b - 128) / 128) ** 2;
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      stopRef.current = () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((tr) => tr.stop());
        void ctx.close();
        stopRef.current = () => {};
        setLevel(0);
        setState("idle");
      };
    })();
    return () => {
      cancelled = true;
      stopRef.current();
    };
  }, [open]);

  return (
    <FloatingPanel open={open} onOpenChange={onOpenChange} anchor={anchor} title={t("microphone")} align="end" className="gap-3 p-4">
      <div className="flex flex-col gap-1.5">
        <Label>{t("languageLabel")}</Label>
        <Select value={lang} onValueChange={(v) => onLangChange(v as string)} items={languages}>
          <SelectTrigger className="w-full" aria-label={t("languageLabel")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {languages.map((it) => (
              <SelectItem key={it.value} value={it.value}>{it.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div
        role="meter"
        aria-label={t("level")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        className="h-1.5 overflow-hidden rounded-full bg-fill"
      >
        <div className="h-full rounded-full bg-state-done transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%` }} />
      </div>
      <div>
        <p className="text-ui text-foreground">
          {state === "denied" ? t("permissionDenied") : state === "none" ? t("noMicrophone") : device ?? t("microphoneDefault")}
        </p>
        <p className="mt-1 text-meta text-muted-foreground">{t("microphoneHint")}</p>
      </div>
    </FloatingPanel>
  );
}
