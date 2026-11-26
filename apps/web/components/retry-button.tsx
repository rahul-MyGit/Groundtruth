"use client";

import { useActionState } from "react";
import { ApiError, documentPath, sendApi } from "../lib/api";
import { useLock } from "../lib/use-lock";

export function RetryButton({
  id,
  version,
  onUpdated,
}: {
  id: string;
  version: number;
  onUpdated: () => Promise<void>;
}) {
  const { pending: locked, release, guardSubmit } = useLock();
  const [error, retry, pending] = useActionState(async () => {
    try {
      await sendApi(`${documentPath(id)}/retry`, { version });
      return "";
    } catch (error) {
      return error instanceof ApiError
        ? error.message
        : "Could not confirm the retry. Check the current status.";
    } finally {
      try {
        await onUpdated();
      } finally {
        release();
      }
    }
  }, "");
  const busy = pending || locked;
  return (
    <form action={retry} onSubmit={guardSubmit}>
      <button disabled={busy}>{busy ? "Retrying…" : "Retry"}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
