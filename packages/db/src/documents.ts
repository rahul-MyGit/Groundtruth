import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { databaseUrl } from "./config.js";
import { documents, documentVersions as versions, extractionRuns as runs, extractedValues, llmCalls } from "./schema.js";

export const db = drizzle(databaseUrl);
const emptyProgress = { pending: 0, approved: 0, corrected: 0, carriedOver: 0, changedPending: 0, unchangedUnreviewed: 0 };
export const publicStatus = sql<"queued" | "extracting" | "extracted" | "failed">`case
  when ${runs.status} = 'processing' and ${runs.leaseUntil} > now() then 'extracting'
  when ${runs.status} = 'succeeded' then 'extracted' when ${runs.status} = 'failed' then 'failed'
  else 'queued' end`;

function currentDocuments(id?: string, reader: Pick<typeof db, "select"> = db) {
  const current = db.select({
    versionId: versions.id, currentVersion: versions.number, status: publicStatus.as("status"),
    errorCode: runs.errorCode, errorMessage: runs.errorMessage,
  }).from(versions)
    .innerJoin(runs, eq(runs.versionId, versions.id)).where(eq(versions.documentId, documents.id))
    .orderBy(desc(versions.number), desc(runs.runNo)).limit(1).as("current");
  return reader.select({
    pending: db.$count(extractedValues, eq(extractedValues.versionId, current.versionId)),
    documentId: documents.id, type: documents.type, title: documents.title,
    versionId: current.versionId, currentVersion: current.currentVersion, status: current.status,
    errorCode: current.errorCode, errorMessage: current.errorMessage,
  }).from(documents)
    .innerJoinLateral(current, sql`true`).where(id === undefined ? undefined : eq(documents.id, id))
    .orderBy(desc(documents.createdAt), asc(documents.id));
}

function summary({ versionId: _id, pending, errorCode, errorMessage, ...doc }: Awaited<ReturnType<typeof currentDocuments>>[number]) {
  const error = errorCode && errorMessage ? { code: errorCode, message: errorMessage } : null;
  return { ...doc, progress: { version: doc.currentVersion, ...emptyProgress, pending }, error };
}

export async function listDocuments() {
  return (await currentDocuments()).map(summary);
}

export async function getDocument(id: string, requestedVersion?: number) {
  return db.transaction(async tx => {
    const [doc] = await currentDocuments(id, tx);
    if (!doc) return null;
    const latestRun = db.select({
      status: publicStatus.as("status"), errorCode: runs.errorCode, errorMessage: runs.errorMessage,
    }).from(runs).where(eq(runs.versionId, versions.id)).orderBy(desc(runs.runNo)).limit(1).as("latest_run");
    const history = await tx.select({
      version: versions.number, versionId: versions.id, baselineId: versions.baselineVersionId,
      status: latestRun.status, errorCode: latestRun.errorCode, errorMessage: latestRun.errorMessage,
    }).from(versions).innerJoinLateral(latestRun, sql`true`).where(eq(versions.documentId, id))
      .orderBy(desc(versions.number));
    const selected = history.find(row => row.version === (requestedVersion ?? doc.currentVersion));
    if (!selected) return null;
    const { version, versionId, status, errorCode, errorMessage } = selected;
    const fields = await tx.select().from(extractedValues).where(eq(extractedValues.versionId, versionId));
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
    const values = fields.map(f => ({
      id: f.id, field: f.fieldKey, type: f.fieldType, value: f.value, effectiveValue: f.value, quote: f.quote,
      gap: f.value === null ? { code: f.gapCode, reason: f.gapReason } : null,
      change: { status: f.changeStatus, reason: f.changeReason }, previous: null, review: null, reviews: [], bucket: "pending",
    }));
    const isCurrent = version === doc.currentVersion;
    return { ...summary({ ...doc, versionId, status, errorCode, errorMessage, pending: values.length }),
      progress: { version, ...emptyProgress, pending: values.length }, version, versionId, isCurrent,
      lastExtractedVersion: history.find(row => row.status === "extracted")?.version ?? null,
      baselineVersion: history.find(row => row.versionId === selected.baselineId)?.version ?? null,
      versions: history.map(row => ({ version: row.version, status: row.status, isCurrent: row.version === doc.currentVersion })),
      values, calls, runs: attempts };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
