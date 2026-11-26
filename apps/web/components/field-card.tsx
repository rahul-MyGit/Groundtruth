"use client";

import { reviewResult, type Field, type Review, type ReviewInput, type ReviewResult } from "@lomi/contracts";
import { formatMoney } from "@lomi/core";
import { useActionState, useState } from "react";
import { ApiError, sendApi } from "../lib/api";

function displayValue(type: Field["type"], value: string | null) {
  if (value === null) return "Missing";
  if (type === "money") {
    const amount = formatMoney(value);
    return amount === value ? value : `$${amount}`;
  }
  if (type === "percent") return `${value}%`;
  return value;
}

const changeReasons: Record<string, string> = {
  value_changed: "The extracted value changed.",
  evidence_changed: "The previous source passage is absent.",
  now_found: "The revised document has a supported value.",
  now_missing: "The revised extraction found a gap.",
  gap_on_either_side: "The gap needs a new decision.",
};

function Decision({ review, type, gap }: { review: Review; type: Field["type"]; gap: boolean }) {
  return <span>
    {review.action === "correct" ? `Corrected to ${displayValue(type, review.correctedValue)}` :
      gap ? "Confirmed missing" : "Approved"}
    {review.note && <> · {review.note}</>}
  </span>;
}

export function FieldCard({ field, readOnly, onReview }: {
  field: Field; readOnly: boolean; onReview?: (result?: ReviewResult) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [message, save, saving] = useActionState(async (_message: string, form: FormData) => {
    const expectedRevision = field.review?.revision ?? 0;
    const decision: ReviewInput = form.get("action") === "correct"
      ? { action: "correct", expectedRevision, value: String(form.get("value")), note: String(form.get("note")) }
      : { action: "approve", expectedRevision };
    try {
      const result = reviewResult.parse(await sendApi(`/values/${field.id}/review`, decision));
      setEditing(false);
      await onReview?.(result);
      return "";
    } catch (error) {
      await onReview?.();
      return error instanceof ApiError ? error.message : "Could not confirm the review. Check the latest decision.";
    }
  }, "");

  const previous = field.previous;
  const inherited = field.bucket === "carriedOver";
  const changed = field.change.status === "changed";
  const label = field.field.replaceAll("_", " ");
  return <article className="field-card">
    <header className="field-heading">
      <h2>{label}</h2>
      <p className={changed && field.bucket === "pending" ? "attention" : "muted"}>
        {inherited ? `Carried over from v${previous?.version}`
          : changed && previous ? `Changed since v${previous.version}`
          : field.change.status === "unchanged" && !field.review ? "Unchanged, never reviewed"
          : ""}
      </p>
    </header>
    <div className="field-grid">
      <div>
        <p className="label">Effective value</p>
        <p className="value">{displayValue(field.type, field.effectiveValue)}</p>
        {field.review?.action === "correct" && <p className="muted">Extracted {displayValue(field.type, field.value)}</p>}
        <p className="decision">{field.review
          ? <Decision review={field.review} type={field.type} gap={!!field.gap} />
          : "Pending review"}</p>
      </div>
      <div>
        <p className="label">{field.gap ? "Gap reason" : "Source quote"}</p>
        {field.quote ? <blockquote>{field.quote}</blockquote> : <p>{field.gap?.reason}</p>}
      </div>
    </div>

    {previous && (changed || inherited) && <section className="previous">
      <h3>Version {previous.version}{inherited ? " · source of carried review" : ""}</h3>
      {changed && changeReasons[field.change.reason] && <p>{changeReasons[field.change.reason]}</p>}
      <div className="field-grid">
        <div>
          <p>{displayValue(field.type, previous.effectiveValue)}</p>
          {previous.review?.action === "correct" && <p className="muted">Extracted {displayValue(field.type, previous.value)}</p>}
          <p>{previous.review ? <Decision review={previous.review} type={field.type} gap={!!previous.gap} /> : "Never reviewed"}</p>
        </div>
        {previous.quote ? <blockquote>{previous.quote}</blockquote> : <p>{previous.gap?.reason}</p>}
      </div>
    </section>}

    {!readOnly && <form action={save} className={editing ? "correction" : "actions"}>
      <input type="hidden" name="action" value={editing ? "correct" : "approve"} />
      {editing && <div className="correction-inputs" key={field.review?.revision ?? 0}>
        <label>Correction for {label}<input name="value" required disabled={saving}
          defaultValue={field.effectiveValue === null ? "" :
            field.type === "money" ? formatMoney(field.effectiveValue) : field.effectiveValue} /></label>
        <label>Note (optional)<input name="note" defaultValue={field.review?.note ?? ""} disabled={saving} /></label>
      </div>}
      <button disabled={saving}>{saving ? "Saving…" : editing ? "Save correction" : field.gap ? "Confirm missing" : "Approve"}</button>
      <button type="button" className="secondary" disabled={saving} onClick={() => setEditing(!editing)}>
        {editing ? "Cancel" : "Correct"}
      </button>
    </form>}
    {message && <p role="alert">{message}</p>}

    {field.reviews.length > 0 && <details>
      <summary>Review history ({field.reviews.length})</summary>
      <ol>{field.reviews.map(review => <li key={review.id}>
        <Decision review={review} type={field.type} gap={!!field.gap} />
        {review.origin === "carried_over" && " · Carried over"}
        {" · "}<time dateTime={review.decidedAt}>{review.decidedAt.slice(0, 10)}</time>
      </li>)}</ol>
    </details>}
  </article>;
}
