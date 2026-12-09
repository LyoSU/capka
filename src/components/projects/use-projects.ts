"use client";

import { useCallback, useEffect, useState } from "react";
import { assignChannelColors } from "./channel";

/** A project as GET /api/projects lists it. */
export type Project = {
  id: string;
  name: string;
  description: string | null;
  systemPrompt: string | null;
  defaultModel: string | null;
  sandboxNetwork: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  chatCount?: number;
  lastChatAt?: string | null;
};

/** Tell every project list on the page to read again (after create, edit, delete). */
export const projectsChanged = () => window.dispatchEvent(new Event("projects:changed"));

/** The person's projects, most recently active first; null until the first answer.
 *  Re-read on "projects:changed" rather than on navigation — a route change does
 *  not alter the list. */
export function useProjects(): Project[] | null {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const load = useCallback(() => {
    fetch("/api/projects")
      .then((r) => (r.ok ? r.json() : []))
      .then((list: Project[]) => {
        assignChannelColors(list);
        setProjects(list);
      })
      .catch(() => setProjects((p) => p ?? []));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener("projects:changed", load);
    return () => window.removeEventListener("projects:changed", load);
  }, [load]);
  return projects;
}
