"use client";

import { useCallback, useEffect, useState } from "react";
import { useBranchList, type BranchItem } from "@/hooks/use-branch-list";

const read = (query: string, signal?: AbortSignal) =>
  fetch(`/api/chats?${query}`, { signal }).then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json() as Promise<BranchItem[]>;
  });

/** One project's branches, or every branch with no `projectId`. A project's rows can
 *  sit pages down the global list, so they are asked for by project and re-read
 *  whenever the global list moves (its event stream keeps both live); rows the
 *  global list already holds are merged in, so one waiting far back still shows.
 *  Null until the first answer. */
export function useBranches(projectId?: string): BranchItem[] | null {
  const { chats, loaded } = useBranchList();
  const [own, setOwn] = useState<BranchItem[] | null>(null);
  useEffect(() => {
    if (!projectId) return;
    const ctrl = new AbortController();
    read(`projectId=${encodeURIComponent(projectId)}`, ctrl.signal).then(setOwn).catch(() => !ctrl.signal.aborted && setOwn((o) => o ?? []));
    return () => ctrl.abort();
  }, [projectId, chats]);
  if (!projectId) return loaded ? chats : null;
  if (own === null) return null;
  return [...new Map([...own, ...chats.filter((c) => c.projectId === projectId)].map((c) => [c.id, c])).values()];
}

/** The archived branches, and a way to read them again after a restore or delete. */
export function useArchivedBranches(enabled: boolean): { rows: BranchItem[] | null; error: boolean; reload: () => void } {
  const [rows, setRows] = useState<BranchItem[] | null>(null);
  const [error, setError] = useState(false);
  const reload = useCallback(() => {
    setError(false);
    read("archived=true")
      .then(setRows)
      .catch(() => setError(true));
  }, []);
  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);
  return { rows, error, reload };
}
