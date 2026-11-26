import { asc, desc, eq, sql, type SQLWrapper } from "drizzle-orm";
import { countProgress } from "@lomi/core";
import { db, type Transaction } from "./client.js";
import { latestReview, readFields } from "./fields.js";
import { publicStatus } from "./run-status.js";
import {
  documents,
  documentVersions as versions,
  extractionRuns as runs,
  extractedValues,
  llmCalls,
} from "./schema.js";

type ProgressInputs = Parameters<typeof countProgress>[1];

export async function listDocuments() {
  const rows = await currentDocuments();
  return rows.map(toSummary);
}

export async function getProgress(documentId: string) {
  const [row] = await currentDocuments(documentId);
  return row ? countProgress(row.currentVersion, row.fields) : null;
}

// One version of a document, read in a single snapshot so the fields, runs and calls agree.
export function getDocument(documentId: string, requestedVersion?: number) {
  return db.transaction(
    async tx => {
      const [document] = await tx
        .select({ documentId: documents.id, title: documents.title, type: documents.type })
        .from(documents)
        .where(eq(documents.id, documentId));
      if (!document) return null;

      const history = await readVersionHistory(tx, documentId);
      const currentVersion = history[0]?.version;
      const selected = history.find(row => row.version === (requestedVersion ?? currentVersion));
      if (!selected || currentVersion === undefined) return null;

      const values = await readFields(tx, selected.versionId);
      return {
        ...document,
        currentVersion,
        status: selected.status,
        error: runError(selected.errorCode, selected.errorMessage),
        progress: countProgress(selected.version, values),
        version: selected.version,
        versionId: selected.versionId,
        isCurrent: selected.version === currentVersion,
        lastExtractedVersion: history.find(row => row.status === "extracted")?.version ?? null,
        baselineVersion:
          history.find(row => row.versionId === selected.baselineId)?.version ?? null,
        versions: history.map(row => ({
          version: row.version,
          status: row.status,
          isCurrent: row.version === currentVersion,
        })),
        values,
        calls: await readProviderCalls(tx, selected.versionId),
        runs: await readRuns(tx, selected.versionId),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// Every document with its current version's status and the inputs needed to count progress.
function currentDocuments(documentId?: string) {
  const current = currentVersionOf(documents.id);
  const progress = progressInputsFor(current.versionId);
  return db
    .select({
      documentId: documents.id,
      type: documents.type,
      title: documents.title,
      currentVersion: current.currentVersion,
      status: current.status,
      errorCode: current.errorCode,
      errorMessage: current.errorMessage,
      fields: progress.items,
    })
    .from(documents)
    .innerJoinLateral(current, sql`true`)
    .innerJoinLateral(progress, sql`true`)
    .where(documentId === undefined ? undefined : eq(documents.id, documentId))
    .orderBy(desc(documents.createdAt), asc(documents.id));
}

function currentVersionOf(documentId: SQLWrapper) {
  return db
    .select({
      versionId: versions.id,
      currentVersion: versions.number,
      status: publicStatus.as("status"),
      errorCode: runs.errorCode,
      errorMessage: runs.errorMessage,
    })
    .from(versions)
    .innerJoin(runs, eq(runs.versionId, versions.id))
    .where(eq(versions.documentId, documentId))
    .orderBy(desc(versions.number), desc(runs.runNo))
    .limit(1)
    .as("current");
}

// Each field's change status and latest review, aggregated into one JSON array per version.
function progressInputsFor(versionId: SQLWrapper) {
  const review = latestReview(extractedValues.id);
  return db
    .select({
      items: sql<ProgressInputs>`coalesce(json_agg(json_build_object(
        'change', json_build_object('status', ${extractedValues.changeStatus}),
        'review', case when ${review.id} is not null then json_build_object(
          'action', ${review.action},
          'sourceReviewId', ${review.sourceReviewId}
        ) end
      )), '[]'::json)`.as("items"),
    })
    .from(extractedValues)
    .leftJoinLateral(review, sql`true`)
    .where(eq(extractedValues.versionId, versionId))
    .as("progress_fields");
}

// All versions, newest first, each with the status of its latest run.
function readVersionHistory(tx: Transaction, documentId: string) {
  const latestRun = db
    .select({
      status: publicStatus.as("status"),
      errorCode: runs.errorCode,
      errorMessage: runs.errorMessage,
    })
    .from(runs)
    .where(eq(runs.versionId, versions.id))
    .orderBy(desc(runs.runNo))
    .limit(1)
    .as("latest_run");
  return tx
    .select({
      version: versions.number,
      versionId: versions.id,
      baselineId: versions.baselineVersionId,
      status: latestRun.status,
      errorCode: latestRun.errorCode,
      errorMessage: latestRun.errorMessage,
    })
    .from(versions)
    .innerJoinLateral(latestRun, sql`true`)
    .where(eq(versions.documentId, documentId))
    .orderBy(desc(versions.number));
}

function readRuns(tx: Transaction, versionId: string) {
  return tx
    .select({
      runId: runs.id,
      runNo: runs.runNo,
      status: publicStatus,
      attempt: runs.attempt,
      errorCode: runs.errorCode,
      errorMessage: runs.errorMessage,
    })
    .from(runs)
    .where(eq(runs.versionId, versionId))
    .orderBy(runs.runNo);
}

function readProviderCalls(tx: Transaction, versionId: string) {
  return tx
    .select({
      id: llmCalls.id,
      runId: llmCalls.runId,
      attempt: llmCalls.attempt,
      provider: llmCalls.provider,
      model: llmCalls.model,
      promptVersion: llmCalls.promptVersion,
      httpStatus: llmCalls.httpStatus,
      providerRequestId: llmCalls.providerRequestId,
      outcome: llmCalls.outcome,
      startedAt: llmCalls.startedAt,
      finishedAt: llmCalls.finishedAt,
      usage: llmCalls.usage,
    })
    .from(llmCalls)
    .innerJoin(runs, eq(runs.id, llmCalls.runId))
    .where(eq(runs.versionId, versionId))
    .orderBy(runs.runNo, llmCalls.attempt);
}

function toSummary({
  fields,
  errorCode,
  errorMessage,
  ...summary
}: Awaited<ReturnType<typeof currentDocuments>>[number]) {
  return {
    ...summary,
    progress: countProgress(summary.currentVersion, fields),
    error: runError(errorCode, errorMessage),
  };
}

function runError(errorCode: string | null, errorMessage: string | null) {
  return errorCode && errorMessage ? { code: errorCode, message: errorMessage } : null;
}
