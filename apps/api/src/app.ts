import express, { type ErrorRequestHandler, type Express } from "express";
import { documentsRouter } from "./routes/documents.js";
import type { DocumentList } from "@lomi/contracts";

export function createApp(listDocuments: () => Promise<DocumentList["items"]>): Express {
  const app = express();

  app.get("/documents", async (_req, res) => {
    res.json({ items: await listDocuments() });
  });

  app.use("/documents", documentsRouter);

  const handleError: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(500).json({ error: { code: "internal_error", message: "Document request failed." } });
  };
  app.use(handleError);
  return app;
}
