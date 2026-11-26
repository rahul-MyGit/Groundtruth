"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readApi } from "./api";

export function useSnapshot<T>(
  initial: T,
  path: string,
  schema: { parse(value: unknown): T },
  isPending: (data: T) => boolean,
) {
  const [data, setData] = useState(initial);
  const [stale, setStale] = useState(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const updated = await readApi(`/api${path}`, schema, signal);
      if (!controller.signal.aborted) {
        setData(updated);
        setStale(false);
      }
    } catch {
      if (!controller.signal.aborted) setStale(true);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [path, schema]);

  const update = (apply?: (data: T) => T) => {
    request.current?.abort();
    request.current = null;
    if (apply) setData(apply);
    return refresh();
  };

  useEffect(() => {
    const onFocus = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
      request.current?.abort();
      request.current = null;
    };
  }, [refresh]);

  const pending = isPending(data);
  useEffect(() => {
    if (!pending) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    function updateTimer() {
      clearInterval(timer);
      if (!document.hidden) timer = setInterval(() => { void refresh(); }, 2000);
    }
    updateTimer();
    document.addEventListener("visibilitychange", updateTimer);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", updateTimer);
    };
  }, [pending, refresh]);

  return { data, stale, refresh, update };
}
