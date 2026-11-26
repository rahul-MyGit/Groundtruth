"use client";

import { documentList, type DocumentList as List } from "@lomi/contracts";
import Link from "next/link";
import { documentPath, isActive } from "../lib/api";
import { statusLabel } from "../lib/format";
import { useLock } from "../lib/use-lock";
import { useSnapshot } from "../lib/use-snapshot";
import { RetryButton } from "./retry-button";
import { UploadForm } from "./upload-form";

export function DocumentList({ initial }: { initial: List }) {
  const { data, stale, refresh, update } = useSnapshot(initial, "/documents", documentList, data =>
    data.items.some(doc => isActive(doc.status)),
  );
  const { pending: refreshing, run: runRefresh } = useLock();
  return (
    <main>
      <header className="page-heading">
        <div>
          <h1>Documents</h1>
          <p className="muted">
            Upload a PDF, then review extracted values against their source quotes.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          disabled={refreshing}
          onClick={() => void runRefresh(refresh)}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      {stale && (
        <p role="status" className="banner warning">
          Could not refresh. Showing the last loaded status.
        </p>
      )}
      <UploadForm onUpdated={update} />
      {data.items.length === 0 ? (
        <p className="empty">No documents yet. Upload a PDF to get started.</p>
      ) : (
        <ul className="document-list">
          {data.items.map(doc => {
            const { approved, pending, corrected, carriedOver, changedPending } = doc.progress;
            const reviewed = approved + corrected + carriedOver;
            return (
              <li key={doc.documentId}>
                <div className="document-row">
                  <div>
                    <Link href={documentPath(doc.documentId)}>{doc.title}</Link>
                    <p className="muted">
                      {doc.type.replaceAll("_", " ")} · v{doc.currentVersion}
                    </p>
                  </div>
                  <div className="document-meta">
                    <p className={`status-chip status-${doc.status}`}>{statusLabel(doc.status)}</p>
                    {isActive(doc.status) && (
                      <p className="muted">
                        {statusLabel(doc.status)} — fields have not published yet
                      </p>
                    )}
                    {doc.status === "extracted" && (
                      <p>
                        {reviewed} of {reviewed + pending} reviewed
                        {changedPending > 0 && ` · ${changedPending} changed to review`}
                      </p>
                    )}
                  </div>
                </div>
                {doc.error && (
                  <p role="status" className="error-text">
                    {doc.error.message}
                  </p>
                )}
                {doc.status === "failed" && (
                  <RetryButton
                    id={doc.documentId}
                    version={doc.currentVersion}
                    onUpdated={update}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
