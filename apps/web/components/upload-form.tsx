"use client";

import { documentTypes } from "@lomi/contracts";
import { useActionState, useState } from "react";
import { ApiError, documentPath, sendApi } from "../lib/api";
import { useLock } from "../lib/use-lock";

export function UploadForm({ revisionFor, onUpdated }: { revisionFor?: string; onUpdated: () => Promise<void> }) {
  const [held, setHeld] = useState(false);
  const { pending: locked, release, guardSubmit } = useLock();
  const [message, upload, pending] = useActionState(async (_previous: string, form: FormData) => {
    try {
      await sendApi(revisionFor ? `${documentPath(revisionFor)}/versions` : "/documents", form);
    } catch (error) {
      const known = error instanceof ApiError && error.status >= 400 && error.status < 500;
      if (!known && !revisionFor) setHeld(true);
      return error instanceof ApiError ? error.message : "Upload receipt unavailable. Check the refreshed status before trying again.";
    } finally {
      try {
        await onUpdated();
      } catch {
        if (!revisionFor) setHeld(true);
      } finally {
        release();
      }
    }
    return "";
  }, "");
  const blocked = pending || locked || held;
  return (
    <form className="upload" action={upload} onSubmit={guardSubmit}>
      {!revisionFor && <label>Document type
        <select name="type" disabled={blocked}>{documentTypes.map(type => <option value={type} key={type}>{type.replaceAll("_", " ")}</option>)}</select>
      </label>}
      <label>{revisionFor ? "Revised PDF" : "PDF"} <input name="file" type="file" accept="application/pdf,.pdf" required disabled={blocked} /></label>
      <button disabled={blocked}>{pending || locked ? "Uploading…" : revisionFor ? "Upload revision" : "Upload PDF"}</button>
      {held && <p role="status">Check the list before uploading another document. <button type="button" className="secondary" onClick={() => setHeld(false)}>Upload another</button></p>}
      {message && <p role="alert">{message}</p>}
    </form>
  );
}
