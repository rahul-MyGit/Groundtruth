"use client";

import { documentDetail, type DocumentDetail as Detail, type Field, type ReviewResult } from "@lomi/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { documentPath, isActive, readApi } from "../lib/api";
import { useSnapshot } from "../lib/use-snapshot";
import { FieldCard } from "./field-card";
import { RetryButton } from "./retry-button";
import { UploadForm } from "./upload-form";

function priority(field: Field) {
  if (field.bucket !== "pending") return 3;
  if (field.change.status === "changed") return 0;
  return field.change.status === "new" ? 1 : 2;
}

function Fields({ values, readOnly, onReview }: {
  values: Field[]; readOnly: boolean; onReview?: (result?: ReviewResult) => Promise<void>;
}) {
  return <div className="fields">{[...values].sort((left, right) => priority(left) - priority(right)).map(field =>
    <FieldCard key={field.id} field={field} readOnly={readOnly} onReview={onReview} />)}</div>;
}

function LastExtracted({ id, version }: { id: string; version: number }) {
  const [older, setOlder] = useState<Detail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readApi(`/api${documentPath(id, version)}`, documentDetail, controller.signal).then(setOlder).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [id, version]);
  return <section>
    <h2>Last extracted version · v{version} · read-only</h2>
    {older ? <Fields values={older.values} readOnly /> :
      error ? <Link href={documentPath(id, version)}>Open v{version} in history</Link> : <p>Loading previous values…</p>}
  </section>;
}

export function DocumentDetail({ initial, requestedVersion }: { initial: Detail; requestedVersion?: number }) {
  const { documentId: id } = initial;
  const router = useRouter();
  const { data: doc, stale, refresh, update } = useSnapshot(initial, documentPath(id, requestedVersion),
    documentDetail, data => isActive(data.status));
  const onReview = (result?: ReviewResult) => update(data => {
    if (!result || result.progress.version !== data.version) return data;
    return {
      ...data, progress: result.progress,
      values: data.values.map(field => field.id === result.field.id ? result.field : field),
    };
  });
  const { progress } = doc;
  return <main>
    <Link href="/">All documents</Link>
    <header className="page-heading">
      <div><h1>{doc.title}</h1><p className="muted">{doc.type.replaceAll("_", " ")}</p></div>
      <button className="secondary" onClick={() => void refresh()}>Refresh</button>
    </header>
    {stale && <p role="status">Could not refresh. Showing the last loaded status.</p>}
    <nav className="versions" aria-label="Version history">
      {doc.versions.map(item => <Link key={item.version} href={documentPath(id, item.isCurrent ? undefined : item.version)}
        aria-current={item.version === doc.version ? "page" : undefined}>
        v{item.version} · {item.status}{item.isCurrent ? " · current" : " · read-only"}
      </Link>)}
    </nav>

    {doc.isCurrent && <UploadForm revisionFor={id} onUpdated={async () => {
      if (requestedVersion !== undefined) router.replace(documentPath(id));
      await update();
    }} />}

    <section className="version-status" aria-label="Extraction status">
      <p role="status"><strong>v{doc.version} {doc.status}</strong>{!doc.isCurrent && " · Read-only history · superseded"}
        {doc.error && ` · ${doc.error.message}`}</p>
      {doc.status === "failed" && doc.isCurrent && <RetryButton id={id} version={doc.version} onUpdated={update} />}
      {doc.status === "extracted" && <p>
        {progress.pending} pending · {progress.approved} approved · {progress.corrected} corrected · {progress.carriedOver} carried over
        {progress.changedPending > 0 && ` · ${progress.changedPending} changed to review`}
      </p>}
    </section>

    {doc.isCurrent && doc.status !== "extracted" && doc.lastExtractedVersion !== null &&
      <LastExtracted key={doc.lastExtractedVersion} id={id} version={doc.lastExtractedVersion} />}
    <Fields values={doc.values} readOnly={!doc.isCurrent} onReview={onReview} />

    <details>
      <summary>Extraction history</summary>
      <ul>{doc.runs.map(run => <li key={run.runId}>
        Run {run.runNo} · {run.status} · {run.attempt} claims {run.errorMessage}
      </li>)}</ul>
      {doc.calls.map(call => <details key={call.runId + call.attempt}>
        <summary>Provider call · attempt {call.attempt} · {call.outcome}</summary>
        <pre>{JSON.stringify(call, null, 2)}</pre>
      </details>)}
    </details>
  </main>;
}
