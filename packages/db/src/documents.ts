import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { countProgress } from "@lomi/core";
import { latestReview, readFields } from "./fields.js";
import { databaseUrl } from "./config.js";
import { documents, documentVersions as versions, extractionRuns as runs, extractedValues, llmCalls } from "./schema.js";

export const db = drizzle(databaseUrl);
export const publicStatus = sql<"queued" | "extracting" | "extracted" | "failed">`case
  when ${runs.status} = 'processing' and ${runs.leaseUntil} > now() then 'extracting'
  when ${runs.status} = 'succeeded' then 'extracted' when ${runs.status} = 'failed' then 'failed'
  else 'queued' end`;

function currentDocuments(id?: string) {
  const current = db.select({
    versionId: versions.id, currentVersion: versions.number, status: publicStatus.as("status"),
    errorCode: runs.errorCode, errorMessage: runs.errorMessage,
  }).from(versions)
    .innerJoin(runs, eq(runs.versionId, versions.id)).where(eq(versions.documentId, documents.id))
    .orderBy(desc(versions.number), desc(runs.runNo)).limit(1).as("current");
  const latest = latestReview(extractedValues.id);
  const fields = db.select({
    items: sql<Parameters<typeof countProgress>[1]>`coalesce(json_agg(json_build_object(
      'change', json_build_object('status', ${extractedValues.changeStatus}),
      'review', case when ${latest.id} is not null then json_build_object(
        'action', ${latest.action}, 'sourceReviewId', ${latest.sourceReviewId}) end
    )), '[]'::json)`.as("items"),
  }).from(extractedValues).leftJoinLateral(latest, sql`true`)
    .where(eq(extractedValues.versionId, current.versionId)).as("progress_fields");
  return db.select({
    fields: fields.items,
    documentId: documents.id, type: documents.type, title: documents.title,
    currentVersion: current.currentVersion, status: current.status,
    errorCode: current.errorCode, errorMessage: current.errorMessage,
  }).from(documents)
    .innerJoinLateral(current, sql`true`).innerJoinLateral(fields, sql`true`).where(id === undefined ? undefined : eq(documents.id, id))
    .orderBy(desc(documents.createdAt), asc(documents.id));
}

function runError(errorCode: string | null, errorMessage: string | null) {
  return errorCode && errorMessage ? { code: errorCode, message: errorMessage } : null;
}

function summary({ fields, errorCode, errorMessage, ...doc }: Awaited<ReturnType<typeof currentDocuments>>[number]) {
  return { ...doc, progress: countProgress(doc.currentVersion, fields), error: runError(errorCode, errorMessage) };
}

export async function listDocuments() {
  return (await currentDocuments()).map(summary);
}

export async function getProgress(id: string) {
  const [doc] = await currentDocuments(id);
  return doc ? countProgress(doc.currentVersion, doc.fields) : null;
}

export async function getDocument(id: string, requestedVersion?: number) {
  return db.transaction(async tx => {
    const [doc] = await tx.select({ documentId: documents.id, title: documents.title, type: documents.type })
      .from(documents).where(eq(documents.id, id));
    if (!doc) return null;
    const latestRun = db.select({
      status: publicStatus.as("status"), errorCode: runs.errorCode, errorMessage: runs.errorMessage,
    }).from(runs).where(eq(runs.versionId, versions.id)).orderBy(desc(runs.runNo)).limit(1).as("latest_run");
    const history = await tx.select({
      version: versions.number, versionId: versions.id, baselineId: versions.baselineVersionId,
      status: latestRun.status, errorCode: latestRun.errorCode, errorMessage: latestRun.errorMessage,
    }).from(versions).innerJoinLateral(latestRun, sql`true`).where(eq(versions.documentId, id))
      .orderBy(desc(versions.number));
    const currentVersion = history[0]?.version;
    const selected = history.find(row => row.version === (requestedVersion ?? currentVersion));
    if (!selected || currentVersion === undefined) return null;
    const { version, versionId, status, errorCode, errorMessage } = selected;
    const values = await readFields(tx, versionId);
    const attempts = await tx.select({
      runId: runs.id, runNo: runs.runNo, status: publicStatus, attempt: runs.attempt,
      errorCode: runs.errorCode, errorMessage: runs.errorMessage,
    }).from(runs).where(eq(runs.versionId, versionId)).orderBy(runs.runNo);
    const calls = await tx.select({
      id: llmCalls.id, runId: llmCalls.runId, attempt: llmCalls.attempt, provider: llmCalls.provider,
      model: llmCalls.model, promptVersion: llmCalls.promptVersion, httpStatus: llmCalls.httpStatus,
      providerRequestId: llmCalls.providerRequestId, outcome: llmCalls.outcome,
      startedAt: llmCalls.startedAt, finishedAt: llmCalls.finishedAt, usage: llmCalls.usage,
    }).from(llmCalls).innerJoin(runs, eq(runs.id, llmCalls.runId))
      .where(eq(runs.versionId, versionId)).orderBy(runs.runNo, llmCalls.attempt);
    const isCurrent = version === currentVersion;
    return { ...doc, currentVersion, status, error: runError(errorCode, errorMessage),
      progress: countProgress(version, values), version, versionId, isCurrent,
      lastExtractedVersion: history.find(row => row.status === "extracted")?.version ?? null,
      baselineVersion: history.find(row => row.versionId === selected.baselineId)?.version ?? null,
      versions: history.map(row => ({ version: row.version, status: row.status, isCurrent: row.version === currentVersion })),
      values, calls, runs: attempts };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
