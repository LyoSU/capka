"use client"

import { useEffect } from "react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { ChevronRight, Home, RotateCw, TriangleAlert } from "lucide-react"

import { useIsAdmin } from "@/hooks/use-is-admin"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

/** A route that failed: the mockup's "stopped" card, centred. Everyone reads a
 *  calm sentence; an admin can open the raw detail. */
function ErrorState({ error, retry }: { error: Error & { digest?: string }; retry?: () => void }) {
  const t = useTranslations("errors.page")
  const tCommon = useTranslations("common")
  const isAdmin = useIsAdmin()

  useEffect(() => {
    console.error(error)
  }, [error])

  const detail = error.digest ? `${error.message}\n\n${t("errorId", { id: error.digest })}` : error.message

  return (
    <div className="flex min-h-[60dvh] w-full items-center justify-center p-6">
      <div role="alert" className="flex w-full max-w-sm flex-col gap-3 rounded-card bg-card p-4 shadow-paper">
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-control shrink-0 place-items-center rounded-row bg-state-need-surface text-state-err">
            <TriangleAlert className="size-5" strokeWidth={1.7} />
          </span>
          <span className="min-w-0 flex-1">
            <h1 className="truncate text-body font-semibold">{t("title")}</h1>
            <p className="text-meta text-muted-foreground">{t("message")}</p>
          </span>
        </div>
        {retry && (
          <Button onClick={retry} className="w-full">
            <RotateCw />
            {tCommon("retry")}
          </Button>
        )}
        <Link href="/" className={buttonVariants({ variant: "fill", className: "w-full" })}>
          <Home />
          {t("home")}
        </Link>
        {isAdmin && detail && (
          <Collapsible>
            <CollapsibleTrigger className="flex min-h-control items-center gap-1.5 text-meta text-muted-foreground hover:text-foreground [&[data-panel-open]>svg]:rotate-90">
              <ChevronRight className="size-4 transition-transform" />
              {t("technicalDetails")}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre className="max-h-40 overflow-auto rounded-row bg-fill p-3 font-mono text-caption whitespace-pre-wrap text-muted-foreground">{detail}</pre>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  )
}

export { ErrorState }
