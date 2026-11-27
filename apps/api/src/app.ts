import express, { type ErrorRequestHandler, type Express } from "express";
import { documentsRouter } from "./routes/documents.js";
import { reviewsRouter } from "./routes/reviews.js";
import type { DocumentList } from "@lomi/contracts";

export function createApp(listDocuments: () => Promise<DocumentList["items"]>): Express {
  const app = express();

  app.use(express.json());
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/documents", async (_req, res) => {
    res.json({ items: await listDocuments() });
  });

  app.use("/documents", documentsRouter);
  app.use("/values", reviewsRouter);

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof SyntaxError && "status" in error && error.status === 400) {
      res.status(400).json({ error: { code: "invalid_json", message: "Invalid JSON request." } });
      return;
    }
    console.error(error);
    res
      .status(500)
      .json({ error: { code: "internal_error", message: "Document request failed." } });
  };
  app.use(handleError);
  return app;
}
