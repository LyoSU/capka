"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Copy, RefreshCw, Trash2 } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { NumberField } from "@/components/ui/number-field";
import { TimeField } from "@/components/ui/time-field";
import { Choice } from "@/components/ui/choice";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { useIsMobile } from "@/hooks/use-mobile";
import { copyToClipboard } from "@/lib/clipboard";
import { toForm, toTriggerArgs, type Freq, type ScheduleForm } from "./schedule-form";
import type { Automation } from "./use-automations";

const FREQS: Freq[] = ["daily", "weekly", "monthly", "once", "webhook"];
// Monday first: cron counts from Sunday, but nobody's week does.
const WEEK = ["1", "2", "3", "4", "5", "6", "0"];
const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "Europe/Kyiv (GMT+3)": the offset tells two same-looking zones apart, read today so
 *  daylight saving shows the offset that applies now. */
function zoneLabel(tz: string): string {
  try {
    const offset = new Intl.DateTimeFormat("en", { timeZone: tz, timeZoneName: "shortOffset" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName")?.value;
    return offset ? `${tz} (${offset})` : tz;
  } catch {
    return tz;
  }
}

/**
 * One automation, new or existing, drilled into inside the settings sheet (a dialog
 * over the sheet would be a modal on a modal). Creating and editing ask the same
 * things; a new one starts as "daily at 09:00" in the browser's zone.
 */
export function AutomationEditor({
  automation,
  telegramLinked,
  onDelete,
  onDone,
}: {
  automation: Automation | null;
  telegramLinked: boolean;
  /** An existing automation's delete, confirmed by the caller. */
  onDelete?: () => void;
  /** Back to the list; `saved` reloads it. */
  onDone: (saved: boolean) => void;
}) {
  const t = useTranslations("settings.automations");
  const [title, setTitle] = useState(automation?.title ?? "");
  const [prompt, setPrompt] = useState(automation?.prompt ?? "");
  const [enabled, setEnabled] = useState(automation?.enabled ?? true);
  const [schedule, setSchedule] = useState<ScheduleForm>(() =>
    toForm(automation?.trigger ?? { kind: "schedule", cron: "0 9 * * *", timezone: "" }, browserTz()),
  );
  const [scheduleTouched, setScheduleTouched] = useState(false);
  const [threadMode, setThreadMode] = useState<"fresh" | "single">(automation?.threadMode === "single" ? "single" : "fresh");
  const [notifyMode, setNotifyMode] = useState<"always" | "when_needed">(automation?.notifyMode === "when_needed" ? "when_needed" : "always");
  const [deliverTelegram, setDeliverTelegram] = useState(automation?.deliverTelegram !== false);
  const [maxRuns, setMaxRuns] = useState<number | null>(automation?.maxRunsPerDay ?? null);
  const [runWhen, setRunWhen] = useState(automation?.runWhen ?? "");
  const [webhookUrl, setWebhookUrl] = useState(automation?.webhookUrl ?? null);
  const [busy, setBusy] = useState(false);
  const mobile = useIsMobile();
  // ~400 Intl lookups once per editor. A stored zone Intl no longer lists (an alias
  // like Europe/Kiev) stays at the top so the select never shows a blank value.
  const [zones] = useState<Record<string, string>>(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    if (!all.includes(schedule.timezone)) all.unshift(schedule.timezone);
    return Object.fromEntries(all.map((z) => [z, zoneLabel(z)]));
  });

  const patch = (p: Partial<ScheduleForm>) => {
    setScheduleTouched(true);
    setSchedule((s) => ({ ...s, ...p }));
  };
  const [date, time] = [schedule.at.slice(0, 10), schedule.at.slice(11, 16) || "09:00"];

  const canSave =
    title.trim() !== "" &&
    prompt.trim() !== "" &&
    (schedule.freq !== "once" || /^\d{4}-\d{2}-\d{2}$/.test(date)) &&
    (schedule.freq !== "weekly" || schedule.weekdays.length > 0);

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch(automation ? `/api/automations/${automation.id}` : "/api/automations", {
        method: automation ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          prompt: prompt.trim(),
          thread_mode: threadMode,
          notify_mode: notifyMode,
          deliver_telegram: deliverTelegram,
          // Only when the switch moved: `enabled: true` also recomputes the run horizon.
          ...(automation && enabled !== automation.enabled ? { enabled } : {}),
          // On an edit, blank REMOVES the condition / limit (null); on create it is left out.
          ...(runWhen.trim() ? { run_when: runWhen.trim() } : automation ? { run_when: null } : {}),
          ...(maxRuns ? { max_runs_per_day: maxRuns } : automation ? { max_runs_per_day: null } : {}),
          // An untouched custom schedule (made in chat) stays out of the body, so this
          // simple form never flattens an expression it does not understand.
          ...(!automation || (scheduleTouched && schedule.freq !== "custom") ? toTriggerArgs(schedule) : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        toast.error(body?.error || t("saveFailed"));
        return;
      }
      toast.success(automation ? t("saved") : t("created"));
      onDone(true);
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  // Rotating retires the old address at once, so the new one lands right here.
  const rotate = async () => {
    if (!automation) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/automations/${automation.id}/rotate-token`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.webhookUrl) throw new Error(body?.error);
      setWebhookUrl(body.webhookUrl);
      toast.success(t("webhook.rotated"));
    } catch (e) {
      toast.error((e as Error).message || t("webhook.rotateFailed"));
    } finally {
      setBusy(false);
    }
  };

  const freqItems = Object.fromEntries(FREQS.map((f) => [f, t(`freq.${f}`)]));
  const dayItems = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [String(i + 1), String(i + 1)]));
  // On a phone a wide control goes under its title, never squeezing it into a column.
  const zoneSelect = (
    <Select value={schedule.timezone} onValueChange={(v) => v && patch({ timezone: v as string })} items={zones}>
      <SelectTrigger aria-label={t("timezoneLabel")} className="max-sm:w-full sm:max-w-56">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(zones).map(([k, label]) => (
          <SelectItem key={k} value={k}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const maxRunsField = (
    <NumberField
      aria-label={t("maxRunsLabel")}
      placeholder={t("maxRunsPlaceholder")}
      value={maxRuns}
      onValueChange={(v) => setMaxRuns(v && v >= 1 ? Math.min(Math.round(v), 1000) : null)}
      min={0}
      max={1000}
      className="w-52"
    />
  );
  const timed = schedule.freq === "daily" || schedule.freq === "weekly" || schedule.freq === "monthly";

  return (
    <>
      <h3 className="truncate px-4 text-title font-semibold">{automation ? automation.title : t("createTitle")}</h3>

      <Group>
        <SettingRow title={t("nameLabel")} labelFor="automation-title">
          <Input id="automation-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
        </SettingRow>
        <SettingRow title={t("promptLabel")} labelFor="automation-prompt" hint={t("promptHint")}>
          <Textarea id="automation-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} />
        </SettingRow>
        {automation && (
          <SettingRow
            title={t("enabledLabel")}
            onLabelClick={() => setEnabled(!enabled)}
            control={<Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t("enabledLabel")} />}
          />
        )}
      </Group>

      <Section title={t("scheduleLabel")}>
        <Group>
          <SettingRow
            title={t("freqLabel")}
            hint={schedule.freq === "custom" && !scheduleTouched ? t("customScheduleHint") : undefined}
            control={
              <Select value={schedule.freq === "custom" ? null : schedule.freq} onValueChange={(v) => v && patch({ freq: v as Freq })} items={freqItems}>
                <SelectTrigger aria-label={t("freqLabel")} className="min-w-40">
                  <SelectValue placeholder={t("freqPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {FREQS.map((f) => (
                    <SelectItem key={f} value={f}>{freqItems[f]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          {schedule.freq === "weekly" && (
            <SettingRow title={t("weekdayLabel")}>
              <ToggleGroup
                multiple
                value={schedule.weekdays}
                onValueChange={(v) => patch({ weekdays: (v as string[]).slice().sort() })}
                aria-label={t("weekdayLabel")}
                className="flex-wrap"
              >
                {WEEK.map((d) => (
                  <ToggleGroupItem key={d} value={d} aria-label={t(`weekday.w${d}`)} className="min-w-11">
                    {t(`weekdayShort.w${d}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </SettingRow>
          )}
          {schedule.freq === "monthly" && (
            <SettingRow
              title={t("dayOfMonthLabel")}
              control={
                <Select value={schedule.dayOfMonth} onValueChange={(v) => v && patch({ dayOfMonth: v as string })} items={dayItems}>
                  <SelectTrigger aria-label={t("dayOfMonthLabel")} className="min-w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.keys(dayItems).map((k) => (
                      <SelectItem key={k} value={k}>{k}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
          )}
          {schedule.freq === "once" && (
            <SettingRow
              title={t("dateLabel")}
              labelFor="automation-date"
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Input id="automation-date" type="date" value={date} onChange={(e) => patch({ at: `${e.target.value}T${time}` })} className="w-auto" />
                  <TimeField value={time} onChange={(v) => patch({ at: `${date}T${v}` })} aria-label={t("timeLabel")} />
                </div>
              }
            />
          )}
          {timed && (
            <SettingRow title={t("timeLabel")} control={<TimeField value={schedule.time} onChange={(v) => patch({ time: v })} aria-label={t("timeLabel")} />} />
          )}
          {schedule.freq === "webhook" && (
            <SettingRow title={t("freq.webhook")} hint={webhookUrl ? t("webhook.secretWarning") : t("webhook.pendingSave")}>
              {webhookUrl && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <Input readOnly value={webhookUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono" aria-label={t("freq.webhook")} />
                    <IconButton
                      label={t("webhook.copy")}
                      variant="fill"
                      onClick={async () => {
                        if (await copyToClipboard(webhookUrl)) toast.success(t("webhook.copied"));
                      }}
                    >
                      <Copy />
                    </IconButton>
                  </div>
                  <Button variant="fill" size="dense" className="self-start" onClick={rotate} disabled={busy}>
                    <RefreshCw />
                    {t("webhook.rotate")}
                  </Button>
                </div>
              )}
            </SettingRow>
          )}
          <SettingRow
            title={t("timezoneLabel")}
            hint={schedule.freq === "webhook" ? t("webhook.tzNote", { tz: schedule.timezone }) : undefined}
            control={mobile ? undefined : zoneSelect}
          >
            {mobile && zoneSelect}
          </SettingRow>
          <SettingRow title={t("runWhen.label")} labelFor="automation-run-when" hint={t("runWhen.hint")}>
            <Textarea
              id="automation-run-when"
              value={runWhen}
              onChange={(e) => setRunWhen(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder={t("runWhen.placeholder")}
            />
          </SettingRow>
        </Group>
      </Section>

      <Section title={t("resultsTitle")}>
        <Group>
          <SettingRow title={t("threadModeLabel")}>
            <Choice
              label={t("threadModeLabel")}
              value={threadMode}
              onChange={setThreadMode}
              options={[
                { key: "fresh", label: t("threadMode.fresh"), hint: t("threadMode.freshHint") },
                { key: "single", label: t("threadMode.single"), hint: t("threadMode.singleHint") },
              ]}
            />
          </SettingRow>
          <SettingRow title={t("notifyModeLabel")}>
            <Choice
              label={t("notifyModeLabel")}
              value={notifyMode}
              onChange={setNotifyMode}
              options={[
                { key: "always", label: t("notifyMode.always"), hint: t("notifyMode.alwaysHint") },
                { key: "when_needed", label: t("notifyMode.whenNeeded"), hint: t("notifyMode.whenNeededHint") },
              ]}
            />
          </SettingRow>
          {/* Without a Telegram link this switch would change nothing, so it is not shown. */}
          {telegramLinked && (
            <SettingRow
              title={t("deliverTelegramLabel")}
              hint={t("deliverTelegramHint")}
              onLabelClick={() => setDeliverTelegram(!deliverTelegram)}
              control={<Switch checked={deliverTelegram} onCheckedChange={setDeliverTelegram} aria-label={t("deliverTelegramLabel")} />}
            />
          )}
          <SettingRow title={t("maxRunsLabel")} hint={maxRuns ? t("maxRunsHint") : undefined} control={mobile ? undefined : maxRunsField}>
            {mobile && maxRunsField}
          </SettingRow>
        </Group>
      </Section>

      {/* The sheet's own scroll carries the form; the actions stay in reach under it,
          the rows passing under a short fade rather than a cut edge. */}
      <div className="sticky -bottom-2 z-10 -mx-1 flex flex-wrap gap-2 bg-background px-1 pt-3 pb-5 before:pointer-events-none before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-linear-to-b before:from-transparent before:to-background">
        {/* On a phone only the icon, so the three actions keep one line. */}
        {onDelete &&
          (mobile ? (
            <IconButton label={t("delete")} className="text-state-err" onClick={onDelete} disabled={busy}>
              <Trash2 />
            </IconButton>
          ) : (
            <Button variant="ghost" className="text-state-err" onClick={onDelete} disabled={busy}>
              <Trash2 />
              {t("delete")}
            </Button>
          ))}
        <Button variant="fill" className="ml-auto" onClick={() => onDone(false)} disabled={busy}>{t("cancel")}</Button>
        <Button onClick={save} disabled={busy || !canSave}>{automation ? t("save") : t("create")}</Button>
      </div>
    </>
  );
}
