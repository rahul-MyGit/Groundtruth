"use client";

import { documentTypes } from "@lomi/contracts";
import { useActionState } from "react";
import { ApiError, documentPath, sendApi } from "../lib/api";

export function UploadForm({ revisionFor, onUpdated }: { revisionFor?: string; onUpdated: () => Promise<void> }) {
  const [message, upload, pending] = useActionState(async (_previous: string, form: FormData) => {
    try {
      const path = revisionFor ? `${documentPath(revisionFor)}/versions` : "/documents";
      await sendApi(path, form);
      return "";
    } catch (error) {
      return error instanceof ApiError ? error.message : "Upload receipt unavailable. Check the refreshed status before trying again.";
    } finally {
      await onUpdated();
    }
  }, "");
  return (
    <form className="upload" action={upload}>
      {!revisionFor && <label>Document type
        <select name="type">{documentTypes.map(type => <option value={type} key={type}>{type.replaceAll("_", " ")}</option>)}</select>
      </label>}
      <label>{revisionFor ? "Revised PDF" : "PDF"} <input name="file" type="file" accept="application/pdf,.pdf" required /></label>
      <button disabled={pending}>{pending ? "Uploading…" : revisionFor ? "Upload revision" : "Upload PDF"}</button>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}
