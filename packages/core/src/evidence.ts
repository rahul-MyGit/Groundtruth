import { quoteSupportsMoney, readMoney } from "./money.js";
import { findBounded, normalize } from "./text.js";
import { containsTypedValue, parseValue, soleTypedValue, typedParsers } from "./typed-values.js";

// The hallucination defense: a model's value is kept only when its quote appears verbatim in the
// version's text and the quote itself contains that value. Anything else becomes a gap.

export interface Candidate {
  value: string | null;
  quote: string | null;
  reason: string | null;
}

export interface Observation {
  value: string | null;
  currency: string | null;
  quote: string | null;
  gapCode: string | null;
  gapReason: string | null;
}

export function validateEvidence(text: string, type: string, candidate?: Candidate): Observation {
  if (!candidate) return gap("missing_from_response", "Provider omitted this field.");
  if (!candidate.value?.trim()) {
    return gap("not_found", candidate.reason?.trim() || "No value found.");
  }

  const quote = normalize(candidate.quote ?? "");
  if (!quote) return gap("evidence_missing", "No source passage supplied.");
  const source = normalize(text);
  if (!findBounded(source, quote, false)) {
    return gap("evidence_not_found", "Passage absent from this version.");
  }

  if (type === "money") {
    const expected = readMoney(normalize(candidate.value));
    if (!expected) return invalidValue();
    if (!quoteSupportsMoney(source, quote, expected)) return valueNotInEvidence();
    return found(expected.value, expected.currency, quote);
  }

  const parse = typedParsers[type];
  if (parse) {
    // The model may wrap the value in its printed wording ("twenty-four (24)"); keep the value
    // only when exactly one typed value is printed in it.
    const expected =
      parseValue(type, candidate.value) ?? soleTypedValue(normalize(candidate.value), parse);
    if (!expected) return invalidValue();
    if (!containsTypedValue(quote, parse, expected)) return valueNotInEvidence();
    return found(expected, null, quote);
  }

  // A string keeps the document's own spelling, even if the model changed its case.
  const printed = findBounded(quote, normalize(candidate.value), true);
  if (!printed) return valueNotInEvidence();
  return found(printed, null, quote);
}

function found(value: string, currency: string | null, quote: string): Observation {
  return { value, currency, quote, gapCode: null, gapReason: null };
}

function gap(gapCode: string, gapReason: string): Observation {
  return { value: null, currency: null, quote: null, gapCode, gapReason };
}

function invalidValue() {
  return gap("invalid_value", "Typed value could not be parsed.");
}

function valueNotInEvidence() {
  return gap("value_not_in_evidence", "Value absent from its passage.");
}
