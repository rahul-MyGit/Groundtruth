import { desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Field, Review } from "@lomi/contracts";
import { reviewBucket } from "@lomi/core";
import { db } from "./client.js";
import { documentVersions as versions, extractedValues, reviews } from "./schema.js";

type Reader = Pick<typeof db, "select">;
type ValueRow = typeof extractedValues.$inferSelect;
type ReviewRow = typeof reviews.$inferSelect;

// A lateral subquery for the newest review of the given value.
export function latestReview(valueId: typeof extractedValues.id) {
  return db
    .select()
    .from(reviews)
    .where(eq(reviews.valueId, valueId))
    .orderBy(desc(reviews.revision))
    .limit(1)
    .as("latest_review");
}

// Every field of a version, each with its review history and the value it was compared against.
export async function readFields(reader: Reader, versionId: string): Promise<Field[]> {
  const previousValues = alias(extractedValues, "prior_value");
  const rows = await reader
    .select({
      current: extractedValues,
      previous: previousValues,
      previousVersion: versions.number,
    })
    .from(extractedValues)
    .leftJoin(previousValues, eq(extractedValues.previousValueId, previousValues.id))
    .leftJoin(versions, eq(versions.id, previousValues.versionId))
    .where(eq(extractedValues.versionId, versionId))
    .orderBy(extractedValues.fieldKey);
  if (!rows.length) return [];

  const valueIds = rows.flatMap(row =>
    row.previous ? [row.current.id, row.previous.id] : [row.current.id],
  );
  const historyOf = await readReviewHistories(reader, valueIds);

  return rows.map(({ current, previous, previousVersion }) => {
    const history = historyOf(current.id);
    const review = history.at(-1) ?? null;
    return {
      id: current.id,
      field: current.fieldKey,
      type: current.fieldType,
      ...valueView(current, review),
      reviews: history,
      bucket: reviewBucket(review),
      change: { status: current.changeStatus, reason: current.changeReason },
      previous:
        previous && previousVersion !== null
          ? {
              version: previousVersion,
              ...valueView(previous, historyOf(previous.id).at(-1) ?? null),
            }
          : null,
    };
  });
}

// Loads the reviews of all given values at once, oldest first, grouped by value.
async function readReviewHistories(reader: Reader, valueIds: string[]) {
  const rows = await reader
    .select()
    .from(reviews)
    .where(inArray(reviews.valueId, valueIds))
    .orderBy(reviews.revision);
  const byValue = new Map<string, Review[]>();
  for (const row of rows) {
    const history = byValue.get(row.valueId) ?? [];
    history.push(reviewView(row));
    byValue.set(row.valueId, history);
  }
  return (valueId: string) => byValue.get(valueId) ?? [];
}

// A correction overrides the extracted value; an approval keeps it.
function valueView(row: ValueRow, review: Review | null) {
  return {
    value: row.value,
    currency: row.currency,
    effectiveValue: review?.correctedValue ?? row.value,
    effectiveCurrency: review?.correctedValue ? review.currency : row.currency,
    quote: row.quote,
    gap: row.gapCode && row.gapReason ? { code: row.gapCode, reason: row.gapReason } : null,
    review,
  };
}

function reviewView(row: ReviewRow): Review {
  return {
    id: row.id,
    revision: row.revision,
    action: row.action,
    correctedValue: row.correctedValue,
    currency: row.currency,
    note: row.note,
    origin: row.sourceReviewId ? "carried_over" : "human",
    sourceReviewId: row.sourceReviewId,
    decidedAt: row.decidedAt.toISOString(),
  };
}
