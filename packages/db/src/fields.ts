import { desc, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Field, Review } from "@lomi/contracts";
import { reviewBucket } from "@lomi/core";
import { db } from "./documents.js";
import { documentVersions, extractedValues, reviews } from "./schema.js";

type Reader = Pick<typeof db, "select">;

export function latestReview(valueId: typeof extractedValues.id) {
  return db.select().from(reviews).where(eq(reviews.valueId, valueId))
    .orderBy(desc(reviews.revision)).limit(1).as("latest_review");
}

function reviewView(row: typeof reviews.$inferSelect): Review {
  return {
    id: row.id, revision: row.revision, action: row.action, correctedValue: row.correctedValue, currency: row.currency,
    note: row.note, origin: row.sourceReviewId ? "carried_over" : "human",
    sourceReviewId: row.sourceReviewId, decidedAt: row.decidedAt.toISOString(),
  };
}

function observation(row: typeof extractedValues.$inferSelect, review: Review | null) {
  return {
    value: row.value, currency: row.currency,
    effectiveValue: review?.correctedValue ?? row.value,
    effectiveCurrency: review?.correctedValue ? review.currency : row.currency, quote: row.quote,
    gap: row.gapCode && row.gapReason ? { code: row.gapCode, reason: row.gapReason } : null, review,
  };
}

export async function readFields(reader: Reader, versionId: string): Promise<Field[]> {
  const prior = alias(extractedValues, "prior_value");
  const rows = await reader.select({ field: extractedValues, previous: prior, previousVersion: documentVersions.number })
    .from(extractedValues)
    .leftJoin(prior, eq(extractedValues.previousValueId, prior.id))
    .leftJoin(documentVersions, eq(documentVersions.id, prior.versionId))
    .where(eq(extractedValues.versionId, versionId)).orderBy(extractedValues.fieldKey);
  if (!rows.length) return [];

  const decisions = await reader.select().from(reviews).where(or(
    inArray(reviews.valueId, rows.map(row => row.field.id)),
    inArray(reviews.valueId, rows.flatMap(row => row.previous ? [row.previous.id] : [])),
  )).orderBy(reviews.revision);
  const byValue = new Map<string, Review[]>();
  for (const decision of decisions) {
    const history = byValue.get(decision.valueId) ?? [];
    history.push(reviewView(decision));
    byValue.set(decision.valueId, history);
  }

  return rows.map(({ field, previous, previousVersion }) => {
    const history = byValue.get(field.id) ?? [];
    const review = history.at(-1) ?? null;
    return {
      id: field.id, field: field.fieldKey, type: field.fieldType,
      ...observation(field, review), reviews: history, bucket: reviewBucket(review),
      change: { status: field.changeStatus, reason: field.changeReason },
      previous: previous && previousVersion !== null ? {
        version: previousVersion, ...observation(previous, byValue.get(previous.id)?.at(-1) ?? null),
      } : null,
    };
  });
}
