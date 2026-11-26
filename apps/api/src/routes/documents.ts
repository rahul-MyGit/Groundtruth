import { Router } from "express";
import multer from "multer";
import { uploadFields } from "@lomi/contracts";
import { getDocument, ingest } from "@lomi/db";

const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8",
  limits: { files: 1, fields: 2, fileSize: 10 * 1024 ** 2 },
}).single("file");
export const documentsRouter: Router = Router();

documentsRouter.post("/", (req, res, next) => {
  upload(req, res, error => {
    if (!error) return next();
    const message = error instanceof multer.MulterError ? error.message : "Malformed multipart upload.";
    res.status(400).json({ error: { code: "invalid_upload", message } });
  });
}, async (req, res) => {
  const fields = uploadFields.safeParse(req.body);
  if (!fields.success || !req.file?.buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    res.status(400).json({ error: { code: "invalid_upload", message: "Choose a supported document type and a PDF." } });
    return;
  }
  const receipt = await ingest({ ...fields.data, bytes: req.file.buffer, filename: req.file.originalname.trim() || "document.pdf" });
  res.location(`/documents/${receipt.documentId}`).status(202).json(receipt);
});

documentsRouter.get("/:id", async (req, res) => {
  const detail = await getDocument(req.params.id);
  if (detail) res.json(detail);
  else res.status(404).json({ error: { code: "not_found", message: "Document not found." } });
});
