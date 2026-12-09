"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { pushIntake } from "@/lib/chat/intake";

type LaunchParams = { files?: readonly { kind: string; getFile?: () => Promise<File> }[] };
type LaunchQueue = { setConsumer: (consumer: (params: LaunchParams) => void) => void };

/** "Open with Capka" for an installed app (manifest `file_handlers`, Chromium
 *  desktop only). The OS opens the manifest's action URL (/chat, which lands on the
 *  main conversation) and the files come through `launchQueue`: staged in the open
 *  branch's composer, else in the main conversation's ("main" is the key every main
 *  panel drains). Never a new chat of their own. */
export function LaunchIntake() {
  const router = useRouter();
  useEffect(() => {
    const queue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue;
    if (!queue) return;
    queue.setConsumer(async ({ files: handles }) => {
      if (!handles?.length) return;
      const files = (await Promise.all(handles.map((h) => (h.kind === "file" ? h.getFile?.() : undefined)))).filter(
        (f): f is File => !!f,
      );
      if (files.length === 0) return;
      const path = window.location.pathname;
      const branch = /^\/chat\/([^/]+)$/.exec(path)?.[1];
      pushIntake(branch ?? "main", { files });
      if (!branch && path !== "/" && !/^\/projects\/[^/]+$/.test(path)) router.push("/");
    });
  }, [router]);
  return null;
}
