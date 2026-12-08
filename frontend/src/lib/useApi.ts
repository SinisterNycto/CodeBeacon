"use client";

import { useCallback, useEffect, useState } from "react";

type Result<T> = { url: string | null; tick: number; data: T | null; failed: boolean; status: number };

const REFRESH_MS = 15_000;

/**
 * Load JSON from our own API. It reloads on a timer only while `pending` says
 * something is still happening, so an idle dashboard leaves the database asleep.
 */
export function useApi<T>(url: string, pending?: (data: T) => boolean) {
  const [result, setResult] = useState<Result<T>>({ url: null, tick: 0, data: null, failed: false, status: 0 });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, status: res.status, body: await res.json() }))
      .catch(() => ({ ok: false, status: 0, body: null }))
      .then(({ ok, status, body }) => {
        if (cancelled) return;
        // A failed refresh keeps what is already on screen.
        setResult((previous) => ({
          url,
          tick,
          status,
          failed: !ok,
          data: ok ? (body as T) : previous.url === url ? previous.data : null,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [url, tick]);

  const loading = result.url !== url;
  const refreshing = loading || result.tick !== tick;
  const data = loading ? null : result.data;
  const waiting = data !== null && Boolean(pending?.(data));

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setTick((value) => value + 1), REFRESH_MS);
    return () => clearTimeout(timer);
  }, [waiting, result]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, loading, refreshing, failed: !loading && result.failed, status: result.status, reload };
}
