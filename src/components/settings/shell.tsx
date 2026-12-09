"use client";

import type { LucideIcon } from "lucide-react";
import { Group } from "@/components/ui/group";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** One settings page: fixed content width plus the title/description header.
 *  The parts it is built from (Section, Group, SettingRow, Choice) live in
 *  `@/components/ui/group` and `@/components/ui/choice`. */
export function SettingsPage({
  title,
  description,
  wide,
  children,
}: {
  title: string;
  description?: string;
  /** For pages whose content is a table rather than a column of controls. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-10", wide ? "max-w-5xl" : "max-w-2xl")}>
      <div className="space-y-1.5">
        <h1 className="text-page font-semibold">{title}</h1>
        {description && <p className="text-body text-muted-foreground">{description}</p>}
      </div>
      {children}
    </div>
  );
}

/** Placeholder rows in the shape of the real ones, so the page never jumps.
 *  `header` off inside a SettingsPage, whose real title is already on screen. */
export function SettingsSkeleton({ rows = 3, wide, header = true }: { rows?: number; wide?: boolean; header?: boolean }) {
  return (
    <div className={cn("space-y-10", wide ? "max-w-5xl" : "max-w-2xl")} aria-hidden>
      {header && (
        <div className="space-y-2">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-4 w-72" />
        </div>
      )}
      <div className="space-y-2">
        <Skeleton className="ml-4 h-4 w-24" />
        <Group>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="flex min-h-15 items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
              </div>
              <Skeleton className="h-8 w-13 shrink-0 rounded-full" />
            </div>
          ))}
        </Group>
      </div>
    </div>
  );
}

/** What a section says when its data would not load — in place, not a toast,
 *  because a page that failed to load has to keep saying so. */
export function SettingsError({ message, action }: { message: string; action?: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-card bg-card p-3 pl-4 shadow-paper">
      <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-state-err" />
      <p className="min-w-0 flex-1 text-ui">{message}</p>
      {action}
    </div>
  );
}

/** A quiet aside — context, not a control. Recessed into a fill well. */
export function SettingsNote({ icon: Icon, children, className }: { icon?: LucideIcon; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2.5 rounded-tile bg-fill px-4 py-3 text-meta", className)}>
      {Icon && <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
