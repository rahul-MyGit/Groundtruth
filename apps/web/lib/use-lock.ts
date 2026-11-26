"use client";

import { useRef, useState, type FormEvent } from "react";

/** Synchronous in-flight lock. The disabled attribute alone is too late for a double-click. */
export function useLock() {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);

  function acquire() {
    if (locked.current) return false;
    locked.current = true;
    setPending(true);
    return true;
  }

  function release() {
    locked.current = false;
    setPending(false);
  }

  async function run(task: () => Promise<unknown>) {
    if (!acquire()) return;
    try {
      await task();
    } finally {
      release();
    }
  }

  function guardSubmit(event: FormEvent<HTMLFormElement>) {
    if (!acquire()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  return { pending, acquire, release, run, guardSubmit };
}
