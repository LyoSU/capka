"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button, IconButton } from "@/components/ui/button";
import { ProviderGlyph, BRAND_ICON_SLUGS } from "@/components/chat/provider-icons";

/** A brand glyph for a connection, picked from a grid. The first cell ("default") clears
 *  the override back to the provider's own glyph. */
export function IconPicker({ value, fallback, onChange }: { value: string | null; onChange: (slug: string | null) => void; fallback: string }) {
  const t = useTranslations("settings.connections");
  const [open, setOpen] = useState(false);
  const options: (string | null)[] = [null, ...BRAND_ICON_SLUGS];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<IconButton label={t("changeIcon")} variant="fill" hint={false} />}>
        <ProviderGlyph slug={value ?? fallback} size={18} />
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="grid w-auto max-w-[calc(100vw-2rem)] grid-cols-6 gap-1">
        {options.map((slug) => (
          <Button
            key={slug ?? "_default"}
            variant={(value ?? null) === slug ? "solid" : "ghost"}
            size="icon"
            aria-pressed={(value ?? null) === slug}
            aria-label={slug ?? fallback}
            onClick={() => {
              onChange(slug);
              setOpen(false);
            }}
          >
            <ProviderGlyph slug={slug ?? fallback} size={18} />
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
