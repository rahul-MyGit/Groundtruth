import { eq } from "drizzle-orm";
import { db } from "./documents.js";
import { documentVersions } from "./schema.js";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function writeVersionPdf(tx: Transaction, version: typeof documentVersions.$inferInsert) {
  const [row] = await tx.insert(documentVersions).values(version).returning({ id: documentVersions.id });
  return row.id;
}

export async function readVersionPdf(versionId: string) {
  const [row] = await db.select({ bytes: documentVersions.pdfBytes }).from(documentVersions).where(eq(documentVersions.id, versionId));
  return row?.bytes;
}
