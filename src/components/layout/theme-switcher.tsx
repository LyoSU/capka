"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { useTheme } from "@/components/providers";
import { Monitor, Sun, Moon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Hint } from "@/components/ui/tooltip";

const subscribeNever = () => () => {};

export function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  const t = useTranslations("theme");
  // The stored theme lives in localStorage, which the server cannot read: show the
  // server's "system" until hydrated, then the real choice.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);

  return (
    <ToggleGroup
      value={[hydrated ? theme : "system"]}
      onValueChange={(values) => {
        if (values.length > 0) setTheme(values[0] as "light" | "dark" | "system");
      }}
      variant="outline"
      size="page"
    >
      {/* `Hint` renders each item in place (no wrapper node), so the group's
          first/last rounding and roving focus still see three direct children. */}
      <Hint label={t("system")}>
        <ToggleGroupItem value="system">
          <Monitor />
        </ToggleGroupItem>
      </Hint>
      <Hint label={t("light")}>
        <ToggleGroupItem value="light">
          <Sun />
        </ToggleGroupItem>
      </Hint>
      <Hint label={t("dark")}>
        <ToggleGroupItem value="dark">
          <Moon />
        </ToggleGroupItem>
      </Hint>
    </ToggleGroup>
  );
}
