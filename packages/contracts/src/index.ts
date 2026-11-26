import { z } from "zod";

export const documentTypes = ["invoice", "lease", "market_report"] as const;

export const documentList = z.object({
  items: z.array(z.object({
    documentId: z.string(),
    type: z.enum(documentTypes),
    title: z.string(),
  })),
});

export type DocumentList = z.infer<typeof documentList>;
