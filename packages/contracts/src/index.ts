import { z } from "zod";
import { documentTypes, fieldTypes } from "./catalogue.js";

export { catalogue, documentTypes, fieldTypes } from "./catalogue.js";

// Shared building blocks

const versionNumber = z.int().positive().max(2_147_483_647);

export const documentStatus = z.enum(["queued", "extracting", "extracted", "failed"]);
export type DocumentStatus = z.infer<typeof documentStatus>;

export const progress = z.object({
  version: z.number(),
  pending: z.number(),
  approved: z.number(),
  corrected: z.number(),
  carriedOver: z.number(),
  changedPending: z.number(),
  unchangedUnreviewed: z.number(),
});

// Requests

export const uploadFields = z.object({
  type: z.enum(documentTypes),
  title: z.string().trim().optional(),
});
export type UploadFields = z.infer<typeof uploadFields>;

export const revisionFields = z.strictObject({}).optional();

export const retryFields = z.strictObject({ version: versionNumber });

export const versionQuery = z.strictObject({
  version: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .pipe(versionNumber)
    .optional(),
});

export const valueId = z.uuid();

const expectedRevision = z.int().nonnegative().optional();
export const reviewInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve"), expectedRevision }),
  z.strictObject({
    action: z.literal("correct"),
    value: z.string().trim().min(1),
    note: z.string().trim().optional(),
    expectedRevision,
  }),
]);
export type ReviewInput = z.infer<typeof reviewInput>;

// Responses

export const uploadReceipt = z.object({
  documentId: z.string(),
  version: versionNumber,
  versionId: z.uuid(),
  currentVersion: versionNumber,
  runId: z.uuid(),
  status: documentStatus,
  deduplicated: z.boolean(),
});
export type UploadReceipt = z.infer<typeof uploadReceipt>;

const documentSummary = z.object({
  documentId: z.string(),
  type: z.enum(documentTypes),
  title: z.string(),
  currentVersion: z.number(),
  status: documentStatus,
  progress,
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const documentList = z.object({ items: z.array(documentSummary) });
export type DocumentList = z.infer<typeof documentList>;

const review = z.object({
  id: z.uuid(),
  revision: z.int(),
  action: z.enum(["approve", "correct"]),
  correctedValue: z.string().nullable(),
  currency: z.string().nullable(),
  note: z.string().nullable(),
  origin: z.enum(["human", "carried_over"]),
  sourceReviewId: z.uuid().nullable(),
  decidedAt: z.iso.datetime(),
});
export type Review = z.infer<typeof review>;

// One extracted value as the reviewer sees it: the model's value, the effective value after the
// latest correction, and either its quote or the reason it is a gap.
const observation = z.object({
  value: z.string().nullable(),
  currency: z.string().nullable(),
  effectiveValue: z.string().nullable(),
  effectiveCurrency: z.string().nullable(),
  quote: z.string().nullable(),
  gap: z.object({ code: z.string(), reason: z.string() }).nullable(),
  review: review.nullable(),
});

export const field = observation.extend({
  id: z.uuid(),
  field: z.string(),
  type: z.enum(fieldTypes),
  reviews: z.array(review),
  bucket: z.enum(["pending", "approved", "corrected", "carriedOver"]),
  change: z.object({ status: z.enum(["new", "changed", "unchanged"]), reason: z.string() }),
  previous: observation.extend({ version: versionNumber }).nullable(),
});
export type Field = z.infer<typeof field>;

export const reviewResult = z.object({ field, progress });
export type ReviewResult = z.infer<typeof reviewResult>;

export const documentDetail = documentSummary.extend({
  version: versionNumber,
  versionId: z.uuid(),
  isCurrent: z.boolean(),
  lastExtractedVersion: versionNumber.nullable(),
  baselineVersion: versionNumber.nullable(),
  versions: z.array(
    z.object({ version: versionNumber, status: documentStatus, isCurrent: z.boolean() }),
  ),
  values: z.array(field),
  runs: z.array(
    z.object({
      runId: z.uuid(),
      runNo: z.int(),
      status: documentStatus,
      attempt: z.int(),
      errorCode: z.string().nullable(),
      errorMessage: z.string().nullable(),
    }),
  ),
  calls: z.array(
    z.looseObject({
      runId: z.string(),
      attempt: z.number(),
      model: z.string(),
      outcome: z.string(),
    }),
  ),
});
export type DocumentDetail = z.infer<typeof documentDetail>;
