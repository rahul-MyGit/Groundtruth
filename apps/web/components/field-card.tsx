"use client";

import {
  reviewResult,
  type Field,
  type Review,
  type ReviewInput,
  type ReviewResult,
} from "@lomi/contracts";
import { presentMoney } from "@lomi/core";
import { useActionState, useState } from "react";
import { ApiError, sendApi } from "../lib/api";
import { useLock } from "../lib/use-lock";
import { correctionHint, formatReviewDate } from "../lib/format";

type OnReview = (result?: ReviewResult) => Promise<void>;

export function FieldCard({
  field,
  readOnly,
  onReview,
  showNew = false,
}: {
  field: Field;
  readOnly: boolean;
  onReview?: OnReview;
  showNew?: boolean;
}) {
  const label = field.field.replaceAll("_", " ");
  const mark = badge(field, showNew);
  return (
    <article className={cardClassName(field)}>
      <header className="field-heading">
        <h2>{label}</h2>
        {mark && <p className={badgeClassName[mark.kind]}>{mark.text}</p>}
      </header>
      <CurrentObservation field={field} />
      <PreviousVersion field={field} />
      {!readOnly && <ReviewForm field={field} label={label} onReview={onReview} />}
      <ReviewHistory field={field} />
    </article>
  );
}

function CurrentObservation({ field }: { field: Field }) {
  return (
    <div className="field-grid">
      <div>
        <p className="label">Effective value</p>
        <p className="value">
          {displayValue(field.type, field.effectiveValue, field.effectiveCurrency)}
        </p>
        {field.review?.action === "correct" && (
          <p className="muted">Extracted {displayValue(field.type, field.value, field.currency)}</p>
        )}
        <p className="decision">
          {field.review ? (
            <Decision review={field.review} type={field.type} gap={!!field.gap} />
          ) : (
            "Pending review"
          )}
        </p>
      </div>
      <div>
        <p className="label">{field.gap ? "Gap reason" : "Source quote"}</p>
        {field.quote ? <blockquote>{field.quote}</blockquote> : <p>{field.gap?.reason}</p>}
      </div>
    </div>
  );
}

function PreviousVersion({ field }: { field: Field }) {
  const { previous } = field;
  const isChanged = field.change.status === "changed";
  const isCarriedOver = field.bucket === "carriedOver";
  if (!previous || !(isChanged || isCarriedOver)) return null;
  return (
    <section className="previous">
      <h3>
        Version {previous.version}
        {isCarriedOver ? " · source of carried review" : ""}
      </h3>
      {isChanged && changeReasons[field.change.reason] && (
        <p>{changeReasons[field.change.reason]}</p>
      )}
      <div className="field-grid">
        <div>
          <p>{displayValue(field.type, previous.effectiveValue, previous.effectiveCurrency)}</p>
          {previous.review?.action === "correct" && (
            <p className="muted">
              Extracted {displayValue(field.type, previous.value, previous.currency)}
            </p>
          )}
          <p>
            {previous.review ? (
              <Decision review={previous.review} type={field.type} gap={!!previous.gap} />
            ) : (
              "Never reviewed"
            )}
          </p>
        </div>
        {previous.quote ? <blockquote>{previous.quote}</blockquote> : <p>{previous.gap?.reason}</p>}
      </div>
    </section>
  );
}

function ReviewForm({
  field,
  label,
  onReview,
}: {
  field: Field;
  label: string;
  onReview?: OnReview;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [showError, setShowError] = useState(false);
  const { pending: isLocked, release, guardSubmit } = useLock();
  const [message, save, isSaving] = useActionState(async (_message: string, form: FormData) => {
    try {
      const result = reviewResult.parse(
        await sendApi(`/values/${field.id}/review`, reviewDecision(field, form)),
      );
      await onReview?.(result);
      setIsEditing(false);
      setShowError(false);
      return "";
    } catch (error) {
      await onReview?.();
      setShowError(true);
      return error instanceof ApiError
        ? error.message
        : "Could not confirm the review. Check the latest decision.";
    } finally {
      release();
    }
  }, "");
  const isBusy = isSaving || isLocked;

  function stopEditing() {
    setIsEditing(false);
    setShowError(false);
  }

  const correctButton = (
    <button
      type="button"
      className="secondary"
      disabled={isBusy}
      onClick={() => setIsEditing(true)}
    >
      Correct
    </button>
  );
  return (
    <>
      {isEditing || !field.review ? (
        <form action={save} className={isEditing ? "correction" : "actions"} onSubmit={guardSubmit}>
          <input type="hidden" name="action" value={isEditing ? "correct" : "approve"} />
          {isEditing && (
            <CorrectionInputs
              key={field.review?.revision ?? 0}
              field={field}
              label={label}
              disabled={isBusy}
            />
          )}
          <button disabled={isBusy}>{submitLabel(field, isEditing, isBusy)}</button>
          {isEditing ? (
            <button type="button" className="secondary" disabled={isBusy} onClick={stopEditing}>
              Cancel
            </button>
          ) : (
            correctButton
          )}
        </form>
      ) : (
        <div className="actions">{correctButton}</div>
      )}
      {message && showError && <p role="alert">{message}</p>}
    </>
  );
}

function CorrectionInputs({
  field,
  label,
  disabled,
}: {
  field: Field;
  label: string;
  disabled: boolean;
}) {
  const hint = correctionHint(field.type);
  return (
    <div className="correction-inputs">
      <label>
        Correction for {label}
        <input
          name="value"
          required
          disabled={disabled}
          placeholder={hint.placeholder}
          defaultValue={correctionDefault(field)}
        />
        {hint.help && <span className="hint">{hint.help}</span>}
      </label>
      <label>
        Note (optional)
        <input name="note" defaultValue={field.review?.note ?? ""} disabled={disabled} />
      </label>
    </div>
  );
}

function ReviewHistory({ field }: { field: Field }) {
  if (field.reviews.length === 0) return null;
  return (
    <details>
      <summary>Review history ({field.reviews.length})</summary>
      <ol>
        {field.reviews.map(review => (
          <li key={review.id}>
            <Decision review={review} type={field.type} gap={!!field.gap} />
            {review.origin === "carried_over" && " · Carried over"}
            {" · "}
            <time dateTime={review.decidedAt}>{formatReviewDate(review.decidedAt)}</time>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Decision({ review, type, gap }: { review: Review; type: Field["type"]; gap: boolean }) {
  const decision =
    review.action === "correct"
      ? `Corrected to ${displayValue(type, review.correctedValue, review.currency)}`
      : gap
        ? "Confirmed missing"
        : "Approved";
  return (
    <span>
      {decision}
      {review.note && <> · {review.note}</>}
    </span>
  );
}

function reviewDecision(field: Field, form: FormData): ReviewInput {
  const expectedRevision = field.review?.revision ?? 0;
  if (form.get("action") !== "correct") return { action: "approve", expectedRevision };
  return {
    action: "correct",
    expectedRevision,
    value: String(form.get("value")),
    note: String(form.get("note")),
  };
}

function submitLabel(field: Field, isEditing: boolean, isBusy: boolean) {
  if (isEditing) return isBusy ? "Saving…" : "Save correction";
  if (field.gap) return isBusy ? "Confirming…" : "Confirm missing";
  return isBusy ? "Approving…" : "Approve";
}

function correctionDefault(field: Field) {
  if (field.effectiveValue === null) return "";
  if (field.type === "money") return presentMoney(field.effectiveValue, field.effectiveCurrency);
  return field.effectiveValue;
}

function displayValue(type: Field["type"], value: string | null, currency: string | null = null) {
  if (value === null) return "Missing";
  if (type === "money") return presentMoney(value, currency);
  if (type === "percent") return `${value}%`;
  return value;
}

function cardClassName(field: Field) {
  const isPending = field.bucket === "pending";
  const classes = ["field-card"];
  if (isPending) classes.push("is-pending");
  if (isPending && field.change.status === "changed") classes.push("is-changed");
  return classes.join(" ");
}

function badge(field: Field, showNew: boolean): { kind: BadgeKind; text: string } | null {
  const { previous } = field;
  if (field.bucket === "carriedOver") {
    return {
      kind: "carried",
      text: previous ? `Carried over from v${previous.version}` : "Carried over",
    };
  }
  if (field.change.status === "changed" && previous) {
    return { kind: "changed", text: `Changed since v${previous.version}` };
  }
  if (showNew && field.change.status === "new" && field.bucket === "pending")
    return { kind: "new", text: "New" };
  if (field.change.status === "unchanged" && !field.review)
    return { kind: "muted", text: "Unchanged, never reviewed" };
  return null;
}

type BadgeKind = "carried" | "changed" | "new" | "muted";

const badgeClassName: Record<BadgeKind, string> = {
  carried: "badge",
  changed: "badge attention",
  new: "badge",
  muted: "badge muted",
};

const changeReasons: Record<string, string> = {
  value_changed: "The extracted value changed.",
  evidence_changed: "The previous source passage is absent.",
  now_found: "The revised document has a supported value.",
  now_missing: "The revised extraction found a gap.",
  gap_on_either_side: "The gap needs a new decision.",
};
