import { and, desc, eq, lt, sql } from "drizzle-orm";
import { db } from "./documents.js";
import { liveClaim } from "./runs.js";
import { documents, documentVersions as versions, extractedValues, extractionRuns as runs, llmCalls, parsedText } from "./schema.js";

export type Audit = typeof llmCalls.$inferInsert;
type Field = Pick<typeof extractedValues.$inferInsert, "fieldKey" | "fieldType" | "value" | "quote" | "gapCode" | "gapReason">;

export async function extractionInput(versionId: string) {
  const [row] = await db.select({ documentId: documents.id, type: documents.type, bytes: versions.pdfBytes })
    .from(versions).innerJoin(documents, eq(documents.id, versions.documentId)).where(eq(versions.id, versionId));
  return row;
}

export function publish(documentId: string, versionId: string, rawText: string, fields: Field[], audit: Audit, parserBuild: string) {
  return db.transaction(async tx => {
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId)).for("update");
    const fence = and(liveClaim(audit.runId, audit.attempt), eq(runs.versionId, versionId));
    const [owner] = await tx.select({ id: runs.id }).from(runs).where(fence).for("update");
    if (!owner) return;
    const [version] = await tx.select({ number: versions.number }).from(versions)
      .where(and(eq(versions.id, versionId), eq(versions.documentId, documentId)));
    if (!version) throw new Error("Run version does not belong to the document.");
    const [baseline] = await tx.select({ id: versions.id }).from(versions)
      .innerJoin(runs, and(eq(runs.versionId, versions.id), eq(runs.status, "succeeded")))
      .where(and(eq(versions.documentId, documentId), lt(versions.number, version.number)))
      .orderBy(desc(versions.number)).limit(1);
    if (baseline) {
      await tx.update(versions).set({ baselineVersionId: baseline.id }).where(eq(versions.id, versionId));
    }
    await tx.insert(parsedText).values({ versionId, rawText, parserBuild, normalizerVersion: "1" });
    await tx.insert(extractedValues).values(fields.map(field => ({ ...field, runId: audit.runId, versionId,
      changeStatus: "new", changeReason: "First extraction." })));
    await tx.insert(llmCalls).values(audit);
    const changed = await tx.update(runs).set({ status: "succeeded", leaseUntil: null, finishedAt: sql`clock_timestamp()` })
      .where(fence).returning({ id: runs.id });
    if (!changed.length) throw new Error("Lease expired before publication.");
  });
}
