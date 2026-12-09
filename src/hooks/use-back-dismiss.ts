import { useEffect, useRef } from "react";

/**
 * Lets the device Back button / edge-swipe close a mobile overlay instead of
 * navigating away from the app — the expected gesture for a full-screen sheet.
 *
 * While `active`, a throwaway history entry sits on top of the stack. Pressing
 * Back pops it and we read that as "dismiss". When the overlay is closed by
 * other means (a button, a selection), we remove the entry we added so Back
 * doesn't need an extra press — but only if one of ours is still the current
 * entry, so a real navigation that happened meanwhile is never undone.
 *
 * Overlays nest (a table row's sheet over the file viewer), so the entries are
 * one stack with one listener: Back closes only the TOPMOST overlay. Separate
 * listeners each closed their own overlay on the same pop — window runs its
 * popstate listeners in the order they were added, capture or not, so the one
 * underneath could not be told to stay — and then each unwound an entry that
 * was already gone, which walked the tab right out of the app.
 */
type Entry = { close: () => void };
/** Our entries still in the session history, oldest first. */
const entries: Entry[] = [];
/** Pops we caused ourselves, unwinding entries, which must not close anything. */
let ownPops = 0;
let listening = false;

function onPop() {
  if (ownPops > 0) {
    ownPops -= 1;
    return;
  }
  entries.pop()?.close();
}

export function useBackDismiss(active: boolean, close: () => void) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    if (!listening) {
      window.addEventListener("popstate", onPop);
      listening = true;
    }
    const entry: Entry = { close: () => closeRef.current() };
    entries.push(entry);
    window.history.pushState({ __overlay: true }, "");
    return () => {
      const i = entries.indexOf(entry);
      if (i < 0) return; // Back already took it
      // Closed from the UI: take back our entry and any an overlay above it
      // pushed — unless the current entry is not ours, i.e. something navigated.
      const above = entries.length - i;
      entries.length = i;
      if (!(window.history.state as { __overlay?: boolean } | null)?.__overlay) return;
      ownPops += 1;
      window.history.go(-above);
    };
  }, [active]);
}
