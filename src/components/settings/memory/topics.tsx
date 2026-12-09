"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Markdown } from "@/components/chat/markdown";
import { Button, IconButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Group, Section } from "@/components/ui/group";
import { Row } from "@/components/ui/row";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
// TYPE-ONLY from the projection module, which opens a database connection at import; the
// section tuple is a value, so it comes from the import-free module that owns it.
import { TOPIC_SECTIONS, type TopicSection } from "@/lib/vault/memory-sections";
import type { FactSource, FactView, StatementView, TopicView, TrustTag } from "@/lib/vault/memory-page";
import { chatHref, DEFAULT_TOPIC_TITLE, formatDay, formatSource, RULES_IN_PROMPT } from "./format";
import { memoryApi } from "./api";

/**
 * THE ONE MODULE THAT DECIDES WHETHER A STORED STATEMENT IS LEGIBLE.
 *
 * `Statement`, `useReveal` and `TrustBadge` are the only readers of a statement's
 * sensitivity, and `memory-statement.test.ts` holds that to exactly this file: every
 * breach this feature has had was a second reader at a second entrance. Everything that
 * puts a statement on screen therefore lives here or goes through these three.
 */

type Tr = ReturnType<typeof useTranslations>;

export function useReveal(value: StatementView): { shown: boolean; toggle: () => void } {
  const [revealed, setRevealed] = useState(false);
  return { shown: !value.sensitive || revealed, toggle: () => setRevealed((v) => !v) };
}

/**
 * A stored statement. A sensitive one is blurred until the person shows it; `control`
 * off drops the "Show" button (inside a row, which is itself a button, the file's own
 * view carries the reveal), and the blurred words are then named for assistive tech by
 * a reason, never by themselves.
 */
export function Statement({
  value,
  reveal,
  className = "text-body",
  control = true,
  as: Text = "p",
  children,
}: {
  value: StatementView;
  reveal?: { shown: boolean; toggle: () => void };
  className?: string;
  control?: boolean;
  as?: "p" | "span";
  children?: React.ReactNode;
}) {
  const t = useTranslations("settings.memory");
  const own = useReveal(value);
  const { shown, toggle } = reveal ?? own;
  const textId = useId();
  if (!value.sensitive) {
    return (
      <>
        <Text className={className}>{value.text}</Text>
        {children}
      </>
    );
  }
  const words = (
    <Text
      id={textId}
      aria-hidden={!shown}
      className={cn("transition-[filter] motion-reduce:transition-none", !shown && "select-none blur-[5px]", className)}
    >
      {value.text}
    </Text>
  );
  if (!control) {
    return (
      <>
        {words}
        {!shown && <span className="sr-only">{t("sensitiveHidden")}</span>}
        {shown && children}
      </>
    );
  }
  return (
    <>
      {words}
      <Button variant="ghost" size="dense" aria-expanded={shown} aria-controls={textId} onClick={toggle} className="-ml-4 text-muted-foreground">
        {shown ? t("hide") : t("reveal")}
        {!shown && <span className="sr-only"> — {t("sensitiveBlurred")}</span>}
      </Button>
      {shown && children}
    </>
  );
}

const TRUST_KEY = {
  user_direct: "trust.userDirect",
  owner_authored: "trust.ownerAuthored",
  agent_inferred: "trust.agentInferred",
  untrusted_document: "trust.untrustedDoc",
  untrusted_web: "trust.untrustedWeb",
} satisfies Record<TrustTag["kind"], string>;

/** Who said it, then whatever the caller adds (a day, a source), then "sensitive". Takes
 *  the whole statement so no caller computes a sensitivity of its own to pass in. */
export function TrustBadge({ trust, value, extra }: { trust: TrustTag; value: StatementView; extra?: React.ReactNode }) {
  const t = useTranslations("settings.memory");
  return (
    <p className="text-caption text-muted-foreground">
      {trust.kind === "untrusted_document" ? t(TRUST_KEY[trust.kind], { name: trust.name }) : t(TRUST_KEY[trust.kind])}
      {extra && <> · {extra}</>}
      {value.sensitive && <span className="text-state-need"> · {t("trust.sensitive")}</span>}
    </p>
  );
}

/** The conversation a fact came from, as a link while it still exists. */
function SourceLink({ source }: { source: FactSource }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const text = formatSource(source, locale, t);
  const href = chatHref(source);
  if (!href) return <>{text}</>;
  return (
    <Link href={href} className="underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-current">
      {text}
    </Link>
  );
}

/** The default topic's stored title is the agent's English label; say it in the UI's
 *  language. The rest of the statement (its sensitivity) is carried over untouched. */
function withLocalTitle(topic: TopicView, t: Tr): TopicView {
  return topic.title.text === DEFAULT_TOPIC_TITLE ? { ...topic, title: { ...topic.title, text: t("generalTopic") } } : topic;
}

/** Delete one fact or rule, with an undo in the toast. */
function useDeleteClaim(id: string, rule: boolean | undefined, onChanged: () => void) {
  const t = useTranslations("settings.memory");
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    const ok = await memoryApi.deleteClaim(id);
    setBusy(false);
    if (!ok) return toast.error(t("deleteFailed"));
    toast.success(t(rule ? "ruleDeleted" : "factDeleted"), {
      action: {
        label: t("undo"),
        onClick: () => void memoryApi.restoreClaim(id).then((r) => (r || toast.error(t("factRestoreFailed")), onChanged())),
      },
    });
    onChanged();
  };
  return { busy, remove };
}

/** One fact in a list: the words, who said them and where, what they replaced. */
export function FactItem({ fact, onChanged }: { fact: FactView; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const del = useDeleteClaim(fact.id, false, onChanged);
  const [history, setHistory] = useState(false);
  const panelId = useId();
  return (
    <div className="flex items-start gap-2 py-3">
      <div className="min-w-0 flex-1 break-words">
        <Statement value={fact.statement}>
          {fact.previous && (
            <>
              <Button variant="ghost" size="dense" aria-expanded={history} aria-controls={panelId} onClick={() => setHistory((v) => !v)} className="-ml-4 text-muted-foreground">
                <ChevronRight className={cn("transition-transform motion-reduce:transition-none", history && "rotate-90")} />
                {t("showHistory")}
              </Button>
              {history && (
                <div id={panelId} className="mb-1 rounded-inner bg-fill px-3 py-2 text-meta text-muted-foreground">
                  <p className="text-caption">{t("replacedOn", { date: formatDay(fact.previous.at, locale) })}</p>
                  <Statement value={fact.previous.statement} className="text-meta line-through decoration-faint" />
                </div>
              )}
            </>
          )}
        </Statement>
        <TrustBadge trust={fact.trust} value={fact.statement} extra={<SourceLink source={fact.source} />} />
        {fact.stale && <p className="text-caption text-state-need">{t("stale")}</p>}
      </div>
      <IconButton label={t("deleteFact")} size="icon-dense" disabled={del.busy} onClick={del.remove} className="text-muted-foreground hover:text-state-err">
        <Trash2 />
      </IconButton>
    </div>
  );
}

/** Facts on one paper group, with a note when the list is capped. */
export function FactList({ facts, total, onChanged }: { facts: FactView[]; total: number; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  return (
    <>
      <Group>
        {facts.map((f) => (
          <FactItem key={f.id} fact={f} onChanged={onChanged} />
        ))}
      </Group>
      {total > facts.length && <p className="px-4 text-caption text-muted-foreground">{t("showingSome", { shown: facts.length, total })}</p>}
    </>
  );
}

/** Typing a rule: the field and its two buttons, Enter saves, Escape cancels. */
export function RuleEditor({ initial, busy, onSave, onCancel }: { initial: string; busy: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const t = useTranslations("settings.memory");
  const tc = useTranslations("common");
  const [draft, setDraft] = useState(initial);
  const save = () => draft.trim() && onSave(draft.trim());
  return (
    <div className="flex flex-col gap-2 py-3">
      <Textarea
        autoFocus
        rows={2}
        maxLength={500}
        aria-label={t("rulesTitle")}
        placeholder={t("rulePlaceholder")}
        value={draft}
        disabled={busy}
        className="min-h-control"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          save();
        }}
      />
      <div className="flex gap-2">
        <Button size="dense" disabled={busy || !draft.trim()} onClick={save}>{t("save")}</Button>
        <Button variant="fill" size="dense" disabled={busy} onClick={onCancel}>{tc("cancel")}</Button>
      </div>
    </div>
  );
}

/** A rule: its words, who set it and when, and Change. Editing needs the words on
 *  screen, so it waits for the reveal. */
function RuleItem({ rule, onChanged }: { rule: FactView; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const reveal = useReveal(rule.statement);
  const del = useDeleteClaim(rule.id, true, onChanged);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (text: string) => {
    setBusy(true);
    const ok = await memoryApi.editRule(rule.id, rule.revision, text);
    setBusy(false);
    if (ok) setEditing(false);
    else toast.error(t("ruleSaveFailed"));
    onChanged();
  };
  const words = rule.statement;
  if (editing && reveal.shown) return <RuleEditor initial={words.text} busy={busy} onSave={save} onCancel={() => setEditing(false)} />;
  return (
    <div className="flex flex-wrap items-start gap-2 py-3">
      <div className="min-w-0 flex-1 break-words max-sm:basis-full">
        <Statement value={rule.statement} reveal={reveal} />
        <TrustBadge trust={rule.trust} value={rule.statement} extra={formatDay(rule.recordedAt, locale)} />
      </div>
      <Button variant="fill" size="dense" disabled={!reveal.shown} onClick={() => setEditing(true)}>{t("editRule")}</Button>
      <IconButton label={t("deleteFact")} size="icon-dense" disabled={del.busy} onClick={del.remove} className="text-muted-foreground hover:text-state-err">
        <Trash2 />
      </IconButton>
    </div>
  );
}

/** The rules a space keeps — the one thing on the page the person types. Rules past the
 *  manifest's cap are marked where the cap falls; a sensitive rule never reaches the
 *  model, so it does not count toward it. */
export function MemoryRules({ title, rules, projectId, onChanged }: { title: string; rules: FactView[]; projectId?: string; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const add = async (statement: string) => {
    setBusy(true);
    const ok = await memoryApi.addRule(statement, projectId);
    setBusy(false);
    if (!ok) return toast.error(t("ruleSaveFailed"));
    setAdding(false);
    onChanged();
  };
  let served = 0;
  return (
    <Section title={title} description={t("rulesHint")}>
      <Group>
        {rules.map((rule) => {
          const capped = !rule.statement.sensitive && ++served === RULES_IN_PROMPT + 1;
          return (
            <div key={rule.id}>
              {capped && <p className="pt-3 text-caption text-state-need">{t("rulesCapped", { n: RULES_IN_PROMPT })}</p>}
              <RuleItem rule={rule} onChanged={onChanged} />
            </div>
          );
        })}
        {adding ? (
          <RuleEditor initial="" busy={busy} onSave={add} onCancel={() => setAdding(false)} />
        ) : (
          <div className="py-1.5">
            <Row onClick={() => setAdding(true)} className="-mx-3 w-[calc(100%+1.5rem)] text-muted-foreground">
              <Plus />
              {t("addRule")}
            </Row>
          </div>
        )}
      </Group>
    </Section>
  );
}

/** One topic file in a list. The row is a button, so a sensitive title blurs with no
 *  reveal of its own (a button in a button), and its accessible name is then built from
 *  what cannot be a secret: the reason, the section and the day. */
function TopicRow({ topic: raw, onOpen }: { topic: TopicView; onOpen: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const topic = withLocalTitle(raw, t);
  const { shown } = useReveal(topic.title);
  return (
    <Row
      size="tall"
      onClick={onOpen}
      render={<button type="button" aria-label={shown ? undefined : t("sensitiveRow", { reason: t("sensitiveBlurred"), section: t(SECTION_KEY[topic.section]), date: formatDay(topic.updatedAt, locale) })} />}
    >
      <span className="min-w-0 flex-1">
        <Statement value={topic.title} className="block truncate font-semibold" control={false} as="span" />
        {topic.preview.text ? (
          <Statement value={topic.preview} className="block truncate text-meta font-normal text-muted-foreground" control={false} as="span" />
        ) : (
          <span className="block truncate text-meta font-normal text-muted-foreground">{t("previewFactCount", { count: topic.factsTotal })}</span>
        )}
      </span>
      <span className="shrink-0 text-caption font-normal text-muted-foreground max-sm:hidden">{t("updatedOn", { date: formatDay(topic.updatedAt, locale) })}</span>
      <ChevronRight className="text-faint" />
    </Row>
  );
}

const SECTION_KEY = {
  you: "section.you",
  topic: "section.topic",
  area: "section.area",
  person: "section.person",
} satisfies Record<TopicSection, string>;

/** Topic files as one list of rows on paper. */
export function TopicRows({ topics, onOpen }: { topics: TopicView[]; onOpen: (id: string) => void }) {
  if (!topics.length) return null;
  return (
    <Card className="p-1.5">
      {topics.map((topic) => (
        <TopicRow key={topic.id} topic={topic} onOpen={() => onOpen(topic.id)} />
      ))}
    </Card>
  );
}

/** The person's own topics, under their four headings. */
export function MemoryTopicList({ topics, onOpen }: { topics: TopicView[]; onOpen: (id: string) => void }) {
  const t = useTranslations("settings.memory");
  return TOPIC_SECTIONS.map((section) => {
    const rows = topics.filter((x) => x.section === section);
    if (!rows.length) return null;
    return (
      <Section key={section} title={t(SECTION_KEY[section])}>
        <TopicRows topics={rows} onOpen={onOpen} />
      </Section>
    );
  });
}

/**
 * One topic file, opened: the whole sheet column, one way back. The title and the body
 * share ONE reveal — they carry the same revision's flag, so showing one and not the
 * other is not a state anybody asked for.
 *
 * No trust line on the file itself: a topic is a container, stored as the owner's because
 * its title goes into the manifest, so "You wrote" over a file the assistant opened would
 * be a false attribution. Its facts carry their own, which is where the question lives.
 * A file nothing has been written into yet says so instead of showing an empty page.
 */
export function MemoryTopicDetail({ topic: raw, onBack, onChanged }: { topic: TopicView; onBack: () => void; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const topic = withLocalTitle(raw, t);
  const reveal = useReveal(topic.body);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    setBusy(true);
    const ok = await memoryApi.deleteTopic(topic.id);
    setBusy(false);
    if (!ok) return toast.error(t("topicDeleteFailed"));
    toast.success(t("topicDeleted"), {
      action: {
        label: t("undo"),
        onClick: () => void memoryApi.restoreTopic(topic.id).then((r) => (r || toast.error(t("topicRestoreFailed")), onChanged())),
      },
    });
    onBack();
    onChanged();
  };

  return (
    <>
      <Button variant="fill" size="dense" onClick={onBack} className="self-start">
        <ChevronLeft />
        {t("detailBack")}
      </Button>
      <div className="flex items-start gap-3 px-4">
        <div className="min-w-0 flex-1 break-words">
          <Statement value={topic.title} reveal={reveal} className="text-title font-semibold" />
          <p className="text-caption text-muted-foreground">{t("updatedOn", { date: formatDay(topic.updatedAt, locale) })}</p>
        </div>
        <Button variant="fill" size="dense" disabled={busy} onClick={remove}>{t("detailDelete")}</Button>
      </div>
      {topic.body.text ? (
        <Card className="px-5 py-4 text-body">
          {reveal.shown ? (
            <Markdown>{topic.body.text}</Markdown>
          ) : (
            <Button variant="fill" size="dense" onClick={reveal.toggle}>
              {t("reveal")}
              <span className="sr-only"> — {t("sensitiveBlurred")}</span>
            </Button>
          )}
        </Card>
      ) : (
        <p className="px-4 text-meta text-muted-foreground">{t(topic.factsTotal ? "topicNoBody" : "topicEmpty")}</p>
      )}
      {!!topic.factsTotal && (
        <Section title={t("relatedFacts")} description={t("trustExplainer")}>
          <FactList facts={topic.facts} total={topic.factsTotal} onChanged={onChanged} />
        </Section>
      )}
    </>
  );
}
