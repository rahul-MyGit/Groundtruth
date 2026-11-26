import express, { type ErrorRequestHandler, type Express } from "express";
import type { DocumentList } from "@lomi/contracts";

export function createApp(listDocuments: () => Promise<DocumentList["items"]>): Express {
  const app = express();

  app.get("/documents", async (_req, res) => {
    res.json({ items: await listDocuments() });
  });

  const handleError: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(500).json({ error: { code: "internal_error", message: "Could not load documents." } });
  };
  app.use(handleError);
  return app;
}
