"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button, IconButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Group, SettingRow } from "@/components/ui/group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModelPicker, clearClientModelsCache } from "@/components/chat/model-picker";
import { ProviderGlyph } from "@/components/chat/provider-icons";
import { IconPicker } from "@/components/settings/icon-picker";
import type { ProviderConfig } from "@/components/settings/use-providers";
import { PROVIDER_OPTIONS, PROVIDER_META, type ProviderName } from "@/lib/providers/registry";

function Field({ id, label, hint, children }: { id?: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-caption text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * Add a connection, or change one (`editing`). The connection is tested before it is
 * saved, so a wrong key never lands in the list. Editing keeps the provider fixed, and
 * a blank key keeps the stored one; the save goes to the same id, so chats and models
 * that point at it keep working.
 */
export function ProviderDialog({
  open,
  onOpenChange,
  isAdmin,
  editing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAdmin: boolean;
  editing?: ProviderConfig | null;
  onSaved: () => void;
}) {
  const t = useTranslations("settings.connections");
  const tc = useTranslations("common");
  const [saving, setSaving] = useState(false);
  const [provider, setProvider] = useState<ProviderName>((editing?.provider as ProviderName) ?? "litellm");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? "");
  const [model, setModel] = useState(editing?.defaultModel ?? "");
  const [label, setLabel] = useState(editing?.label ?? "");
  const [iconSlug, setIconSlug] = useState<string | null>(editing?.iconSlug ?? null);
  const [shared, setShared] = useState(editing?.shared ?? true);
  const [showKey, setShowKey] = useState(false);
  // OpenAI/Azure: Chat Completions instead of the default Responses API.
  const [chatApi, setChatApi] = useState(editing?.apiStyle === "chat");
  // Anthropic: a user-scoped key (sk-ant-usr-…) has to name its workspace.
  const [workspaceId, setWorkspaceId] = useState(editing?.workspaceId ?? "");

  const meta = PROVIDER_META[provider];
  // The workspace header goes to Anthropic's own host only.
  const showWorkspace = provider === "anthropic" && !baseUrl.trim();
  const workspace = showWorkspace ? workspaceId.trim() || undefined : undefined;
  const wireStyle = provider === "openai" || provider === "azure";

  function pick(next: ProviderName) {
    setProvider(next);
    setApiKey("");
    setModel("");
    setLabel("");
    setIconSlug(null);
    setChatApi(false);
    setWorkspaceId("");
    setBaseUrl(PROVIDER_META[next].defaultBaseUrl ?? "");
  }

  async function save() {
    const keepKey = !!editing && !apiKey;
    if (meta.requiresKey && !apiKey && !(keepKey && editing?.hasKey)) return void toast.error(t("keyRequired"));
    if (meta.requiresBaseUrl && !baseUrl) return void toast.error(t("baseUrlRequired"));
    if (!model) return void toast.error(t("pickModelError"));
    // A required base URL falls back to the provider default; an optional one (a
    // compatible gateway) is sent only when typed.
    const url = meta.requiresBaseUrl ? baseUrl || meta.defaultBaseUrl : meta.optionalBaseUrl ? baseUrl.trim() || undefined : undefined;
    const apiStyle = wireStyle && chatApi ? "chat" : undefined;
    setSaving(true);
    try {
      const test = await fetch("/api/settings/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          apiKey: meta.requiresKey ? apiKey || undefined : undefined,
          configId: keepKey ? editing?.id : undefined,
          modelId: model,
          baseUrl: url,
          apiStyle,
          workspaceId: workspace,
        }),
      }).then((r) => r.json());
      if (!test.success) {
        toast.error(t(editing ? "editConnectionFailed" : "connectionFailed", { error: test.error }));
        return;
      }
      const res = await fetch("/api/settings/providers", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editing
            ? {
                id: editing.id,
                apiKey: apiKey || undefined,
                baseUrl: url ?? "",
                defaultModel: model,
                label,
                iconSlug,
                shared: isAdmin ? shared : undefined,
                apiStyle: wireStyle ? apiStyle ?? null : undefined,
                // "" clears a stored id (after switching to a custom endpoint).
                workspaceId: provider === "anthropic" ? workspace ?? "" : undefined,
              }
            : {
                provider,
                apiKey: meta.requiresKey ? apiKey : undefined,
                baseUrl: url,
                defaultModel: model,
                label: meta.requiresBaseUrl ? label : undefined,
                iconSlug: meta.requiresBaseUrl ? iconSlug : undefined,
                shared: isAdmin ? shared : undefined,
                apiStyle,
                workspaceId: workspace,
              },
        ),
      });
      if (!res.ok) return void toast.error(t("saveError"));
      clearClientModelsCache();
      toast.success(t(editing ? "editSaved" : "saved"));
      onOpenChange(false);
      onSaved();
    } catch {
      toast.error(t("saveError"));
    } finally {
      setSaving(false);
    }
  }

  // The picker lists the stored connection's models until a field that changes them is edited.
  const pickerSource =
    editing && !apiKey && baseUrl === (editing.baseUrl ?? "") && workspaceId === (editing.workspaceId ?? "")
      ? { configId: editing.id }
      : { provider, apiKey, baseUrl, workspaceId: workspace };
  const needsKeyFirst = !editing && ((meta.requiresKey && !apiKey) || (meta.requiresBaseUrl && !baseUrl));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? t("editProvider") : t("addProvider")}</DialogTitle>
          <DialogDescription>{t("dialogDesc")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <Field label={t("providerField")} hint={tc(`providerBlurb.${provider}`)}>
            <Select
              value={provider}
              onValueChange={(v) => pick(v as ProviderName)}
              disabled={!!editing}
              items={Object.fromEntries(PROVIDER_OPTIONS.map((p) => [p.value, p.label]))}
            >
              <SelectTrigger className="w-full" aria-label={t("providerField")}>
                <ProviderGlyph slug={meta.iconSlug} size={18} className="text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDER_OPTIONS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    <ProviderGlyph slug={p.iconSlug} size={18} className="text-muted-foreground" />
                    {p.recommended ? t("recommendedOption", { name: p.label }) : p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {meta.requiresKey && (
            <Field id="provider-key" label={t("apiKey")}>
              <div className="relative">
                <Input
                  id="provider-key"
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={editing?.hasKey ? `•••• ${editing.keyHint ?? ""}`.trim() : "sk-…"}
                  autoComplete="off"
                  className="pr-12"
                />
                <IconButton
                  label={showKey ? t("hideKey") : t("showKey")}
                  size="icon-dense"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  onClick={() => setShowKey((v) => !v)}
                >
                  {showKey ? <EyeOff /> : <Eye />}
                </IconButton>
              </div>
            </Field>
          )}

          {(meta.requiresBaseUrl || meta.optionalBaseUrl) && (
            <Field id="provider-url" label={t("baseUrl")}>
              <Input id="provider-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={meta.baseUrlPlaceholder} />
            </Field>
          )}

          {showWorkspace && (
            <Field id="provider-workspace" label={t("workspaceId")} hint={t("workspaceIdHint")}>
              <Input id="provider-workspace" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} placeholder="wrkspc_…" autoComplete="off" />
            </Field>
          )}

          <Field label={t("model")}>
            <ModelPicker
              variant="field"
              isAdmin={isAdmin}
              value={model}
              onChange={setModel}
              {...pickerSource}
              disabled={needsKeyFirst}
              placeholder={needsKeyFirst && meta.requiresKey ? t("enterKeyFirst") : t("pickModel")}
            />
          </Field>

          {(meta.requiresBaseUrl || editing) && (
            <Field id="provider-name" label={t("connectionName")}>
              <div className="flex gap-2">
                <Input id="provider-name" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("connectionNamePlaceholder")} />
                <IconPicker value={iconSlug} fallback={meta.iconSlug} onChange={setIconSlug} />
              </div>
            </Field>
          )}

          {(wireStyle || isAdmin) && (
            <Group>
              {wireStyle && (
                <SettingRow
                  title={t("chatCompletions")}
                  hint={t("chatCompletionsHint")}
                  onLabelClick={() => setChatApi((v) => !v)}
                  control={<Switch checked={chatApi} onCheckedChange={setChatApi} aria-label={t("chatCompletions")} />}
                />
              )}
              {isAdmin && (
                <SettingRow
                  title={t("shareWithUsers")}
                  hint={t("shareWithUsersHint")}
                  onLabelClick={() => setShared((v) => !v)}
                  control={<Switch checked={shared} onCheckedChange={setShared} aria-label={t("shareWithUsers")} />}
                />
              )}
            </Group>
          )}
        </div>

        <DialogFooter>
          <Button variant="fill" onClick={() => onOpenChange(false)} disabled={saving}>
            {tc("cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {editing ? t("editSave") : t("testSave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
