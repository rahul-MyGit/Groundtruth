import { z } from "zod";
import expectedFields from "../../../fixtures/expected-fields.json" with { type: "json" };

type DocumentType = keyof typeof expectedFields;
export const documentTypes = Object.keys(expectedFields) as [DocumentType, ...DocumentType[]];
export const fieldTypes = ["string", "date", "money", "number", "percent"] as const;
export const catalogue = z
  .record(
    z.enum(documentTypes),
    z.array(
      z.object({
        field: z.string(),
        type: z.enum(fieldTypes),
      }),
    ),
  )
  .parse(expectedFields);
