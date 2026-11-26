import { z } from "zod";

import { documentTypes } from "./catalogue.js";
export { catalogue, documentTypes } from "./catalogue.js";

export const uploadFields = z.object({ type: z.enum(documentTypes), title: z.string().trim().optional() });
export const revisionFields = z.strictObject({}).optional();
const versionNumber = z.int().positive().max(2_147_483_647);
export const retryFields = z.strictObject({ version: versionNumber });
export const versionQuery = z.strictObject({ version: z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(versionNumber).optional() });
export type UploadFields = z.infer<typeof uploadFields>;
const progress = z.object({
  version: z.number(),
  pending: z.number(), approved: z.number(), corrected: z.number(), carriedOver: z.number(),
  changedPending: z.number(), unchangedUnreviewed: z.number(),
});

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

export const fieldTypes = ["string", "date", "money", "number", "percent"] as const;

export const documentDetail = documentList.shape.items.element.extend({
  version: versionNumber,
  versionId: z.uuid(),
  isCurrent: z.boolean(),
  lastExtractedVersion: versionNumber.nullable(),
  baselineVersion: versionNumber.nullable(),
  versions: z.array(z.object({ version: versionNumber, status: documentList.shape.items.element.shape.status, isCurrent: z.boolean() })),
  values: z.array(z.object({ field: z.string(), type: z.enum(fieldTypes), value: z.string().nullable(),
    quote: z.string().nullable(), gap: z.object({ reason: z.string() }).nullable() })),
  runs: z.array(z.object({
    runId: z.uuid(), runNo: z.int(), status: documentList.shape.items.element.shape.status, attempt: z.int(),
    errorCode: z.string().nullable(), errorMessage: z.string().nullable(),
  })),
  calls: z.array(z.looseObject({ runId: z.string(), attempt: z.number(), model: z.string(), outcome: z.string() })),
});
