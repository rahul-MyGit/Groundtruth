import { Router } from "express";
import { reviewInput, valueId } from "@lomi/contracts";
import { saveReview } from "@lomi/db";

export const reviewsRouter: Router = Router();

reviewsRouter.post("/:id/review", async (req, res) => {
  const id = valueId.safeParse(req.params.id);
  const body = reviewInput.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({
      error: {
        code: "invalid_review",
        message: "Provide a valid review action and correction value if needed.",
      },
    });
    return;
  }

  const result = await saveReview(id.data, body.data);
  switch (result.kind) {
    case "not_found":
      res.status(404).json({ error: { code: "not_found", message: "Field not found." } });
      break;
    case "read_only":
      res.status(400).json({ error: { code: "read_only", message: "This version is read-only." } });
      break;
    case "conflict":
      res.status(409).json({
        error: {
          code: "stale_review",
          message: "This field was reviewed again. Check the latest decision.",
        },
      });
      break;
    case "invalid_value":
      res.status(400).json({
        error: {
          code: "invalid_value",
          message: "Enter a correction in the format this field expects.",
        },
      });
      break;
    case "saved":
      res.json({ field: result.field, progress: result.progress });
  }
});
