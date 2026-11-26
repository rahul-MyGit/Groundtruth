import { desc, eq } from "drizzle-orm";
import type { ReviewInput } from "@lomi/contracts";
import { countProgress, readValue } from "@lomi/core";
import { db } from "./documents.js";
import { readFields } from "./fields.js";
import { documents, documentVersions as versions, extractedValues, reviews } from "./schema.js";

export function saveReview(valueId: string, input: ReviewInput) {
  return db.transaction(async tx => {
    const [owner] = await tx.select({ documentId: versions.documentId }).from(extractedValues)
      .innerJoin(versions, eq(extractedValues.versionId, versions.id)).where(eq(extractedValues.id, valueId));
    if (!owner) return { kind: "not_found" } as const;
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, owner.documentId)).for("update");

    const [current] = await tx.select({ id: versions.id, number: versions.number }).from(versions)
      .where(eq(versions.documentId, owner.documentId)).orderBy(desc(versions.number)).limit(1);
    const [field] = await tx.select().from(extractedValues).where(eq(extractedValues.id, valueId)).for("update");
    // A value row exists only after TX-Publish has committed.
    if (field.versionId !== current.id) return { kind: "read_only" } as const;

    const [latest] = await tx.select({ revision: reviews.revision }).from(reviews)
      .where(eq(reviews.valueId, valueId)).orderBy(desc(reviews.revision)).limit(1);
    const revision = latest?.revision ?? 0;
    if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
      return { kind: "conflict" } as const;
    }

    const corrected = input.action === "correct" ? readValue(field.fieldType, input.value) : null;
    if (corrected === undefined) return { kind: "invalid_value" } as const;
    await tx.insert(reviews).values({
      valueId, revision: revision + 1, action: input.action,
      correctedValue: corrected?.value ?? null, currency: corrected?.currency ?? null,
      note: input.action === "correct" ? input.note || null : null,
    });
    const fields = await readFields(tx, current.id);
    return { kind: "saved", field: fields.find(row => row.id === valueId)!, progress: countProgress(current.number, fields) } as const;
  });
}
