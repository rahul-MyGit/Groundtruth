// Progress counts each field by its latest review: none yet, a carried-over review, a human
// correction, or a human approval.

interface Decision {
  action: "approve" | "correct";
  sourceReviewId: string | null;
}

export function reviewBucket(review: Decision | null) {
  if (!review) return "pending";
  if (review.sourceReviewId) return "carriedOver";
  return review.action === "correct" ? "corrected" : "approved";
}

export function countProgress(
  version: number,
  fields: { change: { status: string }; review: Decision | null }[],
) {
  const counts = {
    version,
    pending: 0,
    approved: 0,
    corrected: 0,
    carriedOver: 0,
    changedPending: 0,
    unchangedUnreviewed: 0,
  };
  for (const field of fields) {
    counts[reviewBucket(field.review)]++;
    if (field.review) continue;
    if (field.change.status === "changed") counts.changedPending++;
    if (field.change.status === "unchanged") counts.unchangedUnreviewed++;
  }
  return counts;
}
