"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A sideways-scrolling row that fades at whichever edge it continues past, so the
 * hidden part is hinted and nothing is cut hard. Returns the ref, the scroll handler
 * and the mask style (undefined while everything fits). The fade clears fully half a
 * rem short of the edge, so no sliver of a label stands against what sits beside it.
 */
export function useEdgeFade<T extends HTMLElement>(deps: unknown = null) {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) setEdges({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    onScroll();
    return () => ro.disconnect();
  }, [onScroll, deps]);
  const style = edges.start || edges.end
    ? { maskImage: `linear-gradient(to right, ${edges.start ? "transparent 0.5rem, #000 3.5rem" : "#000"}, ${edges.end ? "#000 calc(100% - 3.5rem), transparent calc(100% - 0.5rem)" : "#000"})` }
    : undefined;
  return { ref, onScroll, style };
}
