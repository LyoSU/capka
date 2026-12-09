"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Group, SettingRow } from "@/components/ui/group";
import { Skeleton } from "@/components/ui/skeleton";
import { ModelPicker } from "@/components/chat/model-picker";
import { AgentModeSection } from "@/components/settings/agent-mode";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { ASSISTANT_PROFILE, parseAgentProfile, type AgentProfile } from "@/lib/agents/profile";
import { cn } from "@/lib/utils";
import { DeleteProjectDialog } from "./delete-project-dialog";
import { projectsChanged, type Project } from "./use-projects";

/** Open a project's settings over whatever is on screen (the channel header menu,
 *  the palette). The host below is mounted once, in the dashboard layout. */
export const openProjectSettings = (id: string) =>
  window.dispatchEvent(new CustomEvent("project:settings", { detail: id }));
/** Open the new-project dialog. */
export const openNewProject = () => window.dispatchEvent(new Event("project:new"));

type Form = { name: string; description: string; systemPrompt: string; defaultModel: string; internet: boolean; profile: AgentProfile };

/** One labelled field: 14px label over a 44px field, the Settings sheet's shape. */
function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="px-1">{label}</Label>
      {children}
      {hint && <p className="px-1 text-caption text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations("projects");
  const tc = useTranslations("common");
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  async function create(data: FormData) {
    const name = String(data.get("name") ?? "").trim();
    // Held Enter fires submit repeatedly; `disabled` does not cover that path.
    if (saving) return;
    if (!name) return void toast.error(t("nameRequired"));
    setSaving(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, systemPrompt: String(data.get("instructions") ?? "").trim() }),
      });
      if (!res.ok) return void toast.error((await res.json().catch(() => ({}))).error || t("createError"));
      const saved: Project = await res.json();
      projectsChanged();
      onOpenChange(false);
      // A project is a channel: it opens straight into its conversation.
      router.push(`/projects/${saved.id}`);
    } catch {
      toast.error(t("createError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent inMain>
        <DialogHeader>
          <DialogTitle>{t("new")}</DialogTitle>
          <DialogDescription>{t("createDesc")}</DialogDescription>
        </DialogHeader>
        <form id="new-project" action={create} className="flex flex-col gap-4">
          {/* maxLength mirrors lib/projects/schema.ts, so an over-long paste stops
              here instead of coming back as a raw validation sentence. */}
          <Field id="new-project-name" label={t("form.name")}>
            <Input id="new-project-name" name="name" required autoFocus maxLength={200} placeholder={t("form.namePlaceholder")} />
          </Field>
          <Field id="new-project-instructions" label={t("form.systemPrompt")} hint={t("form.systemPromptHint")}>
            <Textarea id="new-project-instructions" name="instructions" maxLength={20000} className="max-h-60" placeholder={t("form.systemPromptPlaceholder")} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="fill" onClick={() => onOpenChange(false)} disabled={saving}>{tc("cancel")}</Button>
          <Button type="submit" form="new-project" disabled={saving}>{saving ? tc("saving") : tc("create")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const formOf = (p: Project & { agentProfile?: unknown }): Form => ({
  name: p.name,
  description: p.description ?? "",
  systemPrompt: p.systemPrompt ?? "",
  defaultModel: p.defaultModel ?? "",
  internet: p.sandboxNetwork === "bridge",
  profile: p.agentProfile ? parseAgentProfile(p.agentProfile) : ASSISTANT_PROFILE,
});

function ProjectSettingsDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useTranslations("projects");
  const th = useTranslations("projects.hub");
  const tc = useTranslations("common");
  const isAdmin = useIsAdmin();
  const router = useRouter();
  const [form, setForm] = useState<Form | null>(null);
  const [ceiling, setCeiling] = useState<AgentProfile | undefined>();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    fetch(`/api/projects/${projectId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((p) => setForm(formOf(p)))
      .catch(() => { toast.error(t("updateError")); onClose(); });
    // The instance-wide ceiling, so a capped switch shows locked instead of saving
    // a value the run would then ignore.
    fetch("/api/me/agent-profile")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.ceiling && setCeiling(parseAgentProfile(d.ceiling)))
      .catch(() => {});
  }, [projectId, t, onClose]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => f && { ...f, [k]: v });

  async function save() {
    if (!form || saving) return;
    if (!form.name.trim()) return void toast.error(t("nameRequired"));
    setSaving(true);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          description: form.description.trim(),
          systemPrompt: form.systemPrompt.trim(),
          defaultModel: form.defaultModel.trim(),
          sandboxNetwork: form.internet ? "bridge" : "none",
          agentProfile: form.profile,
        }),
      });
      if (!res.ok) return void toast.error((await res.json().catch(() => ({}))).error || t("updateError"));
      toast.success(t("updated"));
      projectsChanged();
      // The page title and the channel header are server-rendered.
      router.refresh();
      onClose();
    } catch {
      toast.error(t("updateError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Dialog open={!deleting} onOpenChange={(o) => !o && onClose()}>
        <DialogContent size="wide" inMain>
          <DialogHeader>
            <DialogTitle>{t("settingsTitle")}</DialogTitle>
          </DialogHeader>
          {!form ? (
            <div aria-hidden className="grid gap-x-8 gap-y-3 md:grid-cols-2">
              <Skeleton className="h-control rounded-row" />
              <Skeleton className="h-15 rounded-card" />
              <Skeleton className="h-32 rounded-row" />
            </div>
          ) : (
            <form
              id="project-settings"
              onSubmit={(e) => { e.preventDefault(); void save(); }}
              // What the project is and may reach on the left, what the assistant is told
              // on the right — two columns of about one height; one column on a phone.
              className="-mx-7 grid min-h-0 items-start gap-x-8 gap-y-5 overflow-y-auto px-7 py-1 md:grid-cols-2"
            >
              <div className="flex flex-col gap-5">
                <Field id="project-name" label={t("form.name")}>
                  <Input id="project-name" value={form.name} maxLength={200} onChange={(e) => set("name", e.target.value)} />
                </Field>
                <Field id="project-description" label={t("form.description")}>
                  <Input id="project-description" value={form.description} maxLength={2000} placeholder={t("form.descriptionPlaceholder")} onChange={(e) => set("description", e.target.value)} />
                </Field>
                <Group>
                  <SettingRow
                    title={t("form.internet")}
                    hint={t("form.internetHint")}
                    disabled={!form.profile.capabilities.sandbox}
                    onLabelClick={() => set("internet", !form.internet)}
                    control={<Switch aria-label={t("form.internet")} checked={form.internet} disabled={!form.profile.capabilities.sandbox} onCheckedChange={(v) => set("internet", v)} />}
                  />
                </Group>
              </div>
              <div className="flex flex-col gap-5">
                <Field id="project-instructions" label={t("form.systemPrompt")} hint={t("form.systemPromptHint")}>
                  <Textarea id="project-instructions" value={form.systemPrompt} maxLength={20000} className="min-h-32 max-h-72" placeholder={t("form.systemPromptPlaceholder")} onChange={(e) => set("systemPrompt", e.target.value)} />
                </Field>
                {/* Which model runs here and how the assistant is composed are plumbing:
                    admins only, folded away so the form reads as plain language. */}
                {isAdmin && (
                  <div className="flex flex-col gap-3">
                    <Button variant="ghost" className="self-start" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
                      {t("form.advanced")}
                      <ChevronDown className={cn("transition-transform", advanced && "rotate-180")} />
                    </Button>
                    {advanced && (
                      <>
                        <p className="px-1 text-caption text-muted-foreground">{t("form.advancedHint")}</p>
                        <Group>
                          <SettingRow title={t("form.defaultModel")} hint={t("form.defaultModelHint")}>
                            <ModelPicker variant="field" value={form.defaultModel} onChange={(v) => set("defaultModel", v)} placeholder={t("form.useGlobalDefault")} clearable />
                          </SettingRow>
                        </Group>
                        <AgentModeSection profile={form.profile} onChange={(p) => set("profile", p)} isAdmin hasInstructions={!!form.systemPrompt.trim()} ceiling={ceiling} />
                      </>
                    )}
                  </div>
                )}
                <Button variant="ghost" className="self-start text-state-err" onClick={() => setDeleting(true)}>
                  <Trash2 />
                  {th("delete")}
                </Button>
              </div>
            </form>
          )}
          <DialogFooter>
            <Button variant="fill" onClick={onClose} disabled={saving}>{tc("cancel")}</Button>
            <Button type="submit" form="project-settings" disabled={!form || saving}>{saving ? tc("saving") : tc("save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {form && (
        <DeleteProjectDialog
          open={deleting}
          onOpenChange={(o) => !o && setDeleting(false)}
          project={{ id: projectId, name: form.name }}
          onDeleted={() => { onClose(); router.push("/"); }}
        />
      )}
    </>
  );
}

/** Reads the old `?tab=settings` deep link on a project's page, so links into the
 *  retired hub's Settings tab still land on these settings. */
function SettingsLink({ onOpen }: { onOpen: (id: string) => void }) {
  const pathname = usePathname();
  const tab = useSearchParams().get("tab");
  const id = /^\/projects\/([^/]+)$/.exec(pathname)?.[1];
  useEffect(() => {
    if (id && tab === "settings") onOpen(id);
  }, [id, tab, onOpen]);
  return null;
}

/** The one place project dialogs live, mounted in the dashboard layout so they open
 *  over the live conversation from anywhere. */
export function ProjectDialogs() {
  const router = useRouter();
  const pathname = usePathname();
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const onSettings = (e: Event) => setSettingsId((e as CustomEvent<string>).detail);
    const onNew = () => setCreating(true);
    window.addEventListener("project:settings", onSettings);
    window.addEventListener("project:new", onNew);
    return () => {
      window.removeEventListener("project:settings", onSettings);
      window.removeEventListener("project:new", onNew);
    };
  }, []);

  const close = useCallback(() => {
    setSettingsId(null);
    // Drop the deep link, or a reload would open the dialog again.
    if (window.location.search.includes("tab=settings")) router.replace(pathname, { scroll: false });
  }, [router, pathname]);

  return (
    <>
      <Suspense>
        <SettingsLink onOpen={setSettingsId} />
      </Suspense>
      <NewProjectDialog open={creating} onOpenChange={setCreating} />
      {settingsId && <ProjectSettingsDialog key={settingsId} projectId={settingsId} onClose={close} />}
    </>
  );
}
