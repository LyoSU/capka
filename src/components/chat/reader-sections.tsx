"use client";

import { createContext, useContext, useEffect, useState } from "react";

/**
 * The sections of what the reader shows (a document's headings, a workbook's
 * sheets), handed from the viewer that knows them to the chrome that draws them
 * as contents chips. Two contexts, so a viewer publishing never re-renders on
 * what it published.
 */

export type ReaderSections = { labels: string[]; current: number; go: (i: number) => void };

const Publish = createContext<((s: ReaderSections | null) => void) | null>(null);
const Read = createContext<ReaderSections | null>(null);

export function ReaderSectionsProvider({ children }: { children: React.ReactNode }) {
  const [sections, setSections] = useState<ReaderSections | null>(null);
  return (
    <Publish value={setSections}>
      <Read value={sections}>{children}</Read>
    </Publish>
  );
}

/** Chrome side: the sections to draw, or null for none (or fewer than two). */
export function useReaderSections(): ReaderSections | null {
  return useContext(Read);
}

/** Viewer side. Pass a memoized `labels` and a stable `go`. Returns whether a
 *  reader chrome is there to draw them: without one this does nothing, and the
 *  viewer keeps its own navigation. */
export function usePublishSections(labels: string[] | null, current: number, go: (i: number) => void): boolean {
  const publish = useContext(Publish);
  useEffect(() => {
    publish?.(labels && labels.length > 1 ? { labels, current, go } : null);
  }, [publish, labels, current, go]);
  useEffect(() => () => publish?.(null), [publish]);
  return publish !== null;
}
