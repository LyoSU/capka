"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Ban, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

/**
 * Landing spot for an account an admin has suspended. The dashboard layout parks
 * suspended users here; if the admin reactivates them, they sign in
 * again (reactivation ends every session) and land back in the app. Calm and
 * jargon-free per the audience: no error code, just what happened and who to ask.
 */
export default function SuspendedPage() {
  const router = useRouter();
  const t = useTranslations("auth.suspended");

  const signOut = async () => {
    await authClient.signOut();
    router.push("/login");
  };

  // Same reason as the pending screen: the refresh used to produce an identical
  // page, which reads as a dead button to someone waiting to be let back in.
  const [checking, startCheck] = useTransition();
  const asked = useRef(false);

  useEffect(() => {
    if (checking || !asked.current) return;
    asked.current = false;
    toast.info(t("stillWaiting"));
  }, [checking, t]);

  return (
    <AuthShell
      title={t("title")}
      description={t("description")}
      footer={
        <button onClick={signOut} className="min-h-11 min-w-11 font-medium text-foreground underline underline-offset-2">
          {t("signOut")}
        </button>
      }
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex size-11 items-center justify-center rounded-full bg-state-err-surface text-state-err">
          <Ban className="size-5" />
        </div>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        <Button
          variant="outline"
          size="pill"
          disabled={checking}
          onClick={() => {
            asked.current = true;
            startCheck(() => router.refresh());
          }}
        >
          {checking ? <Loader2 className="animate-spin" /> : <RotateCw />}
          {t("recheck")}
        </Button>
      </div>
    </AuthShell>
  );
}
