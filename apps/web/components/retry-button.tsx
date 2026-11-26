"use client";

import { useActionState } from "react";
import { ApiError, documentPath, sendApi } from "../lib/api";

export function RetryButton({ id, version, onUpdated }: { id: string; version: number; onUpdated: () => Promise<void> }) {
  const [error, retry, pending] = useActionState(async () => {
    try {
      await sendApi(`${documentPath(id)}/retry`, { version });
      return "";
    } catch (error) {
      return error instanceof ApiError ? error.message : "Could not confirm the retry. Check the current status.";
    } finally {
      await onUpdated();
    }
  }, "");
  return <form action={retry}>
    <button disabled={pending}>{pending ? "Retrying…" : "Retry"}</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
