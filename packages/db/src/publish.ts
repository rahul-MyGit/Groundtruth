import { and, desc, eq, lt, sql } from "drizzle-orm";
import { catalogue } from "@lomi/contracts";
import { compareField, findBounded, normalize } from "@lomi/core";
import { latestReview } from "./fields.js";
import { db } from "./documents.js";
import { liveClaim } from "./runs.js";
import { documents, documentVersions as versions, extractedValues, extractionRuns as runs, llmCalls, parsedText, reviews } from "./schema.js";

export type Audit = typeof llmCalls.$inferInsert;
type Field = Pick<typeof extractedValues.$inferInsert, "fieldKey" | "fieldType" | "value" | "currency" | "quote" | "gapCode" | "gapReason">;

export async function extractionInput(versionId: string) {
  const [row] = await db.select({ documentId: documents.id, type: documents.type, bytes: versions.pdfBytes })
    .from(versions).innerJoin(documents, eq(documents.id, versions.documentId)).where(eq(versions.id, versionId));
  return row;
}

export function publish(documentId: string, versionId: string, rawText: string, fields: Field[], audit: Audit, parserBuild: string) {
  return db.transaction(async tx => {
    const [document] = await tx.select({ type: documents.type }).from(documents)
      .where(eq(documents.id, documentId)).for("update");
    const fence = and(liveClaim(audit.runId, audit.attempt), eq(runs.versionId, versionId));
    const [owner] = await tx.select({ id: runs.id }).from(runs).where(fence).for("update");
    if (!owner) return;
    const [version] = await tx.select({ number: versions.number }).from(versions)
      .where(and(eq(versions.id, versionId), eq(versions.documentId, documentId)));
    if (!document || !version) throw new Error("Run version does not belong to the document.");
    const normalizedText = normalize(rawText);
    const expected = new Map(catalogue[document.type].map(field => [field.field, field.type]));
    if (fields.length !== expected.size || new Set(fields.map(field => field.fieldKey)).size !== expected.size ||
        fields.some(field => expected.get(field.fieldKey) !== field.fieldType ||
          (field.value != null && (!field.quote || !findBounded(normalizedText, field.quote, false))))) {
      throw new Error("Publication requires one grounded observation per expected field.");
    }
    const [baseline] = await tx.select({ id: versions.id }).from(versions)
      .innerJoin(runs, and(eq(runs.versionId, versions.id), eq(runs.status, "succeeded")))
      .where(and(eq(versions.documentId, documentId), lt(versions.number, version.number)))
      .orderBy(desc(versions.number)).limit(1);
    const latest = latestReview(extractedValues.id);
    const previous = baseline ? await tx.select({
      field: extractedValues, reviewId: latest.id, action: latest.action, correctedValue: latest.correctedValue,
      currency: latest.currency, note: latest.note, decidedAt: latest.decidedAt,
    }).from(extractedValues)
      .leftJoinLateral(latest, sql`true`).where(eq(extractedValues.versionId, baseline.id)) : [];
    const byKey = new Map(previous.map(row => [row.field.fieldKey, row]));
    if (baseline) await tx.update(versions).set({ baselineVersionId: baseline.id }).where(eq(versions.id, versionId));
    await tx.insert(parsedText).values({ versionId, rawText, parserBuild, normalizerVersion: "1" });
    const inserted = await tx.insert(extractedValues).values(fields.map(field => {
      const prior = byKey.get(field.fieldKey)?.field;
      const change = compareField(prior, { value: field.value ?? null, currency: field.currency ?? null, quote: field.quote ?? null }, normalizedText);
      return { ...field, runId: audit.runId, versionId, previousValueId: prior?.id,
        changeStatus: change.status, changeReason: change.reason };
    })).returning({ id: extractedValues.id, fieldKey: extractedValues.fieldKey, changeStatus: extractedValues.changeStatus });
    const copies = inserted.flatMap(field => {
      const prior = byKey.get(field.fieldKey);
      if (field.changeStatus !== "unchanged" || !prior?.reviewId || !prior.action || !prior.decidedAt) return [];
      return [{ valueId: field.id, revision: 1, action: prior.action, correctedValue: prior.correctedValue,
        currency: prior.currency, note: prior.note, decidedAt: prior.decidedAt, sourceReviewId: prior.reviewId }];
    });
    if (copies.length) await tx.insert(reviews).values(copies);
    await tx.insert(llmCalls).values(audit);
    const changed = await tx.update(runs).set({ status: "succeeded", leaseUntil: null, finishedAt: sql`clock_timestamp()` })
      .where(fence).returning({ id: runs.id });
    if (!changed.length) throw new Error("Lease expired before publication.");
  });
}
