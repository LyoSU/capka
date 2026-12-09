"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Clock, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

/**
 * Landing spot for an account created under the "approval" registration mode.
 * The dashboard layout parks pending users here; once an admin approves them,
 * a fresh sign-in lands in the app. Friendly and jargon-free per the audience.
 */
export default function PendingPage() {
  const router = useRouter();
  const t = useTranslations("auth.pending");

  const signOut = async () => {
    await authClient.signOut();
    router.push("/login");
  };

  // A bare `router.refresh()` re-rendered this page identically, so someone
  // waiting on approval could not tell the button from a broken one. The
  // transition gives it a pending state, and the "still waiting" line is the
  // answer to the question they actually asked. Approval ends every session the
  // account holds, so a check that finds none sends them to sign in, which lands
  // in the app; the message only appears while they are still waiting.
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
        <div className="flex size-11 items-center justify-center rounded-full bg-state-need-surface text-state-need">
          <Clock className="size-5" />
        </div>
        <p className="text-meta text-muted-foreground">{t("hint")}</p>
        <Button
          variant="fill"
          size="default"
          disabled={checking}
          onClick={() => {
            asked.current = true;
            startCheck(async () => {
              const { data } = await authClient.getSession();
              if (!data) {
                asked.current = false;
                router.push("/login");
              }
            });
          }}
        >
          {checking ? <Loader2 className="animate-spin" /> : <RotateCw />}
          {t("recheck")}
        </Button>
      </div>
    </AuthShell>
  );
}
