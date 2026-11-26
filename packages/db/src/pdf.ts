import { eq } from "drizzle-orm";
import { db, type Transaction } from "./client.js";
import { documentVersions as versions } from "./schema.js";

export async function writeVersionPdf(tx: Transaction, version: typeof versions.$inferInsert) {
  const [row] = await tx.insert(versions).values(version).returning({ id: versions.id });
  return row.id;
}

export async function readVersionPdf(versionId: string) {
  const [row] = await db
    .select({ bytes: versions.pdfBytes })
    .from(versions)
    .where(eq(versions.id, versionId));
  return row?.bytes;
}
