"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowUpCircle, Settings2, TriangleAlert, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { IconButton, buttonVariants } from "@/components/ui/button";
import { useIsAdmin } from "@/hooks/use-is-admin";

/**
 * The one look for every heads-up at the top of the app: a calm line of paper, not
 * a coloured alarm. All of them are admin-only — a regular person never sees
 * provider or release plumbing.
 */
function TopBanner({ icon, children, action, onDismiss }: { icon: ReactNode; children: ReactNode; action?: { href: string; label: string }; onDismiss: () => void }) {
  const tc = useTranslations("common");
  return (
    // role="status": it appears seconds into the session, after a check resolves.
    // flex-wrap: the action never squeezes the message down to a word per line.
    <Card role="status" className="mx-3 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-1 pl-4 text-meta">
      {icon}
      <span className="min-w-0 flex-1 py-2">{children}</span>
      {action && (
        <Link href={action.href} className={buttonVariants({ variant: "fill", size: "dense" })}>
          {action.label}
        </Link>
      )}
      <IconButton label={tc("close")} size="icon-dense" onClick={onDismiss}>
        <X />
      </IconButton>
    </Card>
  );
}

/**
 * An admin notice read once (or every `pollMs`) from `url`; `pick` turns the answer
 * into the notice's identity, or null when there is nothing to say. Dismissing
 * stores that identity, so the same notice stays away and a new one still shows.
 */
function useAdminNotice<T>(url: string, storeKey: string, pick: (d: unknown) => { id: string; value: T } | null, pollMs?: number) {
  const isAdmin = useIsAdmin();
  const [notice, setNotice] = useState<{ id: string; value: T } | null>(null);
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    const check = () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (cancelled) return;
          const next = d && pick(d);
          setNotice(next && localStorage.getItem(storeKey) !== next.id ? next : null);
        })
        .catch(() => {});
    check();
    const timer = pollMs ? setInterval(check, pollMs) : undefined;
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // `pick` is a module-level function at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, url, storeKey, pollMs]);
  const dismiss = () => {
    if (notice) localStorage.setItem(storeKey, notice.id);
    setNotice(null);
  };
  return { notice: isAdmin ? notice : null, dismiss };
}

const pickUpdate = (d: unknown) => {
  const u = d as { updateAvailable?: boolean; latest?: string };
  return u.updateAvailable && u.latest ? { id: u.latest, value: u.latest } : null;
};

/** A newer Capka release is out. */
export function UpdateBanner() {
  const t = useTranslations("updateBanner");
  const { notice, dismiss } = useAdminNotice("/api/admin/updates", "capka:dismissed-update", pickUpdate);
  if (!notice) return null;
  return (
    <TopBanner icon={<ArrowUpCircle className="size-5 shrink-0 text-muted-foreground" />} action={{ href: "/admin/updates", label: t("action") }} onDismiss={dismiss}>
      {t("message", { version: notice.value })}
    </TopBanner>
  );
}

type OrgChange = { at: number; actor: string; title: string; value: string };
const pickOrgChange = (d: unknown) => {
  const n = (d as { notice?: OrgChange }).notice;
  return n ? { id: String(n.at), value: n } : null;
};

/** ANOTHER admin changed a platform-wide setting — shared config is never silent. */
export function OrgChangeBanner() {
  const t = useTranslations("orgChangeBanner");
  const { notice, dismiss } = useAdminNotice("/api/admin/org-change", "capka:dismissed-org-change", pickOrgChange);
  if (!notice) return null;
  return (
    <TopBanner icon={<Settings2 className="size-5 shrink-0 text-muted-foreground" />} onDismiss={dismiss}>
      {t("message", notice.value)}
    </TopBanner>
  );
}

const pickStatus = (d: unknown) => {
  const s = (d as { status?: string }).status;
  // Healthy again: forget the dismissal, so the same problem recurring shows again.
  if (s === "ok") localStorage.removeItem("capka:dismissed-provider-status");
  return s && s !== "ok" ? { id: s, value: s } : null;
};

/** The shared key is blocked on the provider's side (no credit, invalid key). */
export function ProviderStatusBanner() {
  const t = useTranslations("providerStatus");
  const { notice, dismiss } = useAdminNotice("/api/admin/status", "capka:dismissed-provider-status", pickStatus, 60_000);
  if (!notice) return null;
  return (
    <TopBanner icon={<TriangleAlert className="size-5 shrink-0 text-state-need" />} action={{ href: "/admin/models", label: t("fix") }} onDismiss={dismiss}>
      {notice.value === "out_of_credits" ? t("outOfCredits") : t("invalidKey")}
    </TopBanner>
  );
}
