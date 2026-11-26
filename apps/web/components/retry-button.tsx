"use client";

import { useActionState } from "react";
import { useRouter } from "next/navigation";

export function RetryButton({ id, version }: { id: string; version: number }) {
  const router = useRouter();
  const [error, retry, pending] = useActionState(async () => {
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      return response.ok ? "" : (await response.json()).error.message as string;
    } catch {
      return "Could not confirm the retry. Refresh and check the status.";
    } finally {
      router.refresh();
    }
  }, "");
  return <form action={retry}>
    <button disabled={pending}>Retry</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
