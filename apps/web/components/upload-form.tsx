"use client";

import { documentTypes, uploadReceipt } from "@lomi/contracts";
import { useActionState, useState } from "react";
import { ApiError, documentPath, sendApi } from "../lib/api";
import { useLock } from "../lib/use-lock";

const noResult = { error: "", notice: "" };

export function UploadForm({
  revisionFor,
  onUpdated,
}: {
  revisionFor?: string;
  onUpdated: () => Promise<void>;
}) {
  const [held, setHeld] = useState(false);
  const { pending: locked, release, guardSubmit } = useLock();
  const [result, upload, pending] = useActionState(
    async (_previous: typeof noResult, form: FormData) => {
      try {
        const path = revisionFor ? `${documentPath(revisionFor)}/versions` : "/documents";
        const receipt = uploadReceipt.safeParse(await sendApi(path, form));
        if (receipt.success && receipt.data.deduplicated) {
          return { error: "", notice: duplicateNotice(receipt.data.version) };
        }
      } catch (error) {
        const known = error instanceof ApiError && error.status >= 400 && error.status < 500;
        if (!known && !revisionFor) setHeld(true);
        const message = error instanceof ApiError ? error.message : uploadReceiptUnavailable;
        return { error: message, notice: "" };
      } finally {
        try {
          await onUpdated();
        } catch {
          if (!revisionFor) setHeld(true);
        } finally {
          release();
        }
      }
      return noResult;
    },
    noResult,
  );
  const blocked = pending || locked || held;
  return (
    <form className="upload" action={upload} onSubmit={guardSubmit}>
      {!revisionFor && (
        <label>
          Document type
          <select name="type" disabled={blocked}>
            {documentTypes.map(type => (
              <option value={type} key={type}>
                {type.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {revisionFor ? "Revised PDF" : "PDF"}{" "}
        <input name="file" type="file" accept="application/pdf,.pdf" required disabled={blocked} />
      </label>
      <button disabled={blocked}>
        {pending || locked ? "Uploading…" : revisionFor ? "Upload revision" : "Upload PDF"}
      </button>
      {held && (
        <p role="status">
          Check the list before uploading another document.{" "}
          <button type="button" className="secondary" onClick={() => setHeld(false)}>
            Upload another
          </button>
        </p>
      )}
      {result.notice && (
        <p role="status" className="banner warning">
          {result.notice}
        </p>
      )}
      {result.error && <p role="alert">{result.error}</p>}
    </form>
  );
}

function duplicateNotice(version: number) {
  return (
    `This PDF is identical to v${version}, the current version, so no new version was created. ` +
    "Upload the revised PDF to start a re-extraction."
  );
}

const uploadReceiptUnavailable =
  "Upload receipt unavailable. Check the refreshed status before trying again.";
