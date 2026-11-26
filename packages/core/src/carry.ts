import { findBounded, normalize } from "./text.js";

// Decides whether a re-extracted field is "unchanged" from the previous version, in which case
// its review carries over. Unchanged means the same value and currency, and the previous quote
// still appears in the new version's text (wherever it moved to).

interface Observation {
  value: string | null;
  currency?: string | null;
  quote: string | null;
}

export function compareField(
  previous: Observation | undefined,
  current: Observation,
  normalizedText: string,
) {
  if (!previous) return { status: "new", reason: "no_baseline" } as const;
  if (previous.value === null && current.value === null) return changed("gap_on_either_side");
  if (previous.value === null) return changed("now_found");
  if (current.value === null) return changed("now_missing");

  const isSameValue = normalize(previous.value) === normalize(current.value);
  const isSameCurrency = (previous.currency ?? null) === (current.currency ?? null);
  if (!isSameValue || !isSameCurrency) return changed("value_changed");

  const isQuoteStillPresent =
    !!previous.quote && !!findBounded(normalizedText, normalize(previous.quote), false);
  if (!isQuoteStillPresent) return changed("evidence_changed");

  return { status: "unchanged", reason: "evidence_and_value_unchanged" } as const;
}

function changed<Reason extends string>(reason: Reason) {
  return { status: "changed", reason } as const;
}
