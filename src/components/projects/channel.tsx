"use client";

import { useEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

/** The channel colours a project can wear. There is no colour column, so a
 *  project's colour is derived from its id: the same project is the same colour on
 *  every screen and device, with no schema change. Mid-tone fills, legible in light
 *  and dark alike; they mark, they carry no text. */
const PALETTE = ["#5B8DEF", "#3FB37F", "#E58A3C", "#A77BEA", "#E2618B", "#2FB3C2", "#C9A227"];

const home = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % PALETTE.length;
};

/** The colours of the person's whole project list, settled together. Bounded by that
 *  list: each load replaces the table, never adds to it. */
let assigned: Record<string, string> = {};
const EMPTY: Record<string, string> = {};
const listeners = new Set<() => void>();

/**
 * Oldest project first, each takes its own hashed colour, or the next one round the
 * palette no earlier project wears, so two projects share a colour only once all
 * seven are taken. A project keeps its colour while the ones before it stay.
 */
export function channelColors(projects: { id: string; createdAt: string | null }[]): Record<string, string> {
  const out: Record<string, string> = {};
  let used = new Set<number>();
  for (const p of [...projects].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id))) {
    if (used.size === PALETTE.length) used = new Set();
    let i = home(p.id);
    while (used.has(i)) i = (i + 1) % PALETTE.length;
    used.add(i);
    out[p.id] = PALETTE[i];
  }
  return out;
}

export function assignChannelColors(projects: { id: string; createdAt: string | null }[]): void {
  assigned = channelColors(projects);
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** A mark drawn before any project list loaded (a phone, whose sidebar is not
 *  mounted) asks for the list, so it settles on the same colour as everywhere. */
let inFlight = false;
const ensureAssigned = () => {
  if (inFlight) return;
  inFlight = true;
  fetch("/api/projects")
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then(assignChannelColors)
    .catch(() => {})
    .finally(() => (inFlight = false));
};

/** A project's colour square: 20px in a nav row, 24px in a header or sheet row. */
export function ChannelMark({ projectId, size = "sm", className }: { projectId: string; size?: "sm" | "md"; className?: string }) {
  const table = useSyncExternalStore(subscribe, () => assigned, () => EMPTY);
  const known = projectId in table;
  useEffect(() => {
    if (!known) ensureAssigned();
  }, [known]);
  return (
    <span
      aria-hidden
      className={cn("shrink-0", size === "sm" ? "size-5 rounded-mark" : "size-6 rounded-chip", className)}
      style={{ background: table[projectId] ?? PALETTE[home(projectId)] }}
    />
  );
}
