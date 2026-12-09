import type { ReactNode } from "react";
import { Github, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ClawMark } from "@/components/brand/claw-mark";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const REPO_URL = "https://github.com/LyoSU/capka";

const TONE = {
  need: "bg-state-need-surface text-state-need",
  err: "bg-state-need-surface text-state-err",
  neutral: "bg-fill text-muted-foreground",
} as const;

/**
 * Every surface before the app: sign-in, sign-up, first-run setup, the pending
 * and suspended stops. The mark and the name over one centred paper sheet, the
 * same sheet the States board draws: an optional 44px tinted tile, a page title,
 * one calm sentence, then the form or the way forward. No server-only code and no
 * hooks beyond translations, so a client form and a server page can both use it.
 */
export function AuthShell({
  title,
  description,
  icon: Icon,
  tone = "neutral",
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  /** A state tile above the title (pending, suspended); forms go without one. */
  icon?: LucideIcon;
  tone?: keyof typeof TONE;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const t = useTranslations("settings.general");
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 py-10">
      <p className="flex items-center gap-2.5 text-title font-semibold">
        <span aria-hidden className="grid size-control place-items-center rounded-row bg-primary text-primary-foreground">
          <ClawMark animated className="size-6" />
        </span>
        Capka
      </p>
      <section className="flex w-full max-w-md flex-col gap-6 rounded-dialog bg-card p-6 shadow-paper sm:p-8">
        <header className="flex flex-col gap-1.5">
          {Icon && (
            <span aria-hidden className={cn("mb-2.5 grid size-control place-items-center rounded-row", TONE[tone])}>
              <Icon className="size-5" strokeWidth={1.7} />
            </span>
          )}
          <h1 className="text-page font-semibold text-balance">{title}</h1>
          {description && <p className="text-body text-pretty text-muted-foreground">{description}</p>}
        </header>
        {children}
      </section>
      {footer && <div className="text-center text-ui text-muted-foreground">{footer}</div>}
      <a
        href={REPO_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-control items-center gap-2 text-meta text-muted-foreground hover:text-foreground"
      >
        <Github className="size-4" aria-hidden />
        {t("openSourceShort")}
      </a>
    </main>
  );
}

/** A labelled field: 14px label over the 44px input, an optional hint under it. */
export function AuthField({ id, label, hint, children }: { id?: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-meta text-pretty text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** The inline sentence a form answers with when it is refused — on screen until the
 *  next try, never a toast that fades while the person is still reading the fields. */
export function AuthError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="text-ui text-state-err">
      {children}
    </p>
  );
}

/** A link written inline in a footer sentence. */
export const inlineLink = "font-medium text-foreground underline underline-offset-4";
