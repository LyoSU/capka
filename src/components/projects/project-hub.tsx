"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Plus, Trash2, FolderKanban, Cpu, Globe, FileText, MessageSquare, RefreshCw, Check, ChevronLeft,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { SettingsSection, SettingsGroup, SettingsRow } from "@/components/settings/shell";
import { EmptyState } from "@/components/shared/empty-state";
import { PreviewProvider } from "@/components/chat/file-preview";
import { ModelPicker } from "@/components/chat/model-picker";
import { WorkspaceBrowser, type FileEntry } from "@/components/chat/workspace-browser";
import { useFolderSync } from "@/components/chat/use-folder-sync";
import { type Project } from "@/components/projects/project-dialog";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { AgentModeSection } from "@/components/settings/agent-mode";
import { ASSISTANT_PROFILE, profilesEqual, type AgentProfile } from "@/lib/agents/profile";
import { projectTarget, targetQuery } from "@/lib/workspace-target";
import { displayModelName } from "@/lib/providers/registry";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { BranchGroups } from "@/components/branches/branch-list";
import { useBranchList, type BranchItem } from "@/hooks/use-branch-list";

export type HubTab = "conversation" | "overview" | "files" | "chats" | "settings";

/** One panel swapped between four tabs, so one id — every tab's `aria-controls`
 *  points here and the panel names itself after whichever tab is selected. */
const HUB_PANEL_ID = "hub-tabpanel";

const noop = async () => {};

export function ProjectHub({
  project: initial,
  isAdmin,
  initialTab,
  orgCeiling,
  defaultModelName,
}: {
  project: Project;
  isAdmin?: boolean;
  initialTab?: HubTab;
  /** The default model's readable name from the synced catalog, resolved
   *  server-side. Null for a custom model no catalog lists — the header then
   *  shows the id as typed, which is all anyone can honestly say about it. */
  defaultModelName?: string | null;
  /** The instance-wide ceiling this project's profile is clamped by. Resolved
   *  server-side so the settings tab can show a capped switch as locked instead of
   *  letting it save a value the run would then ignore. */
  orgCeiling: AgentProfile;
}) {
  const t = useTranslations("projects.hub");
  const tp = useTranslations("projects");
  const tConv = useTranslations("conversation");
  const router = useRouter();
  const [project, setProject] = useState<Project>(initial);
  const [tab, setTabState] = useState<HubTab>(initialTab ?? "overview");
  const tablistRef = useRef<HTMLDivElement>(null);

  /**
   * The URL is the authority on which tab is open; local state only mirrors it so a
   * click responds without waiting for a server round-trip.
   *
   * Reading `initialTab` once into `useState` was not enough. The sidebar's ⋮ →
   * Settings pushes `?tab=settings` for a project that is often the one already on
   * screen: the pathname doesn't change, so the hub is re-rendered with a new
   * `initialTab` but never remounted, and `useState` ignores an initial value on
   * re-render — the menu item did nothing whatsoever. Syncing from the prop is also
   * what makes the tab survive a reload and a shared link.
   */
  useEffect(() => {
    setTabState(initialTab ?? "overview");
  }, [initialTab]);

  const setTab = useCallback(
    (next: HubTab) => {
      setTabState(next);
      // `replace`, not `push`: switching tabs inside one page isn't a place in
      // history you want the Back button to walk through one by one. The bare URL
      // is the project's conversation, which the page renders instead of the hub.
      router.replace(`/projects/${project.id}${next === "conversation" ? "" : `?tab=${next}`}`, { scroll: false });
    },
    [router, project.id],
  );

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [chats, setChats] = useState<BranchItem[] | null>(null);
  // Root workspace entries — fetched ONCE here (for the overview file count) and
  // handed to WorkspaceBrowser as its seed so the Files tab doesn't re-fetch the
  // same listing; WorkspaceBrowser reports back via onLoaded to keep the count fresh.
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const fileCount = entries === null ? null : entries.filter((e) => !e.name.startsWith(".")).length;

  const target = useMemo(() => projectTarget(project.id), [project.id]);
  // Project folders always exist server-side, so ensureChat is a no-op here.
  const folderSync = useFolderSync({ target, ensureChat: noop });

  const loadChats = useCallback(() => {
    fetch(`/api/chats?projectId=${encodeURIComponent(project.id)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: BranchItem[]) => setChats(rows))
      .catch(() => setChats([]));
  }, [project.id]);

  // Re-read whenever the global list moves (as BranchesPanel does): its event stream
  // is what keeps state badges live, and a row's menu reloads only that list.
  const { chats: allBranches } = useBranchList();
  useEffect(() => loadChats(), [loadChats, allBranches]);

  useEffect(() => {
    fetch(`/api/sandbox/files?${targetQuery(target)}`)
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((d: { entries?: FileEntry[] }) => setEntries(d.entries ?? []))
      .catch(() => setEntries([]));
  }, [target]);

  const onEntriesLoaded = useCallback((e: FileEntry[]) => setEntries(e), []);

  const newChatHref = `/chat?projectId=${project.id}`;

  const tabs: { key: HubTab; label: string }[] = [
    { key: "conversation", label: tConv("main") },
    { key: "overview", label: t("tabs.overview") },
    { key: "files", label: t("tabs.files") },
    { key: "chats", label: t("tabs.chats") },
    { key: "settings", label: t("settings") },
  ];

  return (
    <PreviewProvider>
      {/* ONE scroll region, and it spans the full pane rather than sitting inside
          the centred column.
          It used to be the other way round: the header and tabs were pinned and
          only the tab's content scrolled, inside `mx-auto max-w-4xl`. That put the
          scrollbar on the right edge of an 864px column — floating in open space
          ~350px from the content it scrolled, reading as an artefact rather than a
          control — and it sliced text along an invisible line under the tabs,
          because a scrollport edge cuts mid-glyph with nothing to say it meant to.
          The whole page scrolling is also what every other dashboard page does
          (see settings/layout.tsx), so the scrollbar lands at the window edge
          where people already look for it.
          scrollbar-gutter:stable reserves that lane, so content doesn't shift
          sideways the moment a tab becomes tall enough to scroll. */}
      <div className="animate-fade-in h-full overflow-y-auto [scrollbar-gutter:stable]">
        {/* max-w-3xl, one measure for every tab. Overview used to be 896px wide and
            Settings 672px, so switching tabs visibly changed the page's width —
            and a 900px card holding one short chat title is what made the overview
            read as empty. 768px is wide enough for the file browser and still a
            comfortable measure for a column of form rows. */}
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
        {/* Header. The way back to the project list lives here, not only in the
            sidebar: the sidebar's Projects section shows five, so on an instance
            with fewer there used to be no link to the full list at all, and from
            inside a project nothing said where you were. */}
        {/* mb-6: the header used to end 16px above the tab rail, so the project's
            identity and the page's navigation ran together as one dense block. */}
        <div className="mb-6">
          <div className="flex items-center gap-1">
            <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
            <Link
              href="/projects"
              className="-ml-3 inline-flex h-11 items-center gap-1 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
            >
              <ChevronLeft className="size-4" />
              {tp("title")}
            </Link>
          </div>

          <div className="mt-1.5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              {/* text-2xl, not text-xl: at 20px the project's name measured the same
                  as the section headings below it, so the page had no subject — just
                  five things at one level. A settings page can sit at 20px because
                  its title is a category; this one names the object everything else
                  on the page is about. */}
              <h1 className="break-words text-3xl font-semibold tracking-tight md:text-4xl">{project.name}</h1>
              {project.description && (
                <p className="mt-1 text-sm text-muted-foreground text-pretty">{project.description}</p>
              )}
            </div>
            <Button size="pill" className="shrink-0" nativeButton={false} render={<Link href={newChatHref} />}>
              <Plus />
              {t("newChat")}
            </Button>
          </div>

          {/* How this project is set up, as one quiet line under its name — this
              was a bordered "Context" card on the overview, which gave three
              read-only facts the same visual weight as the workspace. It reads as
              identity here.
              Text, not a button. It used to be one big clickable line jumping to
              Settings, with a gear that faded in on hover — so the only hint that
              a line of status was a control appeared once you had already pointed
              at it, and a click meant to select the model's name navigated away
              instead. "Click the status to change it" also isn't a metaphor office
              staff bring with them. The Settings tab is labelled and sits 40px
              below, so the shortcut cost more confusion than it saved clicks. */}
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <FileText className="size-3.5" />
              {project.systemPrompt ? t("hasInstructions") : t("noInstructions")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="size-3.5" />
              <span className="max-w-40 truncate">
                {project.defaultModel
                  ? defaultModelName ?? displayModelName(project.defaultModel)
                  : t("defaultModel")}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Globe className="size-3.5" />
              {project.sandboxNetwork === "bridge" ? t("internetOn") : t("internetOff")}
            </span>
          </p>
        </div>

        {/* Tabs. A `role="tablist"` announces a widget with rules attached, and
            this one kept none of them: no tab pointed at its panel, every tab was
            its own stop in the tab order, and the arrow keys did nothing. A screen
            reader heard "tab, 1 of 4" and had no panel to follow, while a keyboard
            user paid four Tab presses to walk past a control they weren't using —
            worse than plain buttons would have been. */}
        <div
          ref={tablistRef}
          role="tablist"
          aria-label={t("tabsLabel")}
          className="-mx-4 -mt-1 mb-5 flex gap-1 overflow-x-auto px-4 py-1 [scrollbar-width:none]"
          onKeyDown={(e) => {
            const i = tabs.findIndex((x) => x.key === tab);
            const next =
              e.key === "ArrowRight" ? (i + 1) % tabs.length
              : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length
              : e.key === "Home" ? 0
              : e.key === "End" ? tabs.length - 1
              : -1;
            if (next < 0) return;
            // Arrows own horizontal movement inside a tablist, so stop the page
            // from also scrolling sideways under it.
            e.preventDefault();
            setTab(tabs[next].key);
            // Focus has to travel with the selection, or the next arrow press is
            // read from a tab that is no longer the current one.
            tablistRef.current?.querySelector<HTMLButtonElement>(`#hub-tab-${tabs[next].key}`)?.focus();
          }}
        >
          {tabs.map((tb) => (
            <button
              key={tb.key}
              id={`hub-tab-${tb.key}`}
              role="tab"
              aria-selected={tab === tb.key}
              aria-controls={HUB_PANEL_ID}
              // Roving tabindex: the whole strip is ONE stop in the tab order and
              // the arrows move within it — that's the contract role="tab" implies.
              tabIndex={tab === tb.key ? 0 : -1}
              onClick={() => setTab(tb.key)}
              className={cn(
                "h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-[15px] font-medium outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                tab === tb.key
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-hover hover:text-foreground",
              )}
            >
              {tb.label}
            </button>
          ))}
        </div>

        {/* Plain content, no overflow of its own — the page above is the one and
            only scroller. This box used to be `overflow-y-auto`, which also turned
            the computed `overflow-x` into `auto` (per the CSS overflow spec,
            `visible` on one axis can't survive a non-visible other axis) and so
            clipped sideways at exactly the card edges — and `--elev-panel` draws a
            card's visible border as an OUTSET 1px ring, so every card lost its left
            and right border. With no clipping box here, there is nothing to bleed
            out of. */}
        <div id={HUB_PANEL_ID} role="tabpanel" aria-labelledby={`hub-tab-${tab}`}>
          {tab === "overview" && (
            <OverviewTab
              project={project}
              chats={chats}
              fileCount={fileCount}
              folderCount={folderSync.folders.length}
              syncing={folderSync.phase === "syncing"}
              onOpenFiles={() => setTab("files")}
              onAllChats={() => setTab("chats")}
            />
          )}

          {tab === "files" && (
            /* The file browser scrolls internally, so it needs a height of its own.
               It was `calc(100dvh - 14rem)`, where 14rem stood for "header + tabs" —
               but the dashboard stacks up to three banners (provider status, update,
               org change) above all this, and each one pushed the browser that much
               further past the bottom of the window, cut off exactly when there was
               something to tell the user. A plain fraction of the viewport subtracts
               no chrome it has to keep guessing at, and the page scrolls to reveal
               the rest. min-h keeps it usable on a short laptop window. */
            <div className="h-[60dvh] min-h-80 overflow-hidden rounded-3xl bg-card shadow-hairline">
              <WorkspaceBrowser
                target={target}
                folderSync={folderSync}
                initialEntries={entries ?? undefined}
                onLoaded={onEntriesLoaded}
              />
            </div>
          )}

          {tab === "chats" && (
            chats === null ? (
              <Skeleton className="h-16 rounded-3xl" aria-hidden />
            ) : chats.length === 0 ? (
              <EmptyState icon={MessageSquare} title={t("noChats")} className="rounded-3xl bg-card shadow-hairline" />
            ) : (
              <div className="space-y-6 pb-6"><BranchGroups chats={chats} showProject={false} /></div>
            )
          )}

          {tab === "settings" && (
            <SettingsTab
              project={project}
              isAdmin={isAdmin}
              orgCeiling={orgCeiling}
              // refresh() re-runs the server component so the header picks up the
              // new model's catalog name. Without it, saving a different model left
              // the old name in the identity line until a full reload — the local
              // row updates, but the resolved name is a server prop.
              onSaved={(p) => { setProject(p); router.refresh(); }}
              onDelete={() => setDeleteOpen(true)}
            />
          )}
        </div>
        </div>
      </div>

      <DeleteProjectDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        project={{ id: project.id, name: project.name }}
        onDeleted={() => router.push("/projects")}
      />
    </PreviewProvider>
  );
}

function OverviewTab({
  project, chats, fileCount, folderCount, syncing, onOpenFiles, onAllChats,
}: {
  project: Project;
  chats: BranchItem[] | null;
  fileCount: number | null;
  folderCount: number;
  syncing: boolean;
  onOpenFiles: () => void;
  onAllChats: () => void;
}) {
  const t = useTranslations("projects.hub");
  const empty = chats !== null && chats.length === 0;

  return (
    <div className="space-y-8 pb-6">
      {empty && (
        <EmptyState
          icon={FolderKanban}
          title={t("empty")}
          hint={t("emptyExplainer")}
          className="rounded-3xl bg-card shadow-hairline"
        >
          <Button size="pill" nativeButton={false} render={<Link href={`/chat?projectId=${project.id}`} />}>
            <Plus />
            {t("newChat")}
          </Button>
        </EmptyState>
      )}

      {!empty && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">{t("recentChats")}</h2>
            <button onClick={onAllChats} className="-mr-3 h-11 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
              {t("allChats")}
            </button>
          </div>
          {chats === null ? <Skeleton className="h-16 rounded-3xl" aria-hidden /> : <BranchGroups chats={chats} showProject={false} doneLimit={3} />}
        </section>
      )}

      {/* Same shape as the chats block above: a heading with one quiet action on
          the right, then a card. This was the only block on the overview with no
          heading at all — a card floating between two titled sections, which is
          what made the page read as assembled rather than laid out. Its "Open
          files" was also the page's only outline Button, competing with the one
          primary action in the header; as a text action beside the heading it
          matches "All chats" and the row it opens. */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium">{t("workspace")}</h2>
          <button onClick={onOpenFiles} className="-mr-3 h-11 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            {t("openFiles")}
          </button>
        </div>
        <div className="flex items-center gap-2 rounded-3xl bg-card px-4 py-2.5 text-sm shadow-hairline">
          <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">{fileCount === null ? "…" : t("fileCount", { n: fileCount })}</span>
          {folderCount > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              {syncing
                ? <RefreshCw className="size-3 animate-spin" />
                : <Check className="size-3 text-state-done" />}
              {t("folderCount", { n: folderCount })}
            </span>
          )}
        </div>
      </section>

      {/* Memory gets its own heading. It was nested inside the "Context" card,
          under a label, which made the one editable thing on the overview look
          like a footnote to three read-only facts.
          Hidden until the project has been used at all: "what the assistant
          remembered" is an odd thing to hand someone as a blank box on a project
          that has never run once, and it competed with the one action a fresh
          project actually wants — start the first chat. Files stay available above
          it, because dropping documents in before the first chat is a real way to
          begin. */}
      {/* An h2 like its two neighbours, not SettingsSection's h3: as an h3 the
          markup said memory was a SUBSECTION of the recent chats above it, which
          is what a screen reader read out. */}
      {!empty && (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-sm font-medium">{t("memoryLabel")}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">{t("memoryHint")}</p>
          </div>
          <MemoryEditor projectId={project.id} />
        </section>
      )}
    </div>
  );
}

/** The Settings tab — the project's create-time basics plus the advanced knobs
 *  (instructions, model, internet). Lives on the hub page rather than in a modal
 *  so the model picker's dropdown has room to open (a dialog's centering
 *  transform + overflow clipping used to cut it off). */
function SettingsTab({
  project, isAdmin, orgCeiling, onSaved, onDelete,
}: {
  project: Project;
  isAdmin?: boolean;
  orgCeiling: AgentProfile;
  onSaved: (p: Project) => void;
  onDelete: () => void;
}) {
  const t = useTranslations("projects");
  const th = useTranslations("projects.hub");
  const tc = useTranslations("common");
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const [systemPrompt, setSystemPrompt] = useState(project.systemPrompt ?? "");
  const [defaultModel, setDefaultModel] = useState(project.defaultModel ?? "");
  const [internetAccess, setInternetAccess] = useState(project.sandboxNetwork === "bridge");
  const savedProfile = project.agentProfile ?? ASSISTANT_PROFILE;
  const [profile, setProfile] = useState<AgentProfile>(savedProfile);

  const dirty =
    name !== project.name ||
    description !== (project.description ?? "") ||
    systemPrompt !== (project.systemPrompt ?? "") ||
    defaultModel !== (project.defaultModel ?? "") ||
    internetAccess !== (project.sandboxNetwork === "bridge") ||
    !profilesEqual(profile, savedProfile);

  async function save() {
    if (!name.trim()) {
      toast.error(t("nameRequired"));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // Trimmed here, because the server trims too (api/projects/[id]) and
        // `dirty` compares local state against the row it sends back. Posting
        // "text\n" stored "text", so the comparison stayed unequal and the
        // "unsaved changes" bar reappeared under its own success toast — saving
        // again changed nothing, and only Discard could clear it.
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          systemPrompt: systemPrompt.trim(),
          defaultModel: defaultModel.trim(),
          sandboxNetwork: internetAccess ? "bridge" : "none",
          agentProfile: profile,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || t("updateError"));
        return;
      }
      const saved: Project = await res.json();
      toast.success(t("updated"));
      // Rename shows in the sidebar's Projects section — nudge it to refresh.
      window.dispatchEvent(new Event("projects:changed"));
      // Re-seed from the row the server actually stored, not from what was typed:
      // it has been trimmed and empty strings became null, so anything else leaves
      // `dirty` true against the value now on disk.
      seed(saved);
      onSaved(saved);
    } catch {
      toast.error(t("updateError"));
    } finally {
      setSaving(false);
    }
  }

  /** Point every field at one project row — used both to discard edits and to
   *  adopt the saved row after a successful write. */
  function seed(from: Project) {
    setName(from.name);
    setDescription(from.description ?? "");
    setSystemPrompt(from.systemPrompt ?? "");
    setDefaultModel(from.defaultModel ?? "");
    setInternetAccess(from.sandboxNetwork === "bridge");
    setProfile(from.agentProfile ?? ASSISTANT_PROFILE);
  }

  function reset() {
    seed(project);
  }

  return (
    /* No max-width of its own: the hub gives every tab one column, so Settings
       no longer narrows the page to 672px while Overview stayed at 896px. */
    <div className="space-y-8 pb-4">
      <SettingsSection title={th("basics")}>
        <SettingsGroup>
          <SettingsRow title={t("form.name")} labelFor="project-name">
            <Input
              id="project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("form.namePlaceholder")}
              // Mirrors lib/projects/schema.ts: over the bound, the API answers
              // with a raw English Zod sentence, which is not something to show
              // someone who pasted a long document by accident.
              maxLength={200}
            />
          </SettingsRow>
          <SettingsRow title={t("form.description")} labelFor="project-description">
            <Textarea
              id="project-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("form.descriptionPlaceholder")}
              maxLength={2000}
              className="max-h-40 min-h-16"
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      {/* Not monospaced any more. It's prose a colleague writes about how the
          assistant should behave, and a 12px mono box told them it was code. */}
      <SettingsSection title={t("form.systemPrompt")} footnote={t("form.systemPromptHint")}>
        <Textarea
          id="project-system-prompt"
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          placeholder={t("form.systemPromptPlaceholder")}
          maxLength={20000}
          className="max-h-[50dvh] min-h-32 text-sm leading-relaxed"
        />
      </SettingsSection>

      <SettingsSection title={th("howItWorks")}>
        <SettingsGroup>
          <SettingsRow title={t("form.defaultModel")} hint={t("form.defaultModelHint")}>
            <ModelPicker
              variant="field"
              isAdmin={isAdmin}
              value={defaultModel}
              onChange={setDefaultModel}
              placeholder={t("form.useGlobalDefault")}
              clearable
            />
          </SettingsRow>
          <SettingsRow
            title={t("form.internet")}
            hint={t("form.internetHint")}
            disabled={!profile.capabilities.sandbox}
            onLabelClick={() => setInternetAccess((v) => !v)}
            control={
              <Switch
                checked={internetAccess}
                onCheckedChange={setInternetAccess}
                disabled={!profile.capabilities.sandbox}
              />
            }
          />
        </SettingsGroup>

        <AgentModeSection
          profile={profile}
          onChange={setProfile}
          isAdmin={isAdmin}
          hasInstructions={!!systemPrompt.trim()}
          ceiling={orgCeiling}
        />
      </SettingsSection>

      {/* Not admin-gated. `DELETE /api/projects/[id]` is `requireRole("admin",
          "user")` scoped to the owner, and /projects already gives every owner a
          trash button on the row — so gating it here only meant a regular user
          could delete their project from the list but not from the project's own
          settings, which is the first place anyone looks. The confirmation dialog,
          not a hidden button, is what protects this. */}
      <SettingsSection title={th("dangerTitle")} description={th("dangerHint")}>
        <Button variant="destructive" size="pill" onClick={onDelete}>
          <Trash2 />
          {th("delete")}
        </Button>
      </SettingsSection>

      {/* Sticky, because the form is taller than the pane: the Save button used to
          sit below the fold, so the way to keep an edit was to scroll for it. It
          appears only once there's something to save, and Discard is next to it —
          the honest pair, since leaving the tab does not warn. */}
      {dirty && (
        /* It slides in rather than appearing: this bar arrives on the first
           keystroke, and a bar that materialises under your hands reads as the
           page glitching. 150ms is under the reduced-motion global kill switch in
           globals.css, so it simply appears for anyone who asked for that. */
        <div className="sticky bottom-0 animate-in fade-in-0 slide-in-from-bottom-2 duration-150">
          <div aria-hidden className="edge-fade-b" />
          <div className="glass relative mx-auto mb-3 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-full py-2 pl-5 pr-2">
            {/* role="status" on the sentence, NOT the bar: a live region containing
                Save and Discard would re-announce the buttons on every change. */}
            <span role="status" className="mr-auto text-sm text-muted-foreground">{th("unsaved")}</span>
            {/* "Discard", not "Cancel": next to Save, "Cancel" reads as cancelling
                the save rather than throwing the edits away. */}
            <Button variant="ghost" size="pill" onClick={reset} disabled={saving}>{tc("discard")}</Button>
            <Button size="pill" onClick={save} disabled={saving}>
              {saving ? tc("saving") : tc("save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What the assistant remembers about this project, inline and read-only. Memory is
 *  a set of facts with provenance now, not a document — see the settings page for
 *  why there is nothing here to save. The notice is shared with that page rather
 *  than duplicated, so the two surfaces cannot drift apart. */
function MemoryEditor({ projectId }: { projectId: string }) {
  const t = useTranslations("projects.hub");
  const tm = useTranslations("settings.memory");
  const [content, setContent] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/memory-docs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { projects?: { id: string; content: string }[] } | null) => {
        setContent(d?.projects?.find((p) => p.id === projectId)?.content ?? "");
      })
      .catch(() => setContent(""));
  }, [projectId]);

  return (
    <div>
      {content === null ? (
        <Skeleton className="h-20" aria-hidden />
      ) : (
        <>
          <Textarea
            value={content}
            readOnly
            disabled
            placeholder={t("memoryPlaceholder")}
            className="max-h-64 min-h-20 text-sm"
          />
          <p className="mt-2 text-xs text-muted-foreground">{tm("memoryMovedNotice")}</p>
        </>
      )}
    </div>
  );
}
