import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { databaseUrl } from "./config.js";
import { documents, documentVersions as versions, extractionRuns as runs } from "./schema.js";

export const db = drizzle(databaseUrl);
const emptyProgress = { pending: 0, approved: 0, corrected: 0, carriedOver: 0, changedPending: 0, unchangedUnreviewed: 0 };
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
  return db.select({
    documentId: documents.id, type: documents.type, title: documents.title,
    versionId: current.versionId, currentVersion: current.currentVersion, status: current.status,
    errorCode: current.errorCode, errorMessage: current.errorMessage,
  }).from(documents)
    .innerJoinLateral(current, sql`true`).where(id === undefined ? undefined : eq(documents.id, id))
    .orderBy(desc(documents.createdAt), asc(documents.id));
}

function summary({ versionId: _id, errorCode, errorMessage, ...doc }: Awaited<ReturnType<typeof currentDocuments>>[number]) {
  const error = errorCode && errorMessage ? { code: errorCode, message: errorMessage } : null;
  return { ...doc, progress: { version: doc.currentVersion, ...emptyProgress }, error };
}

export async function listDocuments() {
  return (await currentDocuments()).map(summary);
}

export async function getDocument(id: string) {
  const [doc] = await currentDocuments(id);
  if (!doc) return null;
  const version = doc.currentVersion;
  return { ...summary(doc), version, versionId: doc.versionId, isCurrent: true, lastExtractedVersion: null,
    baselineVersion: null, versions: [{ version, status: doc.status }], values: [] };
}
