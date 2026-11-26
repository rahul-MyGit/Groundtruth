import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { UploadFields, UploadReceipt } from "@lomi/contracts";
import { db, type Transaction } from "./client.js";
import { readCurrentVersion } from "./current-version.js";
import { writeVersionPdf } from "./pdf.js";
import { documents, extractionRuns as runs } from "./schema.js";

// Every upload saves the PDF and queues its extraction in one transaction, so the API can reply
// before any extraction work starts.

interface PdfFile {
  filename: string;
  bytes: Buffer;
}
type Upload = UploadFields & PdfFile;

// When to answer with the existing current version instead of creating a new one.
type ReusePolicy = "same_pdf" | "any_version";

// Creates the document if needed. Re-uploading the current version's PDF reuses that version.
export function uploadDocument(upload: Upload, documentId: string = randomUUID()) {
  return db.transaction(async tx => {
    await insertDocumentIfMissing(tx, documentId, upload);
    await lockDocument(tx, documentId);
    return storePdf(tx, documentId, upload, "same_pdf");
  });
}

// Adds a new version to an existing document, or returns null if the document doesn't exist.
export function uploadRevision(documentId: string, file: PdfFile) {
  return db.transaction(async tx => {
    if (!(await lockDocument(tx, documentId))) return null;
    return storePdf(tx, documentId, file, "same_pdf");
  });
}

// Seeds version 1. Safe to re-run: a document that already has a version is left as it is.
export function seedDocument(upload: Upload, documentId: string) {
  return db.transaction(async tx => {
    await insertDocumentIfMissing(tx, documentId, upload);
    await lockDocument(tx, documentId);
    return storePdf(tx, documentId, upload, "any_version");
  });
}

async function insertDocumentIfMissing(tx: Transaction, documentId: string, upload: Upload) {
  await tx
    .insert(documents)
    .values({ id: documentId, type: upload.type, title: upload.title || upload.filename })
    .onConflictDoNothing();
}

async function lockDocument(tx: Transaction, documentId: string) {
  const [document] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.id, documentId))
    .for("update");
  return document !== undefined;
}

async function storePdf(
  tx: Transaction,
  documentId: string,
  file: PdfFile,
  reuse: ReusePolicy,
): Promise<UploadReceipt> {
  const sha256 = createHash("sha256").update(file.bytes).digest();
  const current = await readCurrentVersion(tx, documentId);
  const canReuse = current && (reuse === "any_version" || current.sha256.equals(sha256));
  if (canReuse) {
    return {
      documentId,
      version: current.version,
      versionId: current.versionId,
      currentVersion: current.version,
      runId: current.runId,
      status: current.status,
      deduplicated: true,
    };
  }

  const version = (current?.version ?? 0) + 1;
  const versionId = await writeVersionPdf(tx, {
    documentId,
    number: version,
    filename: file.filename,
    pdfBytes: file.bytes,
    sha256,
  });
  const [run] = await tx
    .insert(runs)
    .values({ versionId, status: "pending", runNo: 1 })
    .returning({ id: runs.id });
  return {
    documentId,
    version,
    versionId,
    currentVersion: version,
    runId: run.id,
    status: "queued",
    deduplicated: false,
  };
}
