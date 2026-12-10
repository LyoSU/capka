import { createContext } from "react";

/**
 * The branches a reply may link inline (workspace-path's BranchLink): the open main
 * conversation's own, each with whether it waits on the person. Provided by the chat
 * panel, so the Markdown renderer — also drawn on pages with no branch list — never
 * reaches the list itself. Null: no branch links here, every one stays plain text.
 */
export const BranchLinks = createContext<{ needs: (id: string) => boolean | null; needsLabel: string } | null>(null);
