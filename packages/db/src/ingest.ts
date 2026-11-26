import { createHash, randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { UploadFields } from "@lomi/contracts";
import { db, publicStatus } from "./documents.js";
import { writeVersionPdf } from "./pdf.js";
import { documents, documentVersions as versions, extractionRuns as runs } from "./schema.js";

type Upload = UploadFields & { filename: string; bytes: Buffer };

type Revision = Pick<Upload, "filename" | "bytes">;
type Receipt = { documentId: string; version: number; versionId: string; currentVersion: number;
  runId: string; status: "queued" | "extracting" | "extracted" | "failed"; deduplicated: boolean };

export function ingest(input: Upload, documentId?: string, mode?: "seed"): Promise<Receipt>;
export function ingest(input: Revision, documentId: string): Promise<Receipt | null>;
export async function ingest(input: Upload | Revision, documentId: string = randomUUID(), mode?: "seed"): Promise<Receipt | null> {
  const { filename, bytes } = input;
  const sha256 = createHash("sha256").update(bytes).digest();
  return db.transaction(async tx => {
    if ("type" in input) {
      await tx.insert(documents).values({ id: documentId, type: input.type, title: input.title || filename }).onConflictDoNothing();
    }
    const [doc] = await tx.select({ id: documents.id }).from(documents)
      .where(eq(documents.id, documentId)).for("update");
    if (!doc) return null;
    const [current] = await tx.select({
      version: versions.number, versionId: versions.id, digest: versions.sha256,
      runId: runs.id, status: publicStatus,
    }).from(versions).innerJoin(runs, eq(runs.versionId, versions.id))
      .where(eq(versions.documentId, documentId)).orderBy(desc(versions.number), desc(runs.runNo)).limit(1);
    if (current && (mode === "seed" || current.digest.equals(sha256))) {
      const { version, versionId, runId, status } = current;
      return { documentId, version, versionId, runId, status, currentVersion: version, deduplicated: true };
    }
    const version = (current?.version ?? 0) + 1;
    const versionId = await writeVersionPdf(tx, { documentId, number: version, filename, pdfBytes: bytes, sha256 });
    const [run] = await tx.insert(runs).values({ versionId, status: "pending", runNo: 1 }).returning({ id: runs.id });
    return { documentId, version, versionId, currentVersion: version, runId: run.id, status: "queued", deduplicated: false };
  });
}
