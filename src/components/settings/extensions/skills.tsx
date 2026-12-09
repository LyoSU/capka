"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Search, Sparkles, Trash2, Upload, UserRound, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { RowMenu } from "./row-menu";
import { useSkills, type Skill } from "./use-skills";
import type { Mode } from "./use-connectors";

/** Past this many skills the list gets a search field; below it, it is a short list. */
const SEARCH_FROM = 8;

/**
 * Skills: ready instructions the assistant picks up when they fit. Two lists — the
 * person's own and the ones the team added — each on one paper group.
 */
export function SkillsSection({ mode, title, description }: { mode: Mode; title?: string; description?: string }) {
  const t = useTranslations("settings.skills");
  const tc = useTranslations("common");
  const s = useSkills(mode);
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<Skill | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const scope = useRef<"user" | "system">("user");

  const pick = (to: "user" | "system") => {
    scope.current = to;
    file.current?.click();
  };

  const q = query.trim().toLowerCase();
  const shown = s.skills
    .filter((k) => !q || k.name.toLowerCase().includes(q) || (k.description?.toLowerCase().includes(q) ?? false))
    // An orphan heads its list whatever else: it is the one row that needs an action.
    .sort((a, b) => (!!b.orphaned !== !!a.orphaned ? (a.orphaned ? -1 : 1) : a.name.localeCompare(b.name)));
  const lists = [
    { key: "personal", title: t("group.personal"), rows: shown.filter((k) => k.mine) },
    { key: "team", title: t("group.team"), rows: shown.filter((k) => !k.mine) },
  ].filter((l) => l.rows.length);

  const add =
    mode === "admin" ? (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="fill" size="dense" disabled={s.uploading} />}>
          <Upload />
          {t("add")}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => pick("system")}>
            <Users />
            {t("addShared")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => pick("user")}>
            <UserRound />
            {t("addPersonal")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      <Button variant="fill" size="dense" disabled={s.uploading} onClick={() => pick("user")}>
        <Upload />
        {t("addSkill")}
      </Button>
    );

  return (
    <Section title={title} description={description} action={add} footnote={s.skills.length > 0 ? t("summary", { enabled: s.skills.filter((k) => k.enabled).length, total: s.skills.length }) : undefined}>
      <input
        ref={file}
        type="file"
        accept=".zip"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void s.upload(f, scope.current);
        }}
      />
      {s.failed && <SettingsError message={t("loadError")} action={<Button variant="fill" size="dense" onClick={s.reload}>{tc("retry")}</Button>} />}
      {s.loading ? (
        <SettingsSkeleton rows={3} header={false} />
      ) : s.skills.length === 0 ? (
        !s.failed && <EmptyState card icon={Sparkles} title={t("emptyTitle")} hint={t("emptyHint")} />
      ) : (
        <div className="flex flex-col gap-4">
          {s.skills.length > SEARCH_FROM && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} aria-label={t("searchPlaceholder")} className="pl-10" />
            </div>
          )}
          {lists.length === 0 && <p className="px-4 text-meta text-muted-foreground">{t("noMatches", { query })}</p>}
          {lists.map((l) => (
            <Section key={l.key} title={lists.length > 1 ? l.title : undefined}>
              <Group>
                {l.rows.map((k) => (
                  <SettingRow
                    key={k.id}
                    title={k.name}
                    hint={<span className="line-clamp-2">{k.description?.trim() || t("noDescriptionHint")}</span>}
                    warning={k.orphaned ? t("orphanedHint") : undefined}
                    control={
                      <div className="flex items-center gap-1">
                        <Switch checked={k.enabled && !k.orphaned} disabled={k.orphaned} onCheckedChange={(v) => s.toggle(k, v)} aria-label={t("toggleAria", { name: k.name })} />
                        <RowMenu
                          label={t("rowMenu", { name: k.name })}
                          title={k.name}
                          items={[{ key: "del", icon: <Trash2 />, label: t("delete"), variant: "destructive", onSelect: () => setRemoving(k), hidden: !s.canDelete(k) }]}
                        />
                      </div>
                    }
                  />
                ))}
              </Group>
            </Section>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => removing && s.remove(removing)}
        title={t("deleteTitle", { name: removing?.name ?? "" })}
        // An orphan's warning is the opposite of the usual one: nothing will bring it back.
        description={removing?.orphaned ? t("orphanedDeleteWarn", { name: removing.name }) : t("deleteWarn")}
        confirmLabel={t("delete")}
      />
    </Section>
  );
}
