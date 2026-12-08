"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useTranslations, useLocale } from "next-intl";
import { Archive, ArrowLeft, Trash2, RotateCcw, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { MenuRow } from "@/components/layout/menu-row";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";

type ArchivedChat = {
  id: string;
  title: string | null;
  updatedAt: string | null;
};

export default function ArchivedChatsPage() {
  const t = useTranslations("chat");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [chats, setChats] = useState<ArchivedChat[]>([]);
  // "Nothing archived" and "couldn't load" used to render as the same sentence,
  // which told a user whose archive still exists that it was empty.
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchArchived = useCallback(() => {
    fetch("/api/chats?archived=true")
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((rows) => {
        setChats(rows);
        setState("ready");
      })
      .catch(() => setState("error"));
  }, []);

  useEffect(() => {
    fetchArchived();
  }, [fetchArchived]);

  async function unarchive(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/chats/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: false }),
      });
      // Unchecked before: a failed restore left the row exactly where it was,
      // which is indistinguishable from a successful one that hadn't refreshed.
      if (!res.ok) throw new Error(String(res.status));
      fetchArchived();
    } catch {
      toast.error(t("archived.restoreFailed"));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteChat(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/chats/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
      setDeleteId(null);
      fetchArchived();
    } catch {
      toast.error(t("archived.deleteFailed"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:py-10">
          <div>
            <Link
              href="/branches"
              className="-ml-3 inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
            >
              <ArrowLeft className="size-4" />
              {t("archived.back")}
            </Link>
            <div className="flex flex-wrap items-center gap-3">
              <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
              <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">{t("archived.title")}</h1>
            </div>
          </div>

          {state === "loading" ? (
            <div className="space-y-1 rounded-3xl bg-card p-1.5 shadow-hairline" aria-hidden>
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="space-y-2 px-3 py-3">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-3 w-20" />
                </div>
              ))}
            </div>
          ) : state === "error" ? (
            <EmptyState icon={Archive} title={t("archived.loadError")} hint={t("archived.loadErrorHint")} className="rounded-3xl bg-card py-16 shadow-hairline">
              <Button variant="outline" size="pill" onClick={() => { setState("loading"); fetchArchived(); }}>
                <RotateCw />
                {tc("retry")}
              </Button>
            </EmptyState>
          ) : chats.length === 0 ? (
            <EmptyState icon={Archive} title={t("archived.empty")} hint={t("archived.emptyHint")} className="rounded-3xl bg-card py-16 shadow-hairline">
              <Button variant="outline" size="pill" nativeButton={false} render={<Link href="/branches" />}>
                {t("archived.back")}
              </Button>
            </EmptyState>
          ) : (
            <ul className="rounded-3xl bg-card p-1.5 shadow-hairline">
              {chats.map((chat) => (
                <MenuRow
                  key={chat.id}
                  href={`/chat/${chat.id}`}
                  title={chat.title || t("untitled")}
                  meta={chat.updatedAt && new Date(chat.updatedAt).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })}
                  menuLabel={t("menu.options")}
                  items={[
                    { key: "restore", icon: <RotateCcw />, label: t("archived.restore"), disabled: busyId === chat.id, onSelect: () => unarchive(chat.id) },
                    { key: "delete", icon: <Trash2 />, label: t("archived.delete"), variant: "destructive", disabled: busyId === chat.id, onSelect: () => setDeleteId(chat.id) },
                  ]}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(open) => !open && setDeleteId(null)}
        onConfirm={() => deleteId && deleteChat(deleteId)}
        title={t("archived.confirmTitle")}
        description={t("archived.confirmDescription")}
      />
    </>
  );
}
