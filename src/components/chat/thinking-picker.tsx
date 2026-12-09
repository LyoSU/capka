"use client";

import { useTranslations } from "next-intl";
import { Choice } from "@/components/ui/choice";
import { availableAmounts, clampAmount, type ThinkAmount } from "@/lib/models/thinking";
import { haptic } from "@/lib/haptics";

/** The depths this model honestly offers: none when it has no reasoning knob (or
 *  is known not to reason), and a single stop is not a choice either. An unknown
 *  model (`reasoning: null`) keeps the safe defaults — every stop is negotiated
 *  server-side. */
export function thinkingStops(provider?: string, reasoning?: boolean | null, efforts?: string[] | null): ThinkAmount[] {
  const stops = provider && reasoning !== false ? availableAmounts(provider, efforts) : [];
  return stops.length < 2 ? [] : stops;
}

/**
 * How hard the model thinks, in plain words — the full-width choice rows of the
 * design, each with the line that says what it costs. Renders nothing when the
 * model offers no real choice. `inline` is accepted for old callers; there is
 * only one presentation now, placed by its host (the composer's "+" menu).
 */
export function ThinkingPicker({
  value, onChange, provider, reasoning, efforts, disabled,
}: {
  value: ThinkAmount;
  onChange: (value: ThinkAmount) => void;
  provider?: string;
  reasoning?: boolean | null;
  efforts?: string[] | null;
  disabled?: boolean;
  inline?: boolean;
}) {
  const t = useTranslations("chat.thinking");
  const stops = thinkingStops(provider, reasoning, efforts);
  if (!stops.length) return null;
  return (
    <Choice
      label={t("label")}
      value={clampAmount(value, stops)}
      disabled={disabled}
      onChange={(next) => {
        haptic("tap");
        onChange(next);
      }}
      options={stops.map((s) => ({ key: s, label: t(`amount.${s}`), hint: t(`hint.${s}`) }))}
    />
  );
}
