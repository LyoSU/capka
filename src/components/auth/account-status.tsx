"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Ban, Clock, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

/**
 * Where the dashboard parks an account that may not use the app yet: waiting for an
 * admin's approval, or suspended by one. What happened, who decides, and a check
 * that visibly does something — a bare refresh re-rendered an identical page and
 * read as a dead button, so the check has a pending state and answers "still
 * waiting" when nothing changed.
 *
 * Approval and reactivation both end every session the account holds, so for a
 * pending account a check that finds no session means "approved: sign in again";
 * a suspended one re-renders, and the dashboard's gate sends it on if restored.
 */
export function AccountStatus({ kind }: { kind: "pending" | "suspended" }) {
  const router = useRouter();
  const t = useTranslations(`auth.${kind}`);
  const [checking, startCheck] = useTransition();
  const asked = useRef(false);

  useEffect(() => {
    if (checking || !asked.current) return;
    asked.current = false;
    toast.info(t("stillWaiting"));
  }, [checking, t]);

  const check = () => {
    asked.current = true;
    startCheck(async () => {
      if (kind === "suspended") return router.refresh();
      const { data } = await authClient.getSession();
      if (!data) {
        asked.current = false;
        router.push("/login");
      }
    });
  };

  const signOut = async () => {
    await authClient.signOut();
    router.push("/login");
  };

  return (
    <AuthShell
      icon={kind === "pending" ? Clock : Ban}
      tone={kind === "pending" ? "need" : "err"}
      title={t("title")}
      description={t("hint")}
    >
      <div className="flex flex-col gap-2.5">
        <Button onClick={check} disabled={checking} className="w-full">
          {checking ? <Loader2 className="animate-spin" /> : <RotateCw />}
          {t("recheck")}
        </Button>
        <Button variant="fill" onClick={signOut} className="w-full">
          {t("signOut")}
        </Button>
      </div>
    </AuthShell>
  );
}
