"use client";

import { documentTypes } from "@lomi/contracts";
import { useRouter } from "next/navigation";
import { useActionState } from "react";

export function UploadForm() {
  const router = useRouter();
  const [message, upload, pending] = useActionState(async (_previous: string, form: FormData) => {
    try {
      const response = await fetch("/api/documents", { method: "POST", body: form });
      if (!response.ok) return (await response.json()).error.message as string;
      return "";
    } catch {
      return "Upload receipt unavailable. Check the list before trying again.";
    } finally {
      router.refresh();
    }
  }, "");
  return (
    <form action={upload}>
      <label>Type <select name="type">{documentTypes.map(type => <option key={type}>{type}</option>)}</select></label>
      <label>PDF <input name="file" type="file" accept="application/pdf,.pdf" required /></label>
      <button disabled={pending}>Upload</button>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}
