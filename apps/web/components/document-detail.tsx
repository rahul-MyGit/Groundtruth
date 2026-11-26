"use client";

import {
  documentDetail,
  type DocumentDetail as Detail,
  type Field,
  type ReviewResult,
} from "@lomi/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { documentPath, isActive, readApi } from "../lib/api";
import { statusLabel, versionHeadline } from "../lib/format";
import { useLock } from "../lib/use-lock";
import { useSnapshot } from "../lib/use-snapshot";
import { FieldCard } from "./field-card";
import { RetryButton } from "./retry-button";
import { UploadForm } from "./upload-form";

function priority(field: Field) {
  if (field.bucket !== "pending") return 3;
  if (field.change.status === "changed") return 0;
  return field.change.status === "new" ? 1 : 2;
}

function Fields({
  values,
  readOnly,
  onReview,
  showNew = false,
}: {
  values: Field[];
  readOnly: boolean;
  onReview?: (result?: ReviewResult) => Promise<void>;
  showNew?: boolean;
}) {
  return (
    <div className="fields">
      {[...values]
        .sort((left, right) => priority(left) - priority(right))
        .map(field => (
          <FieldCard
            key={field.id}
            field={field}
            readOnly={readOnly}
            onReview={onReview}
            showNew={showNew}
          />
        ))}
    </div>
  );
}

function LastExtracted({ id, version }: { id: string; version: number }) {
  const [older, setOlder] = useState<Detail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readApi(`/api${documentPath(id, version)}`, documentDetail, controller.signal)
      .then(setOlder)
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [id, version]);
  return (
    <section className="last-extracted">
      <h2>Last extracted version · v{version} · read-only</h2>
      {older ? (
        <Fields values={older.values} readOnly />
      ) : error ? (
        <Link href={documentPath(id, version)}>Open v{version} in history</Link>
      ) : (
        <p>Loading previous values…</p>
      )}
    </section>
  );
}

function historyNote(isCurrent: boolean, status: string) {
  if (isCurrent) return "";
  if (isActive(status)) return " · Read-only history · still extracting";
  return " · Previous version";
}

const callLabels: Record<string, string> = {
  id: "ID",
  runId: "Run ID",
  attempt: "Attempt",
  model: "Model",
  outcome: "Outcome",
  httpStatus: "HTTP status",
  providerRequestId: "Provider request ID",
  promptVersion: "Prompt version",
  provider: "Provider",
  startedAt: "Started",
  finishedAt: "Finished",
  usage: "Usage",
};

function callFields(call: Detail["calls"][number]) {
  const known = [
    "runId",
    "attempt",
    "model",
    "outcome",
    "httpStatus",
    "providerRequestId",
    "promptVersion",
    "provider",
    "startedAt",
    "finishedAt",
    "usage",
    "id",
  ] as const;
  const rows: [string, string][] = [];
  const seen = new Set<string>();
  for (const key of known) {
    const value = call[key];
    if (value === undefined || value === null || value === "") continue;
    seen.add(key);
    rows.push([
      callLabels[key] ?? key,
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    ]);
  }
  for (const [key, value] of Object.entries(call)) {
    if (seen.has(key) || value === undefined || value === null) continue;
    rows.push([
      callLabels[key] ?? key,
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    ]);
  }
  return rows;
}

export function DocumentDetail({
  initial,
  requestedVersion,
}: {
  initial: Detail;
  requestedVersion?: number;
}) {
  const { documentId: id } = initial;
  const router = useRouter();
  const {
    data: doc,
    stale,
    refresh,
    update,
  } = useSnapshot(initial, documentPath(id, requestedVersion), documentDetail, data =>
    isActive(data.status),
  );
  const { pending: refreshing, run: runRefresh } = useLock();
  const onReview = (result?: ReviewResult) =>
    update(data => {
      if (!result || result.progress.version !== data.version) return data;
      return {
        ...data,
        progress: result.progress,
        values: data.values.map(field => (field.id === result.field.id ? result.field : field)),
      };
    });
  const { progress } = doc;
  const showFields = doc.values.length > 0;
  const headline = versionHeadline(doc.version, doc.status, doc.error?.message);
  return (
    <main>
      <p className="crumb">
        <Link href="/">All documents</Link>
      </p>
      <header className="page-heading">
        <div>
          <h1>{doc.title}</h1>
          <p className="muted">{doc.type.replaceAll("_", " ")}</p>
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
      <nav className="versions" aria-label="Version history">
        {doc.versions.map(item => (
          <Link
            key={item.version}
            href={documentPath(id, item.isCurrent ? undefined : item.version)}
            aria-current={item.version === doc.version ? "page" : undefined}
          >
            v{item.version} · {statusLabel(item.status)}
            {item.isCurrent ? " · current" : " · read-only"}
          </Link>
        ))}
      </nav>

      {doc.isCurrent && (
        <UploadForm
          revisionFor={id}
          onUpdated={async () => {
            if (requestedVersion !== undefined) router.replace(documentPath(id));
            await update();
          }}
        />
      )}

      <section
        className={`version-status banner status-${doc.status}`}
        aria-label="Extraction status"
      >
        <p role="status">
          <strong>{headline}</strong>
          {historyNote(doc.isCurrent, doc.status)}
        </p>
        {doc.status === "failed" && doc.isCurrent && (
          <RetryButton id={id} version={doc.version} onUpdated={update} />
        )}
        {doc.status === "extracted" && (
          <p>
            {progress.pending} pending · {progress.approved} approved · {progress.corrected}{" "}
            corrected · {progress.carriedOver} carried over
            {progress.changedPending > 0 && ` · ${progress.changedPending} changed to review`}
          </p>
        )}
      </section>

      {doc.isCurrent && doc.status !== "extracted" && doc.lastExtractedVersion !== null && (
        <LastExtracted key={doc.lastExtractedVersion} id={id} version={doc.lastExtractedVersion} />
      )}
      {showFields ? (
        <Fields
          values={doc.values}
          readOnly={!doc.isCurrent}
          onReview={onReview}
          showNew={doc.baselineVersion !== null}
        />
      ) : doc.status === "failed" ? (
        <p className="empty">Extraction failed.{doc.isCurrent ? " Use Retry to try again." : ""}</p>
      ) : (
        doc.status !== "extracted" && (
          <p className="empty">Values will appear here after extraction finishes.</p>
        )
      )}

      <details className="history">
        <summary>Extraction history</summary>
        {doc.runs.length === 0 ? (
          <p className="muted">No extraction runs yet.</p>
        ) : (
          <ol className="run-list">
            {doc.runs.map(run => (
              <li key={run.runId}>
                <p>
                  <strong>Run {run.runNo}</strong> · {statusLabel(run.status)} · {run.attempt}{" "}
                  {run.attempt === 1 ? "claim" : "claims"}
                  {run.errorCode && ` · ${run.errorCode}`}
                </p>
                {run.errorMessage && <p className="error-text">{run.errorMessage}</p>}
                {doc.calls
                  .filter(call => call.runId === run.runId)
                  .map(call => (
                    <details key={String(call.runId) + call.attempt} className="call">
                      <summary>
                        Provider call · attempt {call.attempt} · {call.outcome}
                      </summary>
                      <dl>
                        {callFields(call).map(([key, value]) => (
                          <div key={key}>
                            <dt>{key}</dt>
                            <dd>
                              <pre>{value}</pre>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  ))}
              </li>
            ))}
          </ol>
        )}
      </details>
    </main>
  );
}
