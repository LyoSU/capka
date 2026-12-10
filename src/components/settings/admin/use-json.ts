"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";

/**
 * GET a JSON endpoint for an admin section. `data` is `undefined` while loading,
 * `null` when the request failed, the body otherwise. A changed `url` aborts the
 * request in flight, so a slow answer for the old query never lands on the new one.
 */
export function useJson<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data: T | null | undefined }>({ url, data: undefined });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    const ac = new AbortController();
    fetch(url, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: T | null) => setState({ url, data }))
      .catch(() => {
        if (!ac.signal.aborted) setState({ url, data: null });
      });
    return () => ac.abort();
  }, [url, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // A new url reads as loading until its own answer arrives.
  return { data: state.url === url ? state.data : undefined, reload, set: (data: T) => setState({ url, data }) };
}

/** Dollars in the reader's locale, two places everywhere, so a headline and the rows
 *  under it agree; spend under a cent reads "< $0.01", never a $0.00 that says nothing
 *  was spent. */
export function useMoney() {
  const locale = useLocale();
  return (n: number) => {
    const f = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" });
    return n > 0 && n < 0.01 ? `< ${f.format(0.01)}` : f.format(n || 0);
  };
}
