import { and, desc, eq, sql } from "drizzle-orm";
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

export function publish(documentId: string, versionId: string, rawText: string, fields: Field[], audit: Audit) {
  return db.transaction(async tx => {
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId)).for("update");
    const [current] = await tx.select({ id: versions.id }).from(versions).where(eq(versions.documentId, documentId))
      .orderBy(desc(versions.number)).limit(1);
    if (current?.id !== versionId) return;
    const fence = and(liveClaim(audit.runId, audit.attempt), eq(runs.versionId, versionId));
    const [owner] = await tx.select({ id: runs.id }).from(runs).where(fence).for("update");
    if (!owner) return;
    await tx.insert(parsedText).values({ versionId, rawText, parserBuild: "unpdf@2.2.3", normalizerVersion: "1" });
    await tx.insert(extractedValues).values(fields.map(field => ({ ...field, runId: audit.runId, versionId,
      changeStatus: "new", changeReason: "First extraction." })));
    await tx.insert(llmCalls).values(audit);
    const changed = await tx.update(runs).set({ status: "succeeded", leaseUntil: null, finishedAt: sql`clock_timestamp()` })
      .where(fence).returning({ id: runs.id });
    if (!changed.length) throw new Error("Lease expired before publication.");
  });
}
