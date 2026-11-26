import { desc, eq } from "drizzle-orm";
import type { ReviewInput } from "@lomi/contracts";
import { countProgress, readValue } from "@lomi/core";
import { db, type Transaction } from "./client.js";
import { readFields } from "./fields.js";
import { documents, documentVersions as versions, extractedValues, reviews } from "./schema.js";

// Appends a review to a field of the current version. Reviews are never edited, so the history
// stays auditable; expectedRevision guards against two reviewers overwriting each other.
export function saveReview(valueId: string, input: ReviewInput) {
  return db.transaction(async tx => {
    const documentId = await findOwningDocument(tx, valueId);
    if (!documentId) return { kind: "not_found" } as const;
    await lockDocument(tx, documentId);

    const current = await readNewestVersion(tx, documentId);
    const [field] = await tx
      .select()
      .from(extractedValues)
      .where(eq(extractedValues.id, valueId))
      .for("update");
    // Value rows exist only for versions whose extraction has published.
    if (field.versionId !== current.id) return { kind: "read_only" } as const;

    const revision = await latestRevision(tx, valueId);
    if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
      return { kind: "conflict" } as const;
    }

    const corrected = input.action === "correct" ? readValue(field.fieldType, input.value) : null;
    if (corrected === undefined) return { kind: "invalid_value" } as const;
    await tx.insert(reviews).values({
      valueId,
      revision: revision + 1,
      action: input.action,
      correctedValue: corrected?.value ?? null,
      currency: corrected?.currency ?? null,
      note: input.action === "correct" ? input.note || null : null,
    });

    const fields = await readFields(tx, current.id);
    return {
      kind: "saved",
      field: fields.find(row => row.id === valueId)!,
      progress: countProgress(current.number, fields),
    } as const;
  });
}

async function findOwningDocument(tx: Transaction, valueId: string) {
  const [owner] = await tx
    .select({ documentId: versions.documentId })
    .from(extractedValues)
    .innerJoin(versions, eq(extractedValues.versionId, versions.id))
    .where(eq(extractedValues.id, valueId));
  return owner?.documentId;
}

async function lockDocument(tx: Transaction, documentId: string) {
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.id, documentId))
    .for("update");
}

async function readNewestVersion(tx: Transaction, documentId: string) {
  const [newest] = await tx
    .select({ id: versions.id, number: versions.number })
    .from(versions)
    .where(eq(versions.documentId, documentId))
    .orderBy(desc(versions.number))
    .limit(1);
  return newest;
}

async function latestRevision(tx: Transaction, valueId: string) {
  const [latest] = await tx
    .select({ revision: reviews.revision })
    .from(reviews)
    .where(eq(reviews.valueId, valueId))
    .orderBy(desc(reviews.revision))
    .limit(1);
  return latest?.revision ?? 0;
}
