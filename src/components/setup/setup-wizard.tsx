"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Eye, EyeOff, ShieldAlert } from "lucide-react";
import { AuthError, AuthField, AuthShell } from "@/components/auth/auth-shell";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModelPicker } from "@/components/chat/model-picker";
import { iconForSlug } from "@/components/chat/provider-icons";
import { PROVIDER_OPTIONS, type ProviderName } from "@/lib/providers/registry";
import { SETUP_STEPS, type SetupStep } from "@/lib/setup-steps";
import { cn } from "@/lib/utils";
import { useSetupWizard } from "./use-setup-wizard";

/** Two bars that fill as the admin advances; the sentence beside them is the real report. */
function StepBars({ current, label }: { current: number; label: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="sr-only">{label}</span>
      {SETUP_STEPS.map((s, i) => (
        <span key={s} aria-hidden className={cn("h-1 flex-1 rounded-full transition-colors", i <= current ? "bg-primary" : "bg-fill-strong")} />
      ))}
    </div>
  );
}

/** Reachable from the network with no SETUP_TOKEN set: the API refuses the admin
 *  claim, so say why and how to fix it instead of a form that ends in a refusal.
 *  It leaks nothing — whoever can reach the page already knows setup is unfinished. */
function Blocked() {
  const t = useTranslations("setup.blocked");
  return (
    <AuthShell icon={ShieldAlert} tone="need" title={t("title")} description={t("subtitle")}>
      <p className="text-body text-pretty text-muted-foreground">{t("why")}</p>
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-body">
        <li>{t("step1")}</li>
        <li>{t("step2")}</li>
        <li>{t("step3")}</li>
      </ol>
      <p className="text-meta text-pretty text-muted-foreground">{t("hint")}</p>
    </AuthShell>
  );
}

export function SetupWizard({
  initialStep,
  signedIn,
  setupTokenRequired,
  bootstrapBlocked,
}: {
  initialStep: SetupStep;
  signedIn: boolean;
  /** Only when the operator opted into SETUP_TOKEN; otherwise there is no token at all. */
  setupTokenRequired: boolean;
  bootstrapBlocked: boolean;
}) {
  const t = useTranslations("setup");
  const tc = useTranslations("common");
  const w = useSetupWizard({ initialStep, signedIn, setupTokenRequired });
  const [showKey, setShowKey] = useState(false);
  if (bootstrapBlocked) return <Blocked />;

  const { account: a, provider: p } = w;
  const onAccount = w.step === 0;
  const title = onAccount ? (signedIn ? t("account.claimTitle") : t("account.title")) : t("provider.title");
  const subtitle = onAccount ? (signedIn ? t("account.claimSubtitle") : t("account.subtitle")) : t("provider.subtitle");
  const error = w.error && (
    <AuthError id="setup-error">
      {w.error.message}
      {w.error.detail && <span className="mt-1 block text-meta text-muted-foreground">{w.error.detail}</span>}
    </AuthError>
  );

  return (
    <AuthShell title={title} description={subtitle} footer={t("brand.footnote")}>
      <StepBars current={w.step} label={t("stepOf", { current: w.step + 1, total: SETUP_STEPS.length })} />
      {onAccount ? (
        <form
          key="account"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            a.submit();
          }}
        >
          {!signedIn && (
            <>
              <AuthField id="name" label={t("account.name")}>
                <Input id="name" value={a.name} onChange={(e) => a.setName(e.target.value)} placeholder={t("account.namePlaceholder")} autoComplete="name" required autoFocus />
              </AuthField>
              <AuthField id="email" label={t("account.email")}>
                <Input id="email" type="email" value={a.email} onChange={(e) => a.setEmail(e.target.value)} placeholder={t("account.emailPlaceholder")} autoComplete="email" required />
              </AuthField>
              <AuthField id="password" label={t("account.password")}>
                <Input
                  id="password"
                  type="password"
                  value={a.password}
                  onChange={(e) => a.setPassword(e.target.value)}
                  placeholder={t("account.passwordPlaceholder")}
                  autoComplete="new-password"
                  required
                  minLength={8}
                />
              </AuthField>
            </>
          )}
          {a.askToken && (
            <AuthField id="setupToken" label={t("account.setupToken")} hint={t("account.setupTokenHint")}>
              <Input
                id="setupToken"
                value={a.token}
                onChange={(e) => a.setToken(e.target.value)}
                placeholder={t("account.setupTokenPlaceholder")}
                autoComplete="off"
                spellCheck={false}
              />
            </AuthField>
          )}
          {error}
          <Button type="submit" className="mt-2 w-full" disabled={w.loading}>
            {w.loading ? t("account.submitting") : t("account.submit")}
          </Button>
        </form>
      ) : (
        <form
          key="provider"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            p.submit();
          }}
        >
          <AuthField id="provider" label={t("provider.field")}>
            <Select
              value={p.provider}
              onValueChange={(v) => p.setProvider(v as ProviderName)}
              items={Object.fromEntries(
                PROVIDER_OPTIONS.map((o) => {
                  const Icon = iconForSlug(o.iconSlug);
                  return [o.value, <><Icon size={18} className="text-muted-foreground" />{o.label}</>];
                })
              )}
            >
              <SelectTrigger id="provider" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDER_OPTIONS.map((o) => {
                  const Icon = iconForSlug(o.iconSlug);
                  return (
                    <SelectItem key={o.value} value={o.value}>
                      <Icon size={18} className="text-muted-foreground" />
                      <span className="min-w-0 flex-1 whitespace-normal">
                        <span className="block">{o.label}</span>
                        <span className="block text-meta text-muted-foreground">{tc(`providerBlurb.${o.value}`)}</span>
                      </span>
                      {o.recommended && <Badge>{t("provider.recommended")}</Badge>}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </AuthField>
          {p.meta.requiresKey && (
            <AuthField id="apiKey" label={t("provider.apiKey")}>
              <div className="relative">
                <Input
                  id="apiKey"
                  type={showKey ? "text" : "password"}
                  value={p.apiKey}
                  onChange={(e) => p.setApiKey(e.target.value)}
                  placeholder={t("provider.apiKeyPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  className="pr-12"
                />
                <IconButton
                  type="button"
                  label={showKey ? t("provider.hideKey") : t("provider.showKey")}
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute inset-y-0 right-0"
                >
                  {showKey ? <EyeOff /> : <Eye />}
                </IconButton>
              </div>
            </AuthField>
          )}
          {p.meta.requiresBaseUrl && (
            <AuthField id="baseUrl" label={t("provider.baseUrl")}>
              <Input id="baseUrl" value={p.baseUrl} onChange={(e) => p.setBaseUrl(e.target.value)} placeholder={p.meta.baseUrlPlaceholder} spellCheck={false} />
            </AuthField>
          )}
          <AuthField label={t("provider.model")}>
            <ModelPicker
              variant="field"
              isAdmin
              value={p.model}
              onChange={p.setModel}
              provider={p.provider}
              apiKey={p.apiKey}
              baseUrl={p.baseUrl}
              disabled={(p.meta.requiresKey && !p.apiKey) || (p.meta.requiresBaseUrl && !p.baseUrl)}
              placeholder={p.meta.requiresKey && !p.apiKey ? t("provider.enterKeyFirst") : t("provider.pickModel")}
            />
          </AuthField>
          {error}
          <div className="mt-2 flex gap-2">
            {!signedIn && (
              <Button type="button" variant="fill" onClick={w.back} disabled={w.loading}>
                {t("back")}
              </Button>
            )}
            <Button type="submit" className="flex-1" disabled={w.loading}>
              {w.loading ? t("provider.submitting") : t("provider.submit")}
            </Button>
          </div>
        </form>
      )}
    </AuthShell>
  );
}
