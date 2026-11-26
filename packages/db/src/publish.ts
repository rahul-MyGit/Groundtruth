import { and, desc, eq, lt, sql, type SQL } from "drizzle-orm";
import { catalogue } from "@lomi/contracts";
import { compareField, findBounded, normalize } from "@lomi/core";
import { latestReview } from "./fields.js";
import { db, type Transaction } from "./client.js";
import { liveClaim } from "./runs.js";
import {
  documents,
  documentVersions as versions,
  extractedValues,
  extractionRuns as runs,
  llmCalls,
  parsedText,
  reviews,
} from "./schema.js";

export type Audit = typeof llmCalls.$inferInsert;
type Field = Pick<
  typeof extractedValues.$inferInsert,
  "fieldKey" | "fieldType" | "value" | "currency" | "quote" | "gapCode" | "gapReason"
>;
type DocumentType = (typeof documents.$inferSelect)["type"];
type PreviousFields = Awaited<ReturnType<typeof readPreviousFields>>;
type InsertedValues = Awaited<ReturnType<typeof insertValues>>;

export async function extractionInput(versionId: string) {
  const [row] = await db
    .select({ documentId: documents.id, type: documents.type, bytes: versions.pdfBytes })
    .from(versions)
    .innerJoin(documents, eq(documents.id, versions.documentId))
    .where(eq(versions.id, versionId));
  return row;
}

// Saves one extraction atomically. Returns without writing if another attempt now owns the run.
export function publish(
  documentId: string,
  versionId: string,
  rawText: string,
  fields: Field[],
  audit: Audit,
  parserBuild: string,
) {
  return db.transaction(async tx => {
    const ownedRun = and(liveClaim(audit.runId, audit.attempt), eq(runs.versionId, versionId));
    const documentType = await lockDocument(tx, documentId);
    if (!(await lockOwnedRun(tx, ownedRun))) return;
    const versionNumber = await readVersionNumber(tx, documentId, versionId);
    if (!documentType || versionNumber === undefined) {
      throw new Error("Run version does not belong to the document.");
    }

    const normalizedText = normalize(rawText);
    assertGrounded(documentType, fields, normalizedText);
    const baselineId = await findBaseline(tx, documentId, versionNumber);
    const previous = await readPreviousFields(tx, baselineId);
    if (baselineId) {
      await tx
        .update(versions)
        .set({ baselineVersionId: baselineId })
        .where(eq(versions.id, versionId));
    }
    await tx.insert(parsedText).values({ versionId, rawText, parserBuild, normalizerVersion: "1" });
    const inserted = await insertValues(
      tx,
      versionId,
      audit.runId,
      fields,
      previous,
      normalizedText,
    );
    await copyCarriedReviews(tx, inserted, previous);
    await tx.insert(llmCalls).values(audit);
    await markSucceeded(tx, ownedRun);
  });
}

async function lockDocument(tx: Transaction, documentId: string) {
  const [document] = await tx
    .select({ type: documents.type })
    .from(documents)
    .where(eq(documents.id, documentId))
    .for("update");
  return document?.type;
}

async function lockOwnedRun(tx: Transaction, ownedRun: SQL | undefined) {
  const [owner] = await tx.select({ id: runs.id }).from(runs).where(ownedRun).for("update");
  return owner !== undefined;
}

async function readVersionNumber(tx: Transaction, documentId: string, versionId: string) {
  const [version] = await tx
    .select({ number: versions.number })
    .from(versions)
    .where(and(eq(versions.id, versionId), eq(versions.documentId, documentId)));
  return version?.number;
}

function assertGrounded(type: DocumentType, fields: Field[], normalizedText: string) {
  const expected = new Map(catalogue[type].map(field => [field.field, field.type]));
  const hasEachFieldOnce =
    fields.length === expected.size &&
    new Set(fields.map(field => field.fieldKey)).size === expected.size;
  const isGrounded = (field: Field) =>
    expected.get(field.fieldKey) === field.fieldType &&
    (field.value == null || (!!field.quote && !!findBounded(normalizedText, field.quote, false)));
  if (!hasEachFieldOnce || !fields.every(isGrounded)) {
    throw new Error("Publication requires one grounded observation per expected field.");
  }
}

// The most recent earlier version that extracted successfully.
async function findBaseline(tx: Transaction, documentId: string, versionNumber: number) {
  const [baseline] = await tx
    .select({ id: versions.id })
    .from(versions)
    .innerJoin(runs, and(eq(runs.versionId, versions.id), eq(runs.status, "succeeded")))
    .where(and(eq(versions.documentId, documentId), lt(versions.number, versionNumber)))
    .orderBy(desc(versions.number))
    .limit(1);
  return baseline?.id;
}

async function readPreviousFields(tx: Transaction, baselineId: string | undefined) {
  const latest = latestReview(extractedValues.id);
  const rows = baselineId
    ? await tx
        .select({
          field: extractedValues,
          reviewId: latest.id,
          action: latest.action,
          correctedValue: latest.correctedValue,
          currency: latest.currency,
          note: latest.note,
          decidedAt: latest.decidedAt,
        })
        .from(extractedValues)
        .leftJoinLateral(latest, sql`true`)
        .where(eq(extractedValues.versionId, baselineId))
    : [];
  return new Map(rows.map(row => [row.field.fieldKey, row]));
}

async function insertValues(
  tx: Transaction,
  versionId: string,
  runId: string,
  fields: Field[],
  previous: PreviousFields,
  normalizedText: string,
) {
  const rows = fields.map(field => {
    const prior = previous.get(field.fieldKey)?.field;
    const current = {
      value: field.value ?? null,
      currency: field.currency ?? null,
      quote: field.quote ?? null,
    };
    const change = compareField(prior, current, normalizedText);
    return {
      ...field,
      runId,
      versionId,
      previousValueId: prior?.id,
      changeStatus: change.status,
      changeReason: change.reason,
    };
  });
  return tx.insert(extractedValues).values(rows).returning({
    id: extractedValues.id,
    fieldKey: extractedValues.fieldKey,
    changeStatus: extractedValues.changeStatus,
  });
}

// An unchanged field inherits the latest decision on its previous value, linked by sourceReviewId.
async function copyCarriedReviews(
  tx: Transaction,
  inserted: InsertedValues,
  previous: PreviousFields,
) {
  const copies = inserted.flatMap(field => {
    const prior = previous.get(field.fieldKey);
    if (field.changeStatus !== "unchanged" || !prior?.reviewId || !prior.action || !prior.decidedAt)
      return [];
    return [
      {
        valueId: field.id,
        revision: 1,
        action: prior.action,
        correctedValue: prior.correctedValue,
        currency: prior.currency,
        note: prior.note,
        decidedAt: prior.decidedAt,
        sourceReviewId: prior.reviewId,
      },
    ];
  });
  if (copies.length) await tx.insert(reviews).values(copies);
}

async function markSucceeded(tx: Transaction, ownedRun: SQL | undefined) {
  const changed = await tx
    .update(runs)
    .set({ status: "succeeded", leaseUntil: null, finishedAt: sql`clock_timestamp()` })
    .where(ownedRun)
    .returning({ id: runs.id });
  if (!changed.length) throw new Error("Lease expired before publication.");
}
