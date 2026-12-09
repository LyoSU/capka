"use client";

import { createContext, useContext } from "react";
import type { PreviewFile } from "./file-status";

export type PreviewCtx = { open: (files: PreviewFile[], index: number) => void };
export const PreviewContext = createContext<PreviewCtx | null>(null);

/** Open a file in the reader, paging through `files`. Must be used within <PreviewProvider>. */
export function usePreview(): PreviewCtx {
  const ctx = useContext(PreviewContext);
  if (!ctx) throw new Error("usePreview must be used within <PreviewProvider>");
  return ctx;
}
