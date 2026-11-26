import { z } from "zod";

import { documentTypes } from "./catalogue.js";
export { catalogue, documentTypes } from "./catalogue.js";

export const uploadFields = z.object({ type: z.enum(documentTypes), title: z.string().trim().optional() });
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
  values: z.array(z.object({ field: z.string(), type: z.enum(fieldTypes), value: z.string().nullable(),
    quote: z.string().nullable(), gap: z.object({ reason: z.string() }).nullable() })),
  calls: z.array(z.looseObject({ runId: z.string(), attempt: z.number(), model: z.string(), outcome: z.string() })),
});
