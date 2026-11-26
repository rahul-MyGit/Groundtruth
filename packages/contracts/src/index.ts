import { z } from "zod";

import { documentTypes, fieldTypes } from "./catalogue.js";
export { catalogue, documentTypes, fieldTypes } from "./catalogue.js";

export const uploadFields = z.object({ type: z.enum(documentTypes), title: z.string().trim().optional() });
export const revisionFields = z.strictObject({}).optional();
const versionNumber = z.int().positive().max(2_147_483_647);
export const retryFields = z.strictObject({ version: versionNumber });
export const versionQuery = z.strictObject({ version: z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(versionNumber).optional() });
export type UploadFields = z.infer<typeof uploadFields>;
export const progress = z.object({
  version: z.number(),
  pending: z.number(), approved: z.number(), corrected: z.number(), carriedOver: z.number(),
  changedPending: z.number(), unchangedUnreviewed: z.number(),
});

export const reviewInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve"), expectedRevision: z.int().nonnegative().optional() }),
  z.strictObject({ action: z.literal("correct"), value: z.string().trim().min(1), note: z.string().trim().optional(),
    expectedRevision: z.int().nonnegative().optional() }),
]);
export type ReviewInput = z.infer<typeof reviewInput>;
export const valueId = z.uuid();

export const documentList = z.object({
  items: z.array(z.object({
    documentId: z.string(),
    type: z.enum(documentTypes),
    title: z.string(),
    currentVersion: z.number(),
    status: z.enum(["queued", "extracting", "extracted", "failed"]),
    progress,
    error: z.object({ code: z.string(), message: z.string() }).nullable(),
  })),
});

export type DocumentList = z.infer<typeof documentList>;

const gap = z.object({ code: z.string(), reason: z.string() }).nullable();
const review = z.object({
  id: z.uuid(), revision: z.int(), action: z.enum(["approve", "correct"]), correctedValue: z.string().nullable(), currency: z.string().nullable(),
  note: z.string().nullable(), origin: z.enum(["human", "carried_over"]), sourceReviewId: z.uuid().nullable(),
  decidedAt: z.iso.datetime(),
});
const observation = z.object({
  value: z.string().nullable(), currency: z.string().nullable(),
  effectiveValue: z.string().nullable(), effectiveCurrency: z.string().nullable(), quote: z.string().nullable(),
  gap, review: review.nullable(),
});
export const field = observation.extend({
  id: z.uuid(), field: z.string(), type: z.enum(fieldTypes), reviews: z.array(review),
  bucket: z.enum(["pending", "approved", "corrected", "carriedOver"]),
  change: z.object({ status: z.enum(["new", "changed", "unchanged"]), reason: z.string() }),
  previous: observation.extend({ version: versionNumber }).nullable(),
});
export const reviewResult = z.object({ field, progress });
export type Field = z.infer<typeof field>;
export type Review = z.infer<typeof review>;
export type ReviewResult = z.infer<typeof reviewResult>;

export const documentDetail = documentList.shape.items.element.extend({
  version: versionNumber,
  versionId: z.uuid(),
  isCurrent: z.boolean(),
  lastExtractedVersion: versionNumber.nullable(),
  baselineVersion: versionNumber.nullable(),
  versions: z.array(z.object({ version: versionNumber, status: documentList.shape.items.element.shape.status, isCurrent: z.boolean() })),
  values: z.array(field),
  runs: z.array(z.object({
    runId: z.uuid(), runNo: z.int(), status: documentList.shape.items.element.shape.status, attempt: z.int(),
    errorCode: z.string().nullable(), errorMessage: z.string().nullable(),
  })),
  calls: z.array(z.looseObject({ runId: z.string(), attempt: z.number(), model: z.string(), outcome: z.string() })),
});

export type DocumentDetail = z.infer<typeof documentDetail>;
