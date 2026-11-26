import { Router, type RequestHandler } from "express";
import multer from "multer";
import { retryFields, uploadFields, versionQuery, revisionFields } from "@lomi/contracts";
import { getDocument, getProgress, retryRun, uploadDocument, uploadRevision } from "@lomi/db";

const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8",
  limits: { files: 1, fields: 2, fileSize: 10 * 1024 ** 2 },
}).single("file");

const pdfUpload: RequestHandler = (req, res, next) => {
  upload(req, res, error => {
    if (error) {
      const message =
        error instanceof multer.MulterError ? error.message : "Malformed multipart upload.";
      res.status(400).json({ error: { code: "invalid_upload", message } });
    } else if (!req.file?.buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      res.status(400).json({ error: { code: "invalid_upload", message: "Choose a PDF file." } });
    } else {
      next();
    }
  });
};
export const documentsRouter: Router = Router();

documentsRouter.post("/", pdfUpload, async (req, res) => {
  const fields = uploadFields.safeParse(req.body);
  if (!fields.success || !req.file) {
    res.status(400).json({
      error: { code: "invalid_upload", message: "Choose a supported document type and a PDF." },
    });
    return;
  }
  const receipt = await uploadDocument({
    ...fields.data,
    bytes: req.file.buffer,
    filename: req.file.originalname.trim() || "document.pdf",
  });
  res.location(`/documents/${receipt.documentId}`).status(202).json(receipt);
});

documentsRouter.post("/:id/versions", pdfUpload, async (req, res) => {
  if (
    typeof req.params.id !== "string" ||
    !revisionFields.safeParse(req.body).success ||
    !req.file
  ) {
    res
      .status(400)
      .json({ error: { code: "invalid_upload", message: "Send only a PDF file for a revision." } });
    return;
  }
  const receipt = await uploadRevision(req.params.id, {
    bytes: req.file.buffer,
    filename: req.file.originalname.trim() || "document.pdf",
  });
  if (!receipt) {
    res.status(404).json({ error: { code: "not_found", message: "Document not found." } });
    return;
  }
  res
    .location(`/documents/${receipt.documentId}`)
    .status(receipt.deduplicated ? 200 : 202)
    .json(receipt);
});

documentsRouter.post("/:id/retry", async (req, res) => {
  const fields = retryFields.safeParse(req.body);
  if (!fields.success) {
    res
      .status(400)
      .json({ error: { code: "invalid_retry", message: "Specify the version to retry." } });
    return;
  }
  const result = await retryRun(req.params.id, fields.data.version);
  if (result.kind === "not_found") {
    res.status(404).json({ error: { code: "not_found", message: "Document not found." } });
  } else if (result.kind === "conflict") {
    res.status(409).json({
      error: {
        code: "retry_conflict",
        message: "This version is no longer current or has already extracted.",
      },
    });
  } else {
    res
      .location(`/documents/${req.params.id}`)
      .status(result.kind === "created" ? 202 : 200)
      .json(result.receipt);
  }
});

documentsRouter.get("/:id/progress", async (req, res) => {
  const progress = await getProgress(req.params.id);
  if (progress) res.json(progress);
  else res.status(404).json({ error: { code: "not_found", message: "Document not found." } });
});

documentsRouter.get("/:id", async (req, res) => {
  const query = versionQuery.safeParse(req.query);
  if (!query.success) {
    res
      .status(400)
      .json({ error: { code: "invalid_version", message: "Specify a positive version number." } });
    return;
  }
  const detail = await getDocument(req.params.id, query.data.version);
  if (detail) res.json(detail);
  else
    res
      .status(404)
      .json({ error: { code: "not_found", message: "Document or version not found." } });
});
