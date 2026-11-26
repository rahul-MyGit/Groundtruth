import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { UploadFields } from "@lomi/contracts";
import { db, publicStatus } from "./documents.js";
import { writeVersionPdf } from "./pdf.js";
import { documents, documentVersions as versions, extractionRuns as runs } from "./schema.js";

type Upload = UploadFields & { filename: string; bytes: Buffer };

export async function ingest(input: Upload, documentId: string = randomUUID(), mode: "upload" | "seed" = "upload") {
  const { type, title, filename, bytes } = input;
  const sha256 = createHash("sha256").update(bytes).digest();
  return db.transaction(async tx => {
    await tx.insert(documents).values({ id: documentId, type, title: title || filename }).onConflictDoNothing();
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId)).for("update");
    const [current] = await tx.select({
      version: versions.number, versionId: versions.id, digest: versions.sha256,
      runId: runs.id, status: publicStatus,
    }).from(versions).innerJoin(runs, eq(runs.versionId, versions.id))
      .where(eq(versions.documentId, documentId)).orderBy(desc(versions.number), desc(runs.runNo)).limit(1);
    if (current && (mode === "seed" || current.digest.equals(sha256))) {
      const { version, versionId, runId, status } = current;
      return { documentId, version, versionId, runId, status, currentVersion: version, deduplicated: true };
    }
    if (current) {
      await tx.update(runs).set({ status: "superseded", finishedAt: sql`now()`, leaseUntil: null })
        .where(and(eq(runs.id, current.runId), inArray(runs.status, ["pending", "processing"])));
    }
    const version = (current?.version ?? 0) + 1;
    const versionId = await writeVersionPdf(tx, { documentId, number: version, filename, pdfBytes: bytes, sha256 });
    const [run] = await tx.insert(runs).values({ versionId, status: "pending", runNo: 1 }).returning({ id: runs.id });
    return { documentId, version, versionId, currentVersion: version, runId: run.id, status: "queued", deduplicated: false };
  });
}
