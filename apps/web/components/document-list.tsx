"use client";

import { documentList, type DocumentList as List } from "@lomi/contracts";
import Link from "next/link";
import { documentPath, isActive } from "../lib/api";
import { useSnapshot } from "../lib/use-snapshot";
import { RetryButton } from "./retry-button";
import { UploadForm } from "./upload-form";

export function DocumentList({ initial }: { initial: List }) {
  const { data, stale, refresh, update } = useSnapshot(initial, "/documents", documentList,
    data => data.items.some(doc => isActive(doc.status)));
  return <main>
    <header className="page-heading">
      <h1>Documents</h1>
      <button className="secondary" onClick={() => void refresh()}>Refresh</button>
    </header>
    {stale && <p role="status">Could not refresh. Showing the last loaded status.</p>}
    <UploadForm onUpdated={update} />
    {data.items.length === 0 ? <p>No documents yet.</p> : <ul className="document-list">
      {data.items.map(doc => {
        const { approved, pending, corrected, carriedOver, changedPending } = doc.progress;
        const reviewed = approved + corrected + carriedOver;
        return <li key={doc.documentId}>
          <div className="document-row">
            <div>
              <Link href={documentPath(doc.documentId)}>{doc.title}</Link>
              <p className="muted">{doc.type.replaceAll("_", " ")} · v{doc.currentVersion}</p>
            </div>
            <div>
              <p className="status">{doc.status}</p>
              {doc.status === "extracted" && <p>{reviewed} of {reviewed + pending} reviewed
                {changedPending > 0 && ` · ${changedPending} changed to review`}</p>}
            </div>
          </div>
          {doc.error && <p role="status">{doc.error.message}</p>}
          {doc.status === "failed" && <RetryButton id={doc.documentId} version={doc.currentVersion} onUpdated={update} />}
        </li>;
      })}
    </ul>}
  </main>;
}
