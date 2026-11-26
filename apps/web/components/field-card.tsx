"use client";

import { reviewResult, type Field, type Review, type ReviewInput, type ReviewResult } from "@lomi/contracts";
import { presentMoney } from "@lomi/core";
import { useActionState, useState } from "react";
import { ApiError, sendApi } from "../lib/api";
import { useLock } from "../lib/use-lock";
import { correctionHint, formatReviewDate } from "../lib/format";

function displayValue(type: Field["type"], value: string | null, currency: string | null = null) {
  if (value === null) return "Missing";
  if (type === "money") return presentMoney(value, currency);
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
    {review.action === "correct" ? `Corrected to ${displayValue(type, review.correctedValue, review.currency)}` :
      gap ? "Confirmed missing" : "Approved"}
    {review.note && <> · {review.note}</>}
  </span>;
}

function badge(field: Field, showNew: boolean) {
  const previous = field.previous;
  if (field.bucket === "carriedOver") return { kind: "carried", text: previous ? `Carried over from v${previous.version}` : "Carried over" };
  if (field.change.status === "changed" && previous) return { kind: "changed", text: `Changed since v${previous.version}` };
  if (showNew && field.change.status === "new" && field.bucket === "pending") return { kind: "new", text: "New" };
  if (field.change.status === "unchanged" && !field.review) return { kind: "muted", text: "Unchanged, never reviewed" };
  return null;
}

export function FieldCard({ field, readOnly, onReview, showNew = false }: {
  field: Field; readOnly: boolean; onReview?: (result?: ReviewResult) => Promise<void>; showNew?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [showError, setShowError] = useState(false);
  const { pending: locked, release, guardSubmit } = useLock();
  const [message, save, saving] = useActionState(async (_message: string, form: FormData) => {
    const expectedRevision = field.review?.revision ?? 0;
    const decision: ReviewInput = form.get("action") === "correct"
      ? { action: "correct", expectedRevision, value: String(form.get("value")), note: String(form.get("note")) }
      : { action: "approve", expectedRevision };
    try {
      const result = reviewResult.parse(await sendApi(`/values/${field.id}/review`, decision));
      await onReview?.(result);
      setEditing(false);
      setShowError(false);
      return "";
    } catch (error) {
      await onReview?.();
      setShowError(true);
      return error instanceof ApiError ? error.message : "Could not confirm the review. Check the latest decision.";
    } finally {
      release();
    }
  }, "");
  const busy = saving || locked;
  const pendingLabel = editing ? "Saving…" : field.gap ? "Confirming…" : "Approving…";

  const previous = field.previous;
  const inherited = field.bucket === "carriedOver";
  const changed = field.change.status === "changed";
  const label = field.field.replaceAll("_", " ");
  const mark = badge(field, showNew);
  const hint = correctionHint(field.type);
  const correctionValue = field.effectiveValue === null ? "" :
    field.type === "money" ? presentMoney(field.effectiveValue, field.effectiveCurrency) : field.effectiveValue;
  return <article className={`field-card${field.bucket === "pending" ? " is-pending" : ""}${changed && field.bucket === "pending" ? " is-changed" : ""}`}>
    <header className="field-heading">
      <h2>{label}</h2>
      {mark && <p className={mark.kind === "changed" ? "badge attention" : mark.kind === "muted" ? "badge muted" : "badge"}>{mark.text}</p>}
    </header>
    <div className="field-grid">
      <div>
        <p className="label">Effective value</p>
        <p className="value">{displayValue(field.type, field.effectiveValue, field.effectiveCurrency)}</p>
        {field.review?.action === "correct" && <p className="muted">Extracted {displayValue(field.type, field.value, field.currency)}</p>}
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
          <p>{displayValue(field.type, previous.effectiveValue, previous.effectiveCurrency)}</p>
          {previous.review?.action === "correct" && <p className="muted">Extracted {displayValue(field.type, previous.value, previous.currency)}</p>}
          <p>{previous.review ? <Decision review={previous.review} type={field.type} gap={!!previous.gap} /> : "Never reviewed"}</p>
        </div>
        {previous.quote ? <blockquote>{previous.quote}</blockquote> : <p>{previous.gap?.reason}</p>}
      </div>
    </section>}

    {!readOnly && (editing || !field.review) && <form action={save} className={editing ? "correction" : "actions"} onSubmit={guardSubmit}>
      <input type="hidden" name="action" value={editing ? "correct" : "approve"} />
      {editing && <div className="correction-inputs" key={field.review?.revision ?? 0}>
        <label>Correction for {label}<input name="value" required disabled={busy}
          placeholder={hint.placeholder}
          defaultValue={correctionValue} />
          {hint.help && <span className="hint">{hint.help}</span>}
        </label>
        <label>Note (optional)<input name="note" defaultValue={field.review?.note ?? ""} disabled={busy} /></label>
      </div>}
      <button disabled={busy}>{busy ? pendingLabel : editing ? "Save correction" : field.gap ? "Confirm missing" : "Approve"}</button>
      {editing && <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(false); setShowError(false); }}>Cancel</button>}
      {!editing && <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>Correct</button>}
    </form>}
    {!readOnly && field.review && !editing && <div className="actions">
      <button type="button" className="secondary" onClick={() => setEditing(true)}>Correct</button>
    </div>}
    {message && showError && <p role="alert">{message}</p>}

    {field.reviews.length > 0 && <details>
      <summary>Review history ({field.reviews.length})</summary>
      <ol>{field.reviews.map(review => <li key={review.id}>
        <Decision review={review} type={field.type} gap={!!field.gap} />
        {review.origin === "carried_over" && " · Carried over"}
        {" · "}<time dateTime={review.decidedAt}>{formatReviewDate(review.decidedAt)}</time>
      </li>)}</ol>
    </details>}
  </article>;
}
